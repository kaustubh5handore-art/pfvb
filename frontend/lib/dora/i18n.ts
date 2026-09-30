"use client";

/**
 * Dora message catalog (V2 Phase 3) — the four languages PFVB actually
 * supports. Intent/action names stay language-independent internally
 * (see intents.ts); only user-facing Dora strings are localized here.
 *
 * Honest language scope: these are the strings PFVB itself authors.
 * Gemini answers already follow the user's language via /api/ask.
 */

import type { Settings } from "@/lib/settings";

type PrimaryLanguage = Settings["primaryLanguage"];

export interface DoraStrings {
  greetingVoice: string;
  greetingText: string;
  greetingNoVoice: string;
  voiceNoteNoVoice: string;
  offline: string;
  helpHome: string;
  helpGuide: string;
  opened: string;
  grievanceOpened: string;
  sosOpened: string;
  settingsOpened: string;
  readAloud: string;
  repeatLast: string;
  stopped: string;
  goingBack: string;
  settingDone: string;
  askError: string;
  inputPlaceholder: string;
  inputPlaceholderListening: string;
}

const ENGLISH: DoraStrings = {
  greetingVoice:
    "Hi, I'm Dora. Press the microphone and tell me what you need — or type below. I can navigate, read documents, file complaints, and more.",
  greetingText:
    "Hi, I'm Dora. Tell me what you need — navigate, read a document, file a complaint, or ask anything. Voice is optional.",
  greetingNoVoice:
    "Hi, I'm Dora. Voice isn't available right now — type below or use the quick buttons. Everything works.",
  voiceNoteNoVoice:
    "Voice input isn't available in this browser. Typing works fully.",
  offline:
    "You appear to be offline. On-device tools (SOS, reminders, captions, sound alerts) still work — AI answers and saving need the internet.",
  helpHome:
    "You are on your PFVB home — Dora, quick actions, and your tools by category. Tell me what you need.",
  helpGuide:
    "You are on the Portal Guide. Choose a service and PFVB walks you through every step aloud. For OTPs and passwords: always type them yourself.",
  opened: "Opening it for you.",
  grievanceOpened:
    "Sure, I'll guide you through it. The complaint page has your history and the review step.",
  sosOpened:
    "Opening emergency help. Your contacts and 112 are one tap away — nothing is sent automatically.",
  settingsOpened: "Opening the Accessibility Center.",
  readAloud: "Reading this page aloud.",
  repeatLast: "Repeating my last message.",
  stopped: "Stopped.",
  goingBack: "Going back.",
  settingDone: "Done — the setting is applied across PFVB.",
  askError:
    "I couldn't reach PFVB's assistant just now. Your words were not lost — try again in a moment, or use the tools from the menu.",
  inputPlaceholder: "Type to Dora",
  inputPlaceholderListening: "Listening…",
};

const HINDI: DoraStrings = {
  greetingVoice:
    "नमस्ते, मैं डोरा हूँ। माइक दबाएँ और बताएँ कि आपको क्या चाहिए — या नीचे लिखें। मैं रास्ता बता सकती हूँ, दस्तावेज़ पढ़ सकती हूँ, शिकायत दर्ज कर सकती हूँ।",
  greetingText:
    "नमस्ते, मैं डोरा हूँ। बताइए क्या चाहिए — रास्ता, दस्तावेज़ पढ़ना, शिकायत दर्ज करना, या कोई सवाल। आवाज़ की ज़रूरत नहीं है।",
  greetingNoVoice:
    "नमस्ते, मैं डोरा हूँ। अभी आवाज़ उपलब्ध नहीं है — नीचे लिखें या बटन इस्तेमाल करें। सब काम करेगा।",
  voiceNoteNoVoice:
    "इस ब्राउज़र में आवाज़ से बताना उपलब्ध नहीं है। लिखना पूरी तरह काम करता है।",
  offline:
    "आप ऑफ़लाइन लग रहे हैं। डिवाइस पर चलने वाले टूल (SOS, रिमाइंडर, कैप्शन) चालू रहेंगे — AI जवाब और सेव के लिए इंटरनेट चाहिए।",
  helpHome:
    "आप PFVB के होम पर हैं — डोरा, क्विक एक्शन, और श्रेणी के हिसाब से आपके टूल। बताइए क्या चाहिए।",
  helpGuide:
    "आप पोर्टल गाइड पर हैं। सेवा चुनें — PFVB हर कदम बोलकर बताएगा। OTP और पासवर्ड हमेशा खुद टाइप करें।",
  opened: "खोल रही हूँ।",
  grievanceOpened:
    "ज़रूर, मैं पूरा process समझाऊँगी। शिकायत पेज पर आपका इतिहास और review step है।",
  sosOpened:
    "आपातकालीन मदद खोल रही हूँ। आपके संपर्क और 112 एक टैप पर हैं — कुछ भी अपने आप नहीं भेजा जाता।",
  settingsOpened: "सुगम्यता केंद्र खोल रही हूँ।",
  readAloud: "यह पन्ना पढ़कर सुनाती हूँ।",
  repeatLast: "अपना आख़िरी जवाब दोहरा रही हूँ।",
  stopped: "बंद कर दिया।",
  goingBack: "पीछे जा रही हूँ।",
  settingDone: "हो गया — सेटिंग पूरे PFVB में लागू है।",
  askError:
    "PFVB के सहायक तक अभी संपर्क नहीं हो पा रहा। आपके शब्द सुरक्षित हैं — थोड़ी देर में फिर कोशिश करें, या मेनू से टूल इस्तेमाल करें।",
  inputPlaceholder: "डोरा को लिखें",
  inputPlaceholderListening: "सुन रही हूँ…",
};

const MARATHI: DoraStrings = {
  greetingVoice:
    "नमस्कार, मी डोरा. मायक दाबा आणि सांगा काय हवंय — किंवा खाली लिहा. मी रस्ता सांगू शकते, दस्तऐवज वाचू शकते, तक्रार नोंदवू शकते.",
  greetingText:
    "नमस्कार, मी डोरा. सांगा काय हवंय — रस्ता, दस्तऐवज वाचणे, तक्रार नोंदवणे, किंवा प्रश्न. आवाजाची गरज नाही.",
  greetingNoVoice:
    "नमस्कार, मी डोरा. आता आवाज उपलब्ध नाही — खाली लिहा किंवा बटणे वापरा. सगळं काम करेल.",
  voiceNoteNoVoice:
    "या ब्राउझरमध्ये आवाजाने सांगण्याची सुविधा नाही. टाइप करणं पूर्णपणे चालतं.",
  offline:
    "तुम्ही ऑफलाइन वाटता. डिव्हाइसवरील साधने (SOS, रिमाइंडर, कॅप्शन) चालू राहतील — AI उत्तरे आणि जतनासाठी इंटरनेट लागतो.",
  helpHome:
    "तुम्ही PFVB च्या होमवर आहात — डोरा, क्विक ॲक्शन आणि तुम्ही साधने गटानुसार. सांगा काय हवंय.",
  helpGuide:
    "तुम्ही पोर्टल गाइडवर आहात. सेवा निवडा — PFVB प्रत्येक पायरी ऐकून सांगेल. OTP आणि पासवर्ड नेहमी स्वतः टाइप करा.",
  opened: "उघडत आहे.",
  grievanceOpened:
    "नक्की, मी संपूर्ण प्रक्रिया सांगेन. तक्रार पानावर तुमचा इतिहास आणि तपासणीची पायरी आहे.",
  sosOpened:
    "आपत्कालीन मदत उघडत आहे. तुमचे संपर्क आणि 112 एका टॅपवर आहेत — काहीही आपोआप पाठवलं जात नाही.",
  settingsOpened: "सुलभता केंद्र उघडत आहे.",
  readAloud: "हे पान वाचून दाखवते.",
  repeatLast: "माझं शेवटचं उत्तर पुन्हा सांगते.",
  stopped: "थांबवलं.",
  goingBack: "मागे जात आहे.",
  settingDone: "झालं — सेटिंग संपूर्ण PFVB मध्ये लागू झाली.",
  askError:
    "PFVB च्या मदतनीसापर्यंत अजून संपर्क होत नाहीये. तुमचे शब्द सुरक्षित आहेत — थोड्या वेळाने पुन्हा प्रयत्न करा किंवा मेनूमधील साधने वापरा.",
  inputPlaceholder: "डोराला लिहा",
  inputPlaceholderListening: "ऐकत आहे…",
};

const TAMIL: DoraStrings = {
  greetingVoice:
    "வணக்கம், நான் டோரா. மைக்கை அழுத்தி உங்களுக்கு என்ன தேவை என்று சொல்லுங்கள் — அல்லது கீழே தட்டச்சு செய்யுங்கள். வழி காட்டவும், ஆவணங்களைப் படிக்கவும், புகார் அளிக்கவும் உதவுகிறேன்.",
  greetingText:
    "வணக்கம், நான் டோரா. உங்களுக்கு என்ன தேவை என்று சொல்லுங்கள் — வழி, ஆவணம் படித்தல், புகார், அல்லது கேள்வி. குரல் தேவையில்லை.",
  greetingNoVoice:
    "வணக்கம், நான் டோரா. இப்போது குரல் இல்லை — கீழே தட்டச்சு செய்யுங்கள் அல்லது பொத்தான்களைப் பயன்படுத்துங்கள். எல்லாம் வேலை செய்யும்.",
  voiceNoteNoVoice:
    "இந்த உலாவியில் குரல் உள்ளீடு இல்லை. தட்டச்சு முழுமையாக வேலை செய்யும்.",
  offline:
    "நீங்கள் ஆஃப்லைனில் இருக்கிறீர்கள். சாதனத்தில் இயங்கும் கருவிகள் (SOS, நினைவூட்டல்கள், வசனங்கள்) வேலை செய்யும் — AI பதில்களுக்கும் சேமிப்புக்கும் இணையம் தேவை.",
  helpHome:
    "நீங்கள் PFVB முகப்பில் இருக்கிறீர்கள் — டோரா, விரைவுச் செயல்கள், வகைப்படுத்தப்பட்ட கருவிகள். உங்களுக்கு என்ன தேவை என்று சொல்லுங்கள்.",
  helpGuide:
    "நீங்கள் இணைய வழிகாட்டியில் இருக்கிறீர்கள். சேவையைத் தேர்ந்தெடுங்கள் — ஒவ்வொரு படியையும் PFVB குரலில் சொல்லித் தரும். OTP மற்றும் கடவுச்சொல்லை நீங்களே தட்டச்சு செய்யவும்.",
  opened: "திறக்கிறேன்.",
  grievanceOpened:
    "நிச்சயமாக, நான் வழிகாட்டுகிறேன். புகார் பக்கத்தில் உங்கள் வரலாறும் சரிபார்ப்புப் படியும் உள்ளன.",
  sosOpened:
    "அவசர உதவியைத் திறக்கிறேன். உங்கள் தொடர்புகளும் 112 ஒரு தட்டில் உள்ளன — எதுவும் தானாக அனுப்பப்படாது.",
  settingsOpened: "அணுகல் மையத்தைத் திறக்கிறேன்.",
  readAloud: "இந்தப் பக்கத்தைப் படித்துக் காட்டுகிறேன்.",
  repeatLast: "என் கடைசி பதிலை மீண்டும் சொல்கிறேன்.",
  stopped: "நிறுத்தப்பட்டது.",
  goingBack: "திரும்பிச் செல்கிறேன்.",
  settingDone: "முடிந்தது — அமைப்பு முழு PFVB-லும் பொருந்தும்.",
  askError:
    "PFVB உதவியாளரை இப்போது அணுக முடியவில்லை. உங்கள் சொற்கள் இழக்கப்படவில்லை — சற்று நேரம் கழித்து மீண்டும் முயற்சிக்கவும், அல்லது மெனுவில் உள்ள கருவிகளைப் பயன்படுத்தவும்.",
  inputPlaceholder: "டோராவுக்கு தட்டச்சு செய்யுங்கள்",
  inputPlaceholderListening: "கேட்கிறேன்…",
};

export const DORA_STRINGS: Record<PrimaryLanguage, DoraStrings> = {
  english: ENGLISH,
  hindi: HINDI,
  marathi: MARATHI,
  tamil: TAMIL,
};

/** Recognition locale for the user's primary language (where supported). */
export function recognitionLocale(language: PrimaryLanguage): string {
  switch (language) {
    case "hindi":
      return "hi-IN";
    case "marathi":
      return "mr-IN";
    case "tamil":
      return "ta-IN";
    default:
      return "en-IN";
  }
}

/**
 * Voice auto-match for spoken output: prefers an installed voice whose
 * language matches the user's primary language. Returns null when no
 * matching voice exists — the caller then shows text only (never
 * mispronounces with an unrelated voice).
 */
export function pickVoice(
  voices: Array<{ lang: string; voiceURI: string }>,
  language: PrimaryLanguage,
  preferredVoiceURI: string | null
): { voiceURI: string | null } {
  if (preferredVoiceURI) {
    const chosen = voices.find((v) => v.voiceURI === preferredVoiceURI);
    if (chosen) return { voiceURI: chosen.voiceURI };
  }
  const prefixes: Record<PrimaryLanguage, string[]> = {
    english: ["en-IN", "en-GB", "en"],
    hindi: ["hi"],
    marathi: ["mr"],
    tamil: ["ta"],
  };
  const match = voices.find((v) =>
    prefixes[language].some((p) => v.lang.replace("_", "-").toLowerCase().startsWith(p))
  );
  if (match) return { voiceURI: match.voiceURI };
  // English falls back to any installed voice (pronunciation still fine);
  // non-English languages without a matching voice stay text-only.
  if (language === "english" && voices.length > 0) {
    return { voiceURI: null }; // null = let the runtime pick its default
  }
  return { voiceURI: null };
}

export function doraStrings(language: PrimaryLanguage): DoraStrings {
  return DORA_STRINGS[language] ?? ENGLISH;
}
