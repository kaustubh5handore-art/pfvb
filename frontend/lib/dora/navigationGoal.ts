/**
 * navigationGoal.ts — deterministic DESTINATION-NAVIGATION goal detection
 * (V3 Step 14). Classifies by USER GOAL, not single keywords:
 *
 *   "कॉलेजचा रस्ता दाखव"        → goal = navigate-to-destination ("कॉलेज")
 *   "रस्ता दाखव"                → no destination → camera walk (unchanged)
 *   "how do I get to college?"  → goal (question phrasing does NOT kill it)
 *
 * Signals are phrase families + particles, not hundreds of random keywords:
 *   1. MOVEMENT/RATE signal  — जायचं family, पोहोच family, घेऊन चल,
 *      जाना है, ले चलो, செல்லும், போகணும், "how do i get", "take me to"…
 *   2. ROUTE-NOUN signal     — रस्ता/रास्ता/मार्ग/rasta/marg/route/வழी
 *   3. SHOW/WHERE signals    — दाखव/दिखाओ/காட்டு / कुठे/कहाँ/எங்கே/where
 *   4. DESTINATION residue   — tokens left after removing signals and
 *      stopwords, validated by a destination particle (चा/ला/पर्यंत/का/तक/
 *      क्कु…) OR a known place-type word (college/station/hospital…).
 *
 * A goal fires ONLY when a movement/route signal AND a validated
 * destination residue are BOTH present — so generic walk requests
 * ("रस्ता दाखव") and non-navigation phrases never match. The destination
 * string is a HINT for the Journey page's existing destination flow; the
 * page still confirms via its own candidate/disambiguation UX and never
 * invents a place when extraction is empty.
 *
 * Deterministic. No AI. No transliteration — romanized forms are first-class
 * tokens because Chrome recognizers often return Latin text.
 */

interface NavigationGoal {
  /** Best-effort destination phrase ("" when only the goal is clear). */
  destination: string;
}

// --- Signal tables (lowercase; normalize() already lowercased the text) ----

/** Multi-word movement/route phrases (substring match). */
const MOVEMENT_PHRASES: string[] = [
  // Marathi
  "कसं जायचं", "कसे जायचे", "जायचं आहे", "जायचा आहे", "जायचंय आहे",
  "पोहोचायचं आहे", "घेऊन चल", "घेऊन जा", "कुठून जायचं",
  // Hindi
  "जाना है", "जाने का", "कैसे जाऊं", "कैसे जाएं", "ले चलो", "ले जाओ",
  "पहुंचना है", "रास्ता दिखाओ", "रास्ता बताओ", "तक कैसे",
  // Tamil
  "போக வேண்டும்", "எப்படி போக", "எப்படி செல்வது", "கொண்டு செல்",
  "எடுத்துச் செல்", "வழி காட்டு", "செல்லும் வழி",
  // English
  "how do i get", "how can i reach", "how to reach", "take me to",
  "route to", "directions to", "way to", "get to",
  // Romanized Marathi/Hindi
  "kasa jaycha", "kase jayche", "kasa jaycha", "jaycha ahe", "jaychay ahe",
  "rasta dakhav", "marg dakhav", "paryant jaycha", "kuthe ahe",
  "kuthun jaycha", "kaise jana", "le chalo", "le jao", "rasta dikhao",
  "ka rasta", "tak kaise", "gheun chal", "gheun ja",
];

/** Single-token movement verbs (token equality). */
const MOVEMENT_TOKENS: string[] = [
  "जायचंय", "जायचा", "जायचं", "जायची", "जायचे", "जाणे", "जाणार",
  "पोहोचायचं", "पोहोचणे", "पोहोच", "जाएं", "जाऊं", "जाना", "जाने", "पहुंच",
  "செல்லும்", "செல்ல", "செல்லுங்கள்", "போகணும்", "போக",
  "jaycha", "jaychay", "jayche", "jana", "jaana", "pohoch", "pohochaycha",
  "pohochayche", "pahunche", "poganum", "reach",
];

/** Route nouns (token equality). */
const ROUTE_NOUNS: string[] = [
  "रस्ता", "रास्ता", "मार्ग", "rasta", "raasta", "marg", "marag", "route",
  "வழி", "வழியைக்",
];

/** Show-the-way verbs (token equality). */
const SHOW_TOKENS: string[] = [
  "दाखव", "दाखवा", "दिखाओ", "बताओ", "dakhav", "dakhva", "dikhao", "batao",
  "காட்டு",
];

/** Where-words (token equality) — place + where = destination goal. */
const WHERE_TOKENS: string[] = [
  "कुठे", "कुठून", "कहाँ", "कहां", "kuthe", "kuthun", "kahan", "where",
  "எங்கே",
];

/** Stopwords removed from the destination residue. */
const STOPWORDS: string[] = [
  "मला", "मुझे", "मैं", "आहे", "आहेत", "आहात", "है", "हैं", "कृपया",
  "चाहिए", "चाहता", "चाहती", "क्या", "काय", "कसे", "कसं", "किती", "कैसे",
  "வேண்டும்", "உள்ளது",
  "i", "me", "my", "we", "please", "want", "the", "a", "an", "to", "for",
  "is", "are", "do", "does", "can", "how", "la", "le",
  "mala", "mujhe", "mai", "ahe", "kasa", "kase",
  // English signal words consumed by phrases above — never destination words
  "take", "get", "show",
];

/** Standalone particle words — they mark destination-bearing context and
 *  are removed from the residue (they are grammar, not places). */
const PARTICLE_TOKENS: string[] = [
  "पर्यंत", "तक", "कडे", "कडून", "வரை",
  "cha", "chi", "che",
  "का", "की", "के", "को", "से",
  "paryant", "tak", "kade", "kadun",
];

/** Destination particles (genitive/locative/terminative) — a token carrying
 *  one of these is destination-bearing evidence. Stripped longest-first. */
const DESTINATION_SUFFIXES: string[] = [
  "पर्यंत", "कडून", "कडे", "च्या", "चा", "ची", "चे", "ला", "ली",
  "का", "की", "के", "को", "तक", "से",
  "க்கு", "க்கான", "வரை",
];

/** Known place-type words — secondary destination evidence. */
const PLACE_WORDS: string[] = [
  "कॉलेज", "college", "शाळा", "school", "பள்ளி", "கல்லூரி",
  "रुग्णालय", "हॉस्पिटल", "hospital", "अस्पताल", "दवाखाना", "மருத்துவமனை",
  "स्टेशन", "station", "நிலையம்",
  "बस", "bus", "एअरपोर्ट", "airport", "விமான நிலையம்",
  "बाजार", "market", "बाजारा", "சந்தை",
  "बँक", "bank", "मंदिर", "temple", "கோவில்",
  "कचेरी", "office", "hotel", "हॉटेल", "mall", "park", "park", "garden",
  "gao", "गांव", "गाव",
];

function tokenize(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

function stripSuffix(token: string): { token: string; hadParticle: boolean } {
  for (const suffix of DESTINATION_SUFFIXES) {
    if (token.length > suffix.length + 1 && token.endsWith(suffix)) {
      return { token: token.slice(0, -suffix.length), hadParticle: true };
    }
  }
  return { token, hadParticle: false };
}

/**
 * Detect a destination-navigation goal. Returns null when the utterance is
 * not clearly destination navigation (caller keeps its normal behavior).
 * `destination` may be "" when the goal is clear but the place is unknown —
 * the Journey page then asks, per the existing flow. NEVER invents one.
 */
export function detectDestinationNavigation(text: string): NavigationGoal | null {
  const tokens = tokenize(text);
  if (!tokens.length) return null;

  const joined = tokens.join(" ");
  const hasMovementPhrase = MOVEMENT_PHRASES.some((p) => joined.includes(p));

  // Words belonging to matched multi-word phrases are consumed — they are
  // grammar, never part of the destination residue.
  const consumed = new Set<string>();
  for (const phrase of MOVEMENT_PHRASES) {
    if (joined.includes(phrase)) {
      for (const word of phrase.split(" ")) consumed.add(word);
    }
  }

  let hasMovement = hasMovementPhrase;
  let hasRouteNoun = false;
  let hasShow = false;
  let hasWhere = false;
  let hadParticle = false;
  const residue: string[] = [];

  for (const raw of tokens) {
    const token = raw.replace(/[?।.,!]+$/g, "");
    if (!token) continue;
    if (consumed.has(token)) continue;
    if (MOVEMENT_TOKENS.includes(token)) {
      hasMovement = true;
      continue;
    }
    if (ROUTE_NOUNS.includes(token)) {
      hasRouteNoun = true;
      continue;
    }
    if (SHOW_TOKENS.includes(token)) {
      hasShow = true;
      continue;
    }
    if (WHERE_TOKENS.includes(token)) {
      hasWhere = true;
      continue;
    }
    if (PARTICLE_TOKENS.includes(token)) {
      hadParticle = true;
      continue;
    }
    if (STOPWORDS.includes(token)) continue;

    const stripped = stripSuffix(token);
    if (stripped.hadParticle) hadParticle = true;
    residue.push(stripped.token);
  }

  // A movement/route/show/where signal AND a validated destination residue
  // must BOTH be present — this is what keeps "रस्ता दाखव" (camera) and
  // "रस्ता दाखवताना कॅमेरा वापरा" (not a destination request) out of Journey.
  const hasSignal = hasMovement || hasWhere || (hasRouteNoun && hasShow);
  if (!hasSignal) return null;

  const destinationBearing =
    hadParticle || residue.some((r) => PLACE_WORDS.includes(r));
  if (!destinationBearing) return null;

  const destination = residue
    .filter((r) => r.length >= 2)
    .join(" ");

  return { destination };
}

/**
 * Extract just the destination phrase ("" when unknown). Used to pass a
 * destination HINT to the Journey page — which still confirms through its
 * own candidate flow and never invents a place when this is empty.
 */
export function extractDestination(text: string): string {
  return detectDestinationNavigation(text)?.destination ?? "";
}
