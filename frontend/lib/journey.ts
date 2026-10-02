/**
 * journey.ts — route fetching + instruction synthesis for PFVB's guided
 * journey mode (turn-by-turn in-app guidance).
 *
 * Data sources (free, key-less, no signup):
 *   - Geocoding: Nominatim (OpenStreetMap) — "city railway station" → lat/lon
 *   - Routing:   OSRM community servers — real route geometry, distances,
 *                durations, and maneuver steps
 *
 * Phase A (P0-1/P0-2):
 *   - Instructions and spoken strings exist in ALL FOUR PFVB languages
 *     (english/hindi/marathi/tamil) — the page passes the centralized
 *     primaryLanguage; no page-local two-language limitation.
 *   - geocodeCandidates() returns up to 5 candidates so ambiguous inputs
 *     ("college", "bus stand") can be resolved BY THE USER — never a silent
 *     first-result selection. Deterministic: no AI involved.
 *
 * HONEST SCOPE: this is OpenStreetMap routing, not Google's — excellent for
 * walking/driving demos, no transit itineraries (transit users get a Google
 * Maps handoff from the Travel page instead). Free community endpoints are
 * rate-limited; fine for a single user's journey, not for heavy fleet use.
 */

import type { Settings } from "./settings";

export type JourneyLanguage = Settings["primaryLanguage"];

export interface GeoPoint {
  lat: number;
  lon: number;
}

export interface GeocodeResult extends GeoPoint {
  label: string;
}

/** One Nominatim candidate presented to the user for disambiguation. */
export interface GeocodeCandidate extends GeoPoint {
  label: string;
  /** OSM place type where available, e.g. "college", "bus_stop". */
  type: string;
  /** Stable OSM id — used for local/global dedupe when present. */
  placeId?: number;
}

export interface JourneyStep {
  /** Human instruction, e.g. "Turn left onto MG Road, then 300 m". */
  instruction: string;
  name: string;
  distance: number; // meters for this step
  lat: number;
  lon: number;
  maneuver: string;
}

export interface JourneyRoute {
  distance: number; // meters total
  duration: number; // seconds total
  steps: JourneyStep[];
  profile: "walking" | "driving";
}

const NOMINATIM_URL = "https://nominatim.openstreetmap.org/search";

/** Typed failure codes — the page maps them to localized spoken strings. */
export type JourneyErrorCode =
  | "GEOCODE_EMPTY"
  | "GEOCODE_STATUS"
  | "GEOCODE_FAILED"
  | "ROUTE_STATUS"
  | "ROUTE_EMPTY"
  | "ROUTE_NOSTEPS"
  | "ROUTE_COORDS"
  | "ROUTE_FAILED";

export class JourneyError extends Error {
  code: JourneyErrorCode;
  status?: number;
  query?: string;

  constructor(code: JourneyErrorCode, status?: number, query?: string) {
    super(code);
    this.code = code;
    this.status = status;
    this.query = query;
  }
}

/**
 * All spoken/visible Journey strings in the four PFVB languages. Pure data —
 * unit-testable, and the single source the page renders AND speaks.
 */
export const journeyStrings: Record<
  JourneyLanguage,
  {
    destinationLabel: string;
    destinationPlaceholder: string;
    planning: string;
    planButton: string;
    startButton: string;
    stopButton: string;
    gettingLocation: string;
    findingDestination: string;
    planningRoute: string;
    summary: (label: string, km: string, minutes: number, firstStep: string) => string;
    guidanceStarted: string;
    guidanceStopped: string;
    arrivedSpoken: string;
    arrivedTitle: string;
    planAnother: string;
    thenMetres: (m: number) => string;
    gpsUnavailable: string;
    gpsPermission: string;
    gpsNoFix: string;
    foundMultiple: string;
    choosePrompt: (max: number) => string;
    pickAgain: (max: number) => string;
    taskNothingToConfirm: string;
    taskNotGuiding: string;
    taskPlanFirst: string;
    taskHelp: string;
    taskMicDenied: string;
    rerouting: string;
    rerouted: string;
    rerouteFailed: string;
    locationExplainer: string;
    selectedCandidate: (n: number, label: string) => string;
    cancel: string;
    errors: Record<JourneyErrorCode, (detail?: string, query?: string) => string>;
  }
> = {
  english: {
    destinationLabel: "Where should I guide you?",
    destinationPlaceholder: "e.g. Mangalore railway station",
    planning: "Planning…",
    planButton: "🧭 Plan my journey",
    startButton: "▶ Start guided journey",
    stopButton: "✕ Stop guidance",
    gettingLocation: "Getting your location…",
    findingDestination: "Finding your destination…",
    planningRoute: "Planning the route…",
    summary: (label, km, minutes, firstStep) =>
      `Route to ${label}: ${km} kilometres, about ${minutes} minutes. First: ${firstStep}`,
    guidanceStarted: "Guided journey started. I will speak at every turn.",
    guidanceStopped: "Guidance stopped.",
    arrivedSpoken: "You have reached your destination. Well done!",
    arrivedTitle: "You have arrived! 🎉",
    planAnother: "Plan another journey",
    thenMetres: (m) => `Then ${Math.round(m / 10) * 10} metres to go.`,
    gpsUnavailable: "GPS is not available on this device.",
    gpsPermission: "Allow location permission.",
    gpsNoFix: "No GPS fix yet — try outdoors or near a window.",
    foundMultiple: "Dora found multiple places:",
    choosePrompt: (max) => `Please say 1 or up to ${max}.`,
    pickAgain: (max) => `Please say a number from 1 to ${max}.`,
    taskNothingToConfirm: "Nothing to confirm right now.",
    taskNotGuiding: "Guidance isn't running right now.",
    taskPlanFirst: "Plan a destination first — then I can guide you.",
    taskHelp: "You can say: where am I, how far, repeat, next, stop navigation — or change destination.",
    taskMicDenied: "Microphone is blocked — allow it in your browser settings to use voice control.",
    rerouting: "You've gone off your route — finding a new one. Stay safe, stand still a moment.",
    rerouted: "New route ready — continuing guidance.",
    rerouteFailed: "Couldn't find a new route. Stop here safely and tell me the destination again.",
    locationExplainer: "📍 Planning uses your location — the route starts from where you are.",
    selectedCandidate: (n, label) => `Selected ${n}: ${label}.`,
    cancel: "Cancelled.",
    errors: {
      GEOCODE_EMPTY: (_d, q) => `Could not find "${q ?? "that place"}". Try a landmark name.`,
      GEOCODE_STATUS: (d) => `Could not search for that place (${d ?? "error"}).`,
      GEOCODE_FAILED: () => "Could not reach the place search. Check your internet and try again.",
      ROUTE_STATUS: (d) => `Routing service error (${d ?? "error"}). Try again.`,
      ROUTE_EMPTY: () => "No route found between these points.",
      ROUTE_NOSTEPS: () => "Route came back without steps. Try again.",
      ROUTE_FAILED: () => "Could not reach the routing service. Check your internet and try again.",
      ROUTE_COORDS: () =>
        "Those locations could not be used for routing. Please pick the destination again.",
    },
  },
  hindi: {
    destinationLabel: "मैं आपको कहाँ तक रास्ता दिखाऊँ?",
    destinationPlaceholder: "जैसे: मंगलोर रेलवे स्टेशन",
    planning: "योजना बन रही है…",
    planButton: "🧭 मेरा रास्ता बनाएँ",
    startButton: "▶ मार्गदर्शन शुरू करें",
    stopButton: "✕ मार्गदर्शन बंद करें",
    gettingLocation: "आपकी लोकेशन ले रहा हूँ…",
    findingDestination: "मंज़िल खोज रहा हूँ…",
    planningRoute: "रास्ता तैयार कर रहा हूँ…",
    summary: (label, km, minutes, firstStep) =>
      `${label} तक रास्ता: ${km} किलोमीटर, लगभग ${minutes} मिनट। पहला कदम: ${firstStep}`,
    guidanceStarted: "मार्गदर्शन शुरू। मैं हर मोड़ पर बोलूंगा।",
    guidanceStopped: "मार्गदर्शन बंद कर दिया।",
    arrivedSpoken: "मंज़िल पहुंच गए! बहुत बढ़िया।",
    arrivedTitle: "मंज़िल पहुंच गए! 🎉",
    planAnother: "नया रास्ता बनाएँ",
    thenMetres: (m) => `फिर ${Math.round(m / 10) * 10} मीटर बाकी।`,
    gpsUnavailable: "इस डिवाइस में GPS उपलब्ध नहीं है।",
    gpsPermission: "कृपया लोकेशन की अनुमति दें।",
    gpsNoFix: "GPS सिग्नल नहीं मिल रहा। बाहर या खुली जगह में आज़माएं।",
    foundMultiple: "डोरा को कई जगहें मिलीं:",
    choosePrompt: (max) => `कृपया 1 से ${max} तक में से एक बोलें।`,
    pickAgain: (max) => `कृपया 1 से ${max} तक में से कोई एक संख्या बोलें।`,
    taskNothingToConfirm: "अभी कुछ confirm करना बाकी नहीं है।",
    taskNotGuiding: "अभी मार्गदर्शन चालू नहीं है।",
    taskPlanFirst: "पहले मंज़िल plan करें — फिर मैं रास्ता बता सकती हूँ।",
    taskHelp: "आप बोल सकते हैं: मैं कहाँ हूँ, कितना दूर, दोहराओ, अगला, रास्ता बंद करो — या मंज़िल बदल।",
    taskMicDenied: "माइक्रोफ़ोन ब्लॉक है — आवाज़ से कंट्रोल के लिए browser settings में इसे allow करें।",
    rerouting: "आप रास्ते से हट गए — नया रास्ता निकाल रही हूँ। सुरक्षित रहें, एक पल रुकें।",
    rerouted: "नया रास्ता तैयार — मार्गदर्शन जारी।",
    rerouteFailed: "नया रास्ता नहीं मिला। सुरक्षित रुकें और मंज़िल दोबारा बताएँ।",
    locationExplainer: "📍 Planning के लिए आपकी location चाहिए — रास्ता वहीं से बनेगा।",
    selectedCandidate: (n, label) => `${n} चुना: ${label}.`,
    cancel: "रद्द कर दिया।",
    errors: {
      GEOCODE_EMPTY: (_d, q) => `"${q ?? "वह जगह"}" नहीं मिली। किसी प्रमुख जगह का नाम आज़माएँ।`,
      GEOCODE_STATUS: (d) => `जगह खोजने में समस्या (${d ?? "error"})।`,
      GEOCODE_FAILED: () => "जगह खोजने की सेवा तक पहुँच नहीं पा रहे। इंटरनेट जाँचें और फिर कोशिश करें।",
      ROUTE_STATUS: (d) => `रास्ता सेवा में समस्या (${d ?? "error"})। फिर कोशिश करें।`,
      ROUTE_EMPTY: () => "इन दोनों जगहों के बीच रास्ता नहीं मिला।",
      ROUTE_NOSTEPS: () => "रास्ते में कदम नहीं मिले। फिर कोशिश करें।",
      ROUTE_FAILED: () => "रास्ता सेवा तक पहुँच नहीं पा रहे। इंटरनेट जाँचें और फिर कोशिश करें।",
      ROUTE_COORDS: () => "इन जगहों का उपयोग रास्ते के लिए नहीं हो सका। कृपया मंज़िल फिर चुनें।",
    },
  },
  marathi: {
    destinationLabel: "मी तुम्हाला कुठपर्यंत रस्ता दाखवू?",
    destinationPlaceholder: "उदा. मंगळूर रेल्वे स्थानक",
    planning: "नकाशा तयार होतो आहे…",
    planButton: "🧭 माझा रस्ता बनवा",
    startButton: "▶ मार्गदर्शन सुरू करा",
    stopButton: "✕ मार्गदर्शन थांबवा",
    gettingLocation: "तुमचे स्थान घेत आहे…",
    findingDestination: "मंजिल शोधत आहे…",
    planningRoute: "रस्ता तयार करत आहे…",
    summary: (label, km, minutes, firstStep) =>
      `${label} पर्यंत रस्ता: ${km} किलोमीटर, जवळपास ${minutes} मिनिटे. पहिले पाऊल: ${firstStep}`,
    guidanceStarted: "मार्गदर्शन सुरू. प्रत्येक वळणावर मी सांगेन.",
    guidanceStopped: "मार्गदर्शन थांबवलं.",
    arrivedSpoken: "तुम्ही मंजिलीवर पोहोचला आहात! शाब्बास!",
    arrivedTitle: "मंजिलीवर पोहोचला! 🎉",
    planAnother: "नवीन रस्ता बनवा",
    thenMetres: (m) => `पुढे ${Math.round(m / 10) * 10} मीटर बाकी.`,
    gpsUnavailable: "या डिव्हाइसवर GPS उपलब्ध नाही.",
    gpsPermission: "कृपया स्थानाची परवानगी द्या.",
    gpsNoFix: "GPS सिग्नल मिळत नाहीये. बाहेर किंवा मोकळ्या जागी प्रयत्न करा.",
    foundMultiple: "डोराला अनेक जागा आढळल्या:",
    choosePrompt: (max) => `कृपया 1 ते ${max} पैकी एक सांगा.`,
    pickAgain: (max) => `कृपया 1 ते ${max} पैकी एक क्रमांक सांगा.`,
    taskNothingToConfirm: "सध्या काही confirm करायचं बाकी नाही.",
    taskNotGuiding: "सध्या मार्गदर्शन सुरू नाही.",
    taskPlanFirst: "आधी मंजिल plan करा — मग मी रस्ता सांगू शकते.",
    taskHelp: "तुम्ही म्हणू शकता: मी कुठे आहे, किती लांब, पुन्हा सांगा, पुढचं, मार्गदर्शन थांबवा — किंवा मंजिल बदल.",
    taskMicDenied: "मायक्रोफोन ब्लॉक आहे — आवाजाने नियंत्रणासाठी browser settings मध्ये तो allow करा.",
    rerouting: "तुम्ही रस्त्याबाहेर गेला आहात — नवीन रस्ता काढत आहे. सुरक्षित राहा, थोडं थांबा.",
    rerouted: "नवीन रस्ता तयार — मार्गदर्शन सुरू.",
    rerouteFailed: "नवीन रस्ता सापडला नाही. सुरक्षित थांबा आणि मंजिल पुन्हा सांगा.",
    locationExplainer: "📍 Planning साठी तुमचं स्थान लागेल — रस्ता तिथूनच बनेल.",
    selectedCandidate: (n, label) => `${n} निवडले: ${label}.`,
    cancel: "रद्द केलं.",
    errors: {
      GEOCODE_EMPTY: (_d, q) => `"${q ?? "ती जागा"}" सापडली नाही. कोणत्यातरी प्रमुख जागेचं नाव द्या.`,
      GEOCODE_STATUS: (d) => `जागा शोधण्यात अडचण (${d ?? "error"}).`,
      GEOCODE_FAILED: () => "जागा शोधण्याच्या सेवेपर्यंत पोहोचत नाहीये. इंटरनेट तपासा आणि पुन्हा प्रयत्न करा.",
      ROUTE_STATUS: (d) => `रस्ता सेवेत अडचण (${d ?? "error"}). पुन्हा प्रयत्न करा.`,
      ROUTE_EMPTY: () => "या दोन ठिकाणांमध्ये रस्ता सापडला नाही.",
      ROUTE_NOSTEPS: () => "रस्त्यात पायऱ्या नाहीत. पुन्हा प्रयत्न करा.",
      ROUTE_FAILED: () => "रस्ता सेवेपर्यंत पोहोचत नाहीये. इंटरनेट तपासा आणि पुन्हा प्रयत्न करा.",
      ROUTE_COORDS: () => "या ठिकाणी रस्त्यासाठी वापरता येणार नाहीत. कृपया मंजिल पुन्हा निवडा.",
    },
  },
  tamil: {
    destinationLabel: "எங்கு வழி காட்ட வேண்டும்?",
    destinationPlaceholder: "உதா: மங்களூரு ரயில் நிலையம்",
    planning: "திட்டமிடப்படுகிறது…",
    planButton: "🧭 எனக்கு வழியைத் திட்டமிடு",
    startButton: "▶ வழிகாட்டலைத் தொடங்கு",
    stopButton: "✕ வழிகாட்டலை நிறுத்து",
    gettingLocation: "உங்கள் இருப்பிடத்தைப் பெறுகிறேன்…",
    findingDestination: "இலக்கைத் தேடுகிறேன்…",
    planningRoute: "வழியைத் தயாரிக்கிறேன்…",
    summary: (label, km, minutes, firstStep) =>
      `${label} வரை வழி: ${km} கிலோமீட்டர், சுமார் ${minutes} நிமிடங்கள். முதல் படி: ${firstStep}`,
    guidanceStarted: "வழிகாட்டல் தொடங்கியது. ஒவ்வொரு திருப்பத்திலும் நான் சொல்கிறேன்.",
    guidanceStopped: "வழிகாட்டல் நிறுத்தப்பட்டது.",
    arrivedSpoken: "நீங்கள் இலக்கை அடைந்துவிட்டீர்கள்! வாழ்த்துகள்!",
    arrivedTitle: "இலக்கை அடைந்தீர்கள்! 🎉",
    planAnother: "புதிய வழியைத் திட்டமிடுங்கள்",
    thenMetres: (m) => `மேலும் ${Math.round(m / 10) * 10} மீட்டர் தூரம்.`,
    gpsUnavailable: "இந்த சாதனத்தில் GPS இல்லை.",
    gpsPermission: "இருப்பிட அனுமதியை வழங்கவும்.",
    gpsNoFix: "GPS சிக்னல் கிடைக்கவில்லை. வெளியே அல்லது திறந்த இடத்தில் முயற்சிக்கவும்.",
    foundMultiple: "டோராவுக்கு பல இடங்கள் கிடைத்தன:",
    choosePrompt: (max) => `1 முதல் ${max} வரை ஒன்றைச் சொல்லுங்கள்.`,
    pickAgain: (max) => `1 முதல் ${max} வரை ஒரு எண்ணைச் சொல்லுங்கள்.`,
    taskNothingToConfirm: "இப்போது உறுதிப்படுத்த ஒன்றும் இல்லை.",
    taskNotGuiding: "தற்போது வழிகாட்டல் இயங்கவில்லை.",
    taskPlanFirst: "முதலில் இலக்கைத் திட்டமிடுங்கள் — பிறகு நான் வழி காட்டுகிறேன்.",
    taskHelp: "நீங்கள் சொல்லலாம்: நான் எங்கே, எவ்வளவு தூரம், மீண்டும், அடுத்து, வழிகாட்டலை நிறுத்து — அல்லது இலக்கை மாற்று.",
    taskMicDenied: "மைக்கு தடுக்கப்பட்டுள்ளது — குரல் கட்டுப்பாட்டுக்கு browser settings-ல் அனுமதிக்கவும்.",
    rerouting: "நீங்கள் வழியிலிருந்து விலகிவிட்டீர்கள் — புதிய வழி தேடுகிறேன். பாதுகாப்பாக சற்று நிறுத்துங்கள்.",
    rerouted: "புதிய வழி தயார் — வழிகாட்டல் தொடர்கிறது.",
    rerouteFailed: "புதிய வழி கிடைக்கவில்லை. பாதுகாப்பாக நிறுத்தி இலக்கை மீண்டும் சொல்லுங்கள்.",
    locationExplainer: "📍 Planning-க்கு உங்கள் இருப்பிடம் தேவை — வழி அதிலிருந்தே உருவாகும்.",
    selectedCandidate: (n, label) => `${n} தேர்வு: ${label}.`,
    cancel: "ரத்து செய்யப்பட்டது.",
    errors: {
      GEOCODE_EMPTY: (_d, q) => `"${q ?? "அந்த இடம்"}" கிடைக்கவில்லை. ஒரு முக்கிய இடத்தின் பெயரை முயற்சிக்கவும்.`,
      GEOCODE_STATUS: (d) => `இடத் தேடலில் பிரச்சனை (${d ?? "error"}).`,
      GEOCODE_FAILED: () => "இடத் தேடல் சேவையை அணுக முடியவில்லை. இணையத்தைச் சரிபார்த்து முயற்சிக்கவும்.",
      ROUTE_STATUS: (d) => `வழி சேவையில் பிரச்சனை (${d ?? "error"}). மீண்டும் முயற்சிக்கவும்.`,
      ROUTE_EMPTY: () => "இந்த இரண்டு இடங்களுக்கும் இடையே வழி கிடைக்கவில்லை.",
      ROUTE_NOSTEPS: () => "வழியில் படிகள் இல்லை. மீண்டும் முயற்சிக்கவும்.",
      ROUTE_FAILED: () => "வழி சேவையை அணுக முடியவில்லை. இணையத்தைச் சரிபார்த்து முயற்சிக்கவும்.",
      ROUTE_COORDS: () => "இந்த இடங்களை வழிக்குப் பயன்படுத்த முடியவில்லை. தயவுசெய்து இலக்கை மீண்டும் தேர்ந்தெடுக்கவும்.",
    },
  },
};

/** Localize a JourneyError for display and speech. */
export function journeyErrorMessage(
  err: unknown,
  lang: JourneyLanguage
): string {
  const t = journeyStrings[lang];
  if (err instanceof JourneyError) {
    return t.errors[err.code](err.status ? String(err.status) : undefined, err.query);
  }
  return t.errors.ROUTE_FAILED();
}

/**
 * Parse a spoken/typed selection into a candidate index (0-based), or null
 * when the input is not a valid number. Deterministic, all four languages,
 * digits + cardinal words + "number N" / ordinal "second". NEVER guesses.
 */
export function parseSpokenIndex(text: string, max: number): number | null {
  const t = (text ?? "").toLowerCase().trim();
  if (!t) return null;

  const digit = t.match(/(?:^|\D)([1-9])(?:\D|$)/);
  const DIGIT_WORDS: Array<[string[], number]> = [
    [["1", "one", "एक", "एक", "ஒன்று", "first", "पहला", "पहिला", "முதல்"], 0],
    [["2", "two", "दो", "दोन", "இரண்டு", "second", "दूसरा", "दुसरा", "दुसरे", "இரண்டாவது"], 1],
    [["3", "three", "तीन", "तीन", "மூன்று", "third", "तीसरा", "तिसरा", "மூன்றாவது"], 2],
    [["4", "four", "चार", "चार", "நான்கு", "fourth", "चौथा", "चौथा", "நான்காவது"], 3],
    [["5", "five", "पाँच", "पाच", "ஐந்து", "fifth", "पांचवा", "पाचवा", "ஐந்தாவது"], 4],
  ];
  for (const [words, index] of DIGIT_WORDS) {
    for (const w of words) {
      const hit = t === w || t.includes(` ${w} `) || t.startsWith(`${w} `) || t.endsWith(` ${w}`);
      if (hit) return index < max ? index : null;
    }
  }
  if (digit) {
    const index = Number(digit[1]) - 1;
    return index >= 0 && index < max ? index : null;
  }
  return null;
}

/** Synthesise a spoken instruction from OSRM maneuver data — 4 languages. */
function buildInstruction(
  type: string,
  modifier: string | undefined,
  name: string,
  distance: number,
  lang: JourneyLanguage
): string {
  const hindi = lang === "hindi";
  const onto =
    name
      ? hindi
        ? ` ${name} पर`
        : lang === "marathi"
          ? ` ${name} वर`
          : lang === "tamil"
            ? ` ${name} நோக்கி`
            : ` onto ${name}`
      : "";
  const dist =
    lang === "english"
      ? distance >= 1000
        ? `${(distance / 1000).toFixed(1)} kilometres`
        : `${Math.round(distance / 10) * 10} metres`
      : lang === "hindi"
        ? distance >= 1000
          ? `${(distance / 1000).toFixed(1)} किलोमीटर`
          : `${Math.round(distance / 10) * 10} मीटर`
        : lang === "marathi"
          ? distance >= 1000
            ? `${(distance / 1000).toFixed(1)} किलोमीटर`
            : `${Math.round(distance / 10) * 10} मीटर`
          : distance >= 1000
            ? `${(distance / 1000).toFixed(1)} கிலோமீட்டர்`
            : `${Math.round(distance / 10) * 10} மீட்டர்`;
  const sideLeft = hindi ? "बाएं" : lang === "marathi" ? "डावीकडे" : "இடதுபுறம்";
  const sideRight = hindi ? "दाएं" : lang === "marathi" ? "उजवीकडे" : "வலதுபுறம்";
  const side = modifier === "left" ? sideLeft : modifier === "right" ? sideRight : "";

  switch (type) {
    case "depart":
      if (lang === "english") return `Start${onto} — continue ${dist}.`;
      if (hindi) return `शुरू करें${onto} — ${dist} तक सीधे चलें।`;
      if (lang === "marathi") return `सुरुवात करा${onto} — ${dist} इतके सरळ चला.`;
      return `தொடங்குங்கள்${onto} — ${dist} நேராக செல்லுங்கள்.`;
    case "turn":
      if (modifier === "left") {
        if (lang === "english") return `Turn left${onto} — ${dist}.`;
        if (hindi) return `बाएं मुड़ें${onto} — ${dist}।`;
        if (lang === "marathi") return `डावीकडे वळा${onto} — ${dist}.`;
        return `இடதுபுறம் திரும்புங்கள்${onto} — ${dist}.`;
      }
      if (modifier === "right") {
        if (lang === "english") return `Turn right${onto} — ${dist}.`;
        if (hindi) return `दाएं मुड़ें${onto} — ${dist}।`;
        if (lang === "marathi") return `उजवीकडे वळा${onto} — ${dist}.`;
        return `வலதுபுறம் திரும்புங்கள்${onto} — ${dist}.`;
      }
      if (modifier === "straight") {
        if (lang === "english") return `Continue straight — ${dist}.`;
        if (hindi) return `सीधे चलते रहें — ${dist}।`;
        if (lang === "marathi") return `सरळ चलत रहा — ${dist}.`;
        return `நேராக செல்லுங்கள் — ${dist}.`;
      }
      if (lang === "english") return `Take the ${modifier ?? "turn"}${onto} — ${dist}.`;
      if (hindi) return `${modifier ?? "मुड़ें"}${onto} — ${dist}।`;
      return `${side || (lang === "marathi" ? "वळा" : "திரும்பு")}${onto} — ${dist}.`;
    case "end of road":
      if (lang === "english")
        return `At the end of the road, turn ${modifier ?? "right"}${onto} — ${dist}.`;
      if (hindi)
        return `सड़क के अंत पर ${side} मुड़ें${onto} — ${dist}।`;
      if (lang === "marathi")
        return `रस्त्याच्या शेवटी ${side} वळा${onto} — ${dist}.`;
      return `சாலையின் முடிவில் ${side} திரும்புங்கள்${onto} — ${dist}.`;
    case "roundabout":
      if (lang === "english") return `At the roundabout, exit${onto} — ${dist}.`;
      if (hindi) return `गोल चक्कर से निकलें${onto} — ${dist}।`;
      if (lang === "marathi") return `गोळ्यातून बाहेर पडा${onto} — ${dist}.`;
      return `சுற்றுவளையத்திலிருந்து வெளியேறுங்கள்${onto} — ${dist}.`;
    case "new name":
      if (lang === "english") return `Continue${onto} — ${dist}.`;
      if (hindi) return `सीधे चलते रहें${onto} — ${dist}।`;
      if (lang === "marathi") return `सरळ चलत रहा${onto} — ${dist}.`;
      return `நேராக செல்லுங்கள்${onto} — ${dist}.`;
    case "merge":
      if (lang === "english") return `Merge${onto} — ${dist}.`;
      if (hindi) return `सड़क में शामिल हों${onto} — ${dist}।`;
      if (lang === "marathi") return `रस्त्यात सामील व्हा${onto} — ${dist}.`;
      return `சாலையில் இணையுங்கள்${onto} — ${dist}.`;
    case "fork":
      if (lang === "english") return `At the fork, keep ${modifier ?? "right"}${onto} — ${dist}.`;
      if (hindi) return `फोर्क में ${side || "दाएं"} जाएं${onto} — ${dist}।`;
      if (lang === "marathi") return `दुभाज्यात ${side || "उजवीकडे"} जा${onto} — ${dist}.`;
      return `பிரிவில் ${side || "வலதுபுறம்"} செல்லுங்கள்${onto} — ${dist}.`;
    case "arrive":
      if (lang === "english") return "You have arrived at your destination.";
      if (hindi) return "मंज़िल पहुंच गए।";
      if (lang === "marathi") return "मंजिलीवर पोहोचला आहात.";
      return "நீங்கள் இலக்கை அடைந்துவிட்டீர்கள்.";
    default:
      if (lang === "english") return `Continue — ${dist}.`;
      if (hindi) return `आगे बढ़ें — ${dist}।`;
      if (lang === "marathi") return `पुढे जा — ${dist}.`;
      return `தொடர்ந்து செல்லுங்கள் — ${dist}.`;
  }
}

/**
 * Geocode a destination query into up to 5 candidates (P0-2). The CALLER
 * resolves ambiguity — a single result may be auto-selected, multiple
 * results must be presented to the user. Never a silent first choice.
 */
/** One Nominatim forward search → parsed candidates. Shared by both tiers. */
async function nominatimSearch(url: string, query: string): Promise<GeocodeCandidate[]> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch {
    throw new JourneyError("GEOCODE_FAILED");
  }
  if (!res.ok) throw new JourneyError("GEOCODE_STATUS", res.status);
  let data: Array<{
    lat: string;
    lon: string;
    display_name: string;
    type?: string;
    place_id?: number;
  }>;
  try {
    data = (await res.json()) as typeof data;
  } catch {
    throw new JourneyError("GEOCODE_STATUS", res.status);
  }
  if (!data.length) throw new JourneyError("GEOCODE_EMPTY", undefined, query);
  return data.map((c) => ({
    lat: parseFloat(c.lat),
    lon: parseFloat(c.lon),
    label: c.display_name.split(",").slice(0, 3).join(", "),
    type: c.type ?? "",
    placeId: c.place_id,
  }));
}

/** Dedupe key: stable place_id when present, else normalized identity. */
function candidateKey(c: GeocodeCandidate): string {
  return c.placeId != null
    ? `id:${c.placeId}`
    : `${c.label.toLowerCase()}|${c.lat.toFixed(5)}|${c.lon.toFixed(5)}`;
}

/** Cap for the merged candidate list (UI shows all, voice speaks top 5). */
export const MERGED_CANDIDATE_LIMIT = 8;

/**
 * C1 — two-tier destination search:
 *
 *   1. LOCAL bounded search  — viewbox around the user + bounded=1
 *                              (Nominatim ONLY searches inside the box)
 *   2. GLOBAL search         — the original unbounded query
 *
 * Merge: ALL local results first (Nominatim's relevance order preserved),
 * then global-only results, deduped, capped. Deterministic and explainable:
 * "nearby relevant first, global fallback after" — never a pure distance
 * sort, never a silent first pick. No location → single global search
 * (unchanged behavior).
 */
export async function geocodeCandidates(
  query: string,
  bias?: GeoPoint
): Promise<GeocodeCandidate[]> {
  const globalUrl =
    `${NOMINATIM_URL}?q=${encodeURIComponent(query)}` +
    `&format=json&limit=5&countrycodes=in&accept-language=en`;

  if (!bias) {
    return nominatimSearch(globalUrl, query);
  }

  const boundedUrl =
    `${NOMINATIM_URL}?q=${encodeURIComponent(query)}` +
    `&format=json&limit=5&countrycodes=in&accept-language=en` +
    `&viewbox=${bias.lon - 0.5},${bias.lat + 0.5},${bias.lon + 0.5},${bias.lat - 0.5}` +
    `&bounded=1`;

  const [localSettled, globalSettled] = await Promise.allSettled([
    nominatimSearch(boundedUrl, query),
    nominatimSearch(globalUrl, query),
  ]);

  const local = localSettled.status === "fulfilled" ? localSettled.value : [];
  const global = globalSettled.status === "fulfilled" ? globalSettled.value : [];

  if (!local.length && !global.length) {
    // Both tiers found nothing (or both failed) → existing honest error.
    if (localSettled.status === "rejected") throw localSettled.reason;
    if (globalSettled.status === "rejected") throw globalSettled.reason;
    throw new JourneyError("GEOCODE_EMPTY", undefined, query);
  }

  // Merge: local first, then global-only; dedupe (local occurrence wins).
  const seen = new Set<string>();
  const merged: GeocodeCandidate[] = [];
  for (const candidate of [...local, ...global]) {
    const key = candidateKey(candidate);
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(candidate);
    }
  }
  return merged.slice(0, MERGED_CANDIDATE_LIMIT);
}

/** Single-result convenience wrapper (kept for API compatibility). */
export async function geocodeDestination(query: string): Promise<GeocodeResult> {
  const [first] = await geocodeCandidates(query);
  return { lat: first.lat, lon: first.lon, label: first.label };
}

/**
 * Runtime coordinate validation (micro-hardening): geocoded values come
 * from a third-party JSON response via parseFloat and the user's GPS, and
 * they are interpolated into the OSRM request URL. Both ends are validated
 * as finite numbers within the geographic ranges BEFORE any request URL is
 * constructed. Invalid input raises the existing typed error path — no
 * request is sent, no fallback coordinates are invented.
 */
export function isValidCoordinate(point: GeoPoint): boolean {
  return (
    Number.isFinite(point.lat) &&
    Number.isFinite(point.lon) &&
    point.lat >= -90 &&
    point.lat <= 90 &&
    point.lon >= -180 &&
    point.lon <= 180
  );
}

/** Fetch a route; profile picks the right free OSRM server per travel mode. */
export async function fetchRoute(
  mode: "walking" | "driving",
  from: GeoPoint,
  to: GeoPoint,
  lang: JourneyLanguage
): Promise<JourneyRoute> {
  if (!isValidCoordinate(from) || !isValidCoordinate(to)) {
    throw new JourneyError("ROUTE_COORDS");
  }
  const server =
    mode === "walking"
      ? "https://routing.openstreetmap.de/routed-foot/route/v1/foot"
      : "https://router.project-osrm.org/route/v1/driving";
  const url =
    `${server}/${from.lon},${from.lat};${to.lon},${to.lat}` +
    `?overview=false&alternatives=false&steps=true`;

  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  } catch {
    throw new JourneyError("ROUTE_FAILED");
  }
  if (!res.ok) throw new JourneyError("ROUTE_STATUS", res.status);
  let json: {
    routes?: Array<{
      distance?: number;
      duration?: number;
      legs?: Array<{
        steps?: Array<{
          name?: string;
          distance?: number;
          maneuver?: { type?: string; modifier?: string; location?: [number, number] };
        }>;
      }>;
    }>;
  };
  try {
    json = await res.json();
  } catch {
    throw new JourneyError("ROUTE_STATUS", res.status);
  }
  const route = json?.routes?.[0];
  if (!route) throw new JourneyError("ROUTE_EMPTY");

  const steps: JourneyStep[] = [];
  for (const leg of route.legs ?? []) {
    for (const step of leg.steps ?? []) {
      const type = step.maneuver?.type ?? "continue";
      const stepName = step.name ?? "";
      steps.push({
        instruction: buildInstruction(
          type,
          step.maneuver?.modifier,
          stepName,
          step.distance ?? 0,
          lang
        ),
        name: stepName,
        distance: step.distance ?? 0,
        lat: step.maneuver?.location?.[1] ?? from.lat,
        lon: step.maneuver?.location?.[0] ?? from.lon,
        maneuver: type,
      });
    }
  }
  if (!steps.length) throw new JourneyError("ROUTE_NOSTEPS");

  return {
    distance: route.distance ?? 0,
    duration: route.duration ?? 0,
    steps,
    profile: mode,
  };
}

/** Reroute policy (C2): constants + pure decision — unit-testable. */
export const OFFROUTE_THRESHOLD_M = 50;
export const OFFROUTE_CONSECUTIVE_FIXES = 3;
export const REROUTE_COOLDOWN_MS = 45_000;
export const REROUTE_MAX_ATTEMPTS = 3;

export interface RerouteState {
  offRouteCount: number;
  lastRerouteAt: number;
  attempts: number;
}

export function evaluateReroute(
  state: RerouteState,
  offByMeters: number,
  now: number
): { reroute: boolean; next: RerouteState } {
  const count = offByMeters > OFFROUTE_THRESHOLD_M ? state.offRouteCount + 1 : 0;
  const next: RerouteState = { ...state, offRouteCount: count };
  const cooled = now - state.lastRerouteAt >= REROUTE_COOLDOWN_MS;
  const reroute =
    count >= OFFROUTE_CONSECUTIVE_FIXES &&
    state.attempts < REROUTE_MAX_ATTEMPTS &&
    cooled;
  if (reroute) {
    next.offRouteCount = 0;
    next.lastRerouteAt = now;
    next.attempts = state.attempts + 1;
  }
  return { reroute, next };
}

/** Haversine distance in meters. */
export function distanceMeters(a: GeoPoint, b: GeoPoint): number {
  const R = 6371000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLon = ((b.lon - a.lon) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Remaining distance to destination given the current nearest step index. */
export function remainingDistance(
  route: JourneyRoute,
  nearestIndex: number
): number {
  let remaining = 0;
  for (let i = nearestIndex; i < route.steps.length; i++) {
    remaining += route.steps[i].distance;
  }
  return remaining;
}
