/**
 * gazeVoiceGuidance.ts — audio-first gaze guidance engine (Phase 17).
 *
 * A transition-based announcement coordinator over PFVB's EXISTING voice
 * architecture. It does not speak by itself: the caller injects a `speak`
 * function (the app's useVoiceOutput pipeline — browser TTS honoring the
 * user's language, rate and chosen voice; NO cloud service, NO network).
 *
 * Design contracts (T4):
 *  - Transition-based: events announce when a condition first becomes true;
 *    identical events inside the cooldown are suppressed (no per-frame
 *    chatter — the engine holds NO timers and NO listeners, so repeated
 *    events can never accumulate background work).
 *  - `cancel()` drops pending conversational state and invokes the caller's
 *    `cancelSpeech` so stale utterances die on stop/restart/pause/unmount.
 *  - `repeatLast()` re-speaks the current instruction on demand (accessible
 *    repeat control) without waiting for a new transition.
 *  - `dispose()` is terminal: later notify() calls are ignored (a disposed
 *    engine can never speak from a dead session's callbacks).
 *
 * PHRASES: English texts follow the mission's exact examples. Hindi,
 * Marathi and Tamil texts are short original translations of those
 * instructions (not copied from any external corpus); each carries a
 * romanised fallback used by useVoiceOutput only when the platform has no
 * native voice for the language (its existing contract).
 *
 * PRIVACY: phrases are static catalog text — never coordinates, never raw
 * diagnostics, never user data. Nothing here touches the network or disk.
 */

import type { FaceCondition } from "@/lib/control/facePositioning";
import type { VoiceLanguage } from "@/lib/voiceSelect";

/** Guidance languages — the app's four primary languages. */
export type GuidanceLanguage = VoiceLanguage;

/** Structured guidance events emitted by the gaze adapter (evidence-gated). */
export type GuidanceEvent =
  | { kind: "camera-started" }
  | { kind: "face"; condition: FaceCondition }
  /** Phase 17.1/T2: the positioning stage opens (before any target). */
  | { kind: "face-instructions" }
  /** Phase 17.1/T2: face stable+centered for the full stability window. */
  | { kind: "face-ready-hold" }
  | { kind: "calibration-restarted" }
  | { kind: "point"; index: number; name: string; total?: number }
  | { kind: "point-advance"; completedIndex: number; nextName: string | null; total?: number }
  /** Phase 17.1/T3: a point is taking too long — helpful nudge, no advance. */
  | { kind: "point-nudge"; index: number }
  /** Phase 17.1/T5: the post-fit validation pass opens over the 9 targets. */
  | { kind: "validation-start" }
  /** Phase 17.1/T5: one validation target — look and hold. */
  | { kind: "validation-point"; index: number; name: string; total?: number }
  /** Phase 17.1/T5: a validation target's alignment criteria PASSED. */
  | { kind: "validation-point-ok"; index: number }
  /** Phase 17.1/T5: alignment poor at a validation target — retry it. */
  | { kind: "validation-point-failed"; index: number }
  /** Phase 17.1/T5: full validation passed — gaze control is ready. */
  | { kind: "validation-success" }
  /** Phase 17.5/T3: the independent four-point held-out pass opens
   *  (targets the FIT never saw — upstream Peekr validationPoints). */
  | { kind: "independent-validation-start" }
  /** Phase 17.5/T3: one independent target — look and hold. */
  | { kind: "independent-validation-point"; index: number; name: string }
  /** Phase 17.5/T3: an independent target's alignment criteria PASSED. */
  | { kind: "independent-validation-point-ok"; index: number }
  /** Phase 17.5/T3: alignment poor at an independent target — retry it. */
  | { kind: "independent-validation-point-failed"; index: number }
  /** Phase 17.5: all four held-out checks passed — gaze control is ready. */
  | { kind: "independent-validation-success" }
  /** Phase 17.5: a held-out check failed — the mapping is not trusted. */
  | { kind: "independent-validation-failed" }
  | { kind: "calibration-success"; imprecise: boolean }
  | { kind: "calibration-failed" }
  | { kind: "dwell-target" }
  | { kind: "dwell-done"; success: boolean }
  | { kind: "paused" }
  | { kind: "stopped" }
  | { kind: "camera-lost" };

export interface GuidancePhrase {
  text: string;
  roman?: string;
  /** Interrupt (cancel queued speech) — failures and camera loss only. */
  interrupt?: boolean;
}

/** On-screen direction words per calibration target name (PEEKR order). */
const DIRECTIONS: Record<
  GuidanceLanguage,
  Record<string, { text: string; roman?: string }>
> = {
  english: {
    "top-left": { text: "upper-left" },
    "top-center": { text: "upper-center" },
    "top-right": { text: "upper-right" },
    "center-left": { text: "center-left" },
    center: { text: "center" },
    "center-right": { text: "center-right" },
    "bottom-left": { text: "lower-left" },
    "bottom-center": { text: "lower-center" },
    "bottom-right": { text: "lower-right" },
    "independent-top-left": { text: "upper-left" },
    "independent-top-right": { text: "upper-right" },
    "independent-bottom-left": { text: "lower-left" },
    "independent-bottom-right": { text: "lower-right" },
    // Phase 18: experimental dense-grid sectors (4×4 at 0.12/0.38/0.62/0.88)
    "dense-top-far-left": { text: "top, far left" },
    "dense-top-mid-left": { text: "top, left of center" },
    "dense-top-mid-right": { text: "top, right of center" },
    "dense-top-far-right": { text: "top, far right" },
    "dense-upper-far-left": { text: "upper half, far left" },
    "dense-upper-mid-left": { text: "upper half, left of center" },
    "dense-upper-mid-right": { text: "upper half, right of center" },
    "dense-upper-far-right": { text: "upper half, far right" },
    "dense-lower-far-left": { text: "lower half, far left" },
    "dense-lower-mid-left": { text: "lower half, left of center" },
    "dense-lower-mid-right": { text: "lower half, right of center" },
    "dense-lower-far-right": { text: "lower half, far right" },
    "dense-bottom-far-left": { text: "bottom, far left" },
    "dense-bottom-mid-left": { text: "bottom, left of center" },
    "dense-bottom-mid-right": { text: "bottom, right of center" },
    "dense-bottom-far-right": { text: "bottom, far right" },
  },
  hindi: {
    "top-left": { text: "ऊपर-बाएँ", roman: "upar-baen" },
    "top-center": { text: "ऊपर-बीच", roman: "upar-beech" },
    "top-right": { text: "ऊपर-दाएँ", roman: "upar-daen" },
    "center-left": { text: "बीच-बाएँ", roman: "beech-baen" },
    center: { text: "बीच में", roman: "beech mein" },
    "center-right": { text: "बीच-दाएँ", roman: "beech-daen" },
    "bottom-left": { text: "नीचे-बाएँ", roman: "neeche-baen" },
    "bottom-center": { text: "नीचे-बीच", roman: "neeche-beech" },
    "bottom-right": { text: "नीचे-दाएँ", roman: "neeche-daen" },
    "independent-top-left": { text: "ऊपर-बाएँ", roman: "upar-baen" },
    "independent-top-right": { text: "ऊपर-दाएँ", roman: "upar-daen" },
    "independent-bottom-left": { text: "नीचे-बाएँ", roman: "neeche-baen" },
    "independent-bottom-right": { text: "नीचे-दाएँ", roman: "neeche-daen" },
    "dense-top-far-left": { text: "ऊपर, सबसे बाएँ", roman: "upar, sabse baen" },
    "dense-top-mid-left": { text: "ऊपर, बीच से बाएँ", roman: "upar, beech se baen" },
    "dense-top-mid-right": { text: "ऊपर, बीच से दाएँ", roman: "upar, beech se daen" },
    "dense-top-far-right": { text: "ऊपर, सबसे दाएँ", roman: "upar, sabse daen" },
    "dense-upper-far-left": { text: "ऊपरी आधा, सबसे बाएँ", roman: "upari adha, sabse baen" },
    "dense-upper-mid-left": { text: "ऊपरी आधा, बीच से बाएँ", roman: "upari adha, beech se baen" },
    "dense-upper-mid-right": { text: "ऊपरी आधा, बीच से दाएँ", roman: "upari adha, beech se daen" },
    "dense-upper-far-right": { text: "ऊपरी आधा, सबसे दाएँ", roman: "upari adha, sabse daen" },
    "dense-lower-far-left": { text: "निचला आधा, सबसे बाएँ", roman: "nichla adha, sabse baen" },
    "dense-lower-mid-left": { text: "निचला आधा, बीच से बाएँ", roman: "nichla adha, beech se baen" },
    "dense-lower-mid-right": { text: "निचला आधा, बीच से दाएँ", roman: "nichla adha, beech se daen" },
    "dense-lower-far-right": { text: "निचला आधा, सबसे दाएँ", roman: "nichla adha, sabse daen" },
    "dense-bottom-far-left": { text: "नीचे, सबसे बाएँ", roman: "neeche, sabse baen" },
    "dense-bottom-mid-left": { text: "नीचे, बीच से बाएँ", roman: "neeche, beech se baen" },
    "dense-bottom-mid-right": { text: "नीचे, बीच से दाएँ", roman: "neeche, beech se daen" },
    "dense-bottom-far-right": { text: "नीचे, सबसे दाएँ", roman: "neeche, sabse daen" },
  },
  marathi: {
    "top-left": { text: "वर-डावीकडे", roman: "var-davikade" },
    "top-center": { text: "वर-मध्य", roman: "var-madhy" },
    "top-right": { text: "वर-उजवीकडे", roman: "var-ujvikade" },
    "center-left": { text: "मध्य-डावीकडे", roman: "madhy-davikade" },
    center: { text: "मध्य", roman: "madhy" },
    "center-right": { text: "मध्य-उजवीकडे", roman: "madhy-ujvikade" },
    "bottom-left": { text: "खाली-डावीकडे", roman: "khali-davikade" },
    "bottom-center": { text: "खाली-मध्य", roman: "khali-madhy" },
    "bottom-right": { text: "खाली-उजवीकडे", roman: "khali-ujvikade" },
    "independent-top-left": { text: "वर-डावीकडे", roman: "var-davikade" },
    "independent-top-right": { text: "वर-उजवीकडे", roman: "var-ujvikade" },
    "independent-bottom-left": { text: "खाली-डावीकडे", roman: "khali-davikade" },
    "independent-bottom-right": { text: "खाली-उजवीकडे", roman: "khali-ujvikade" },
    "dense-top-far-left": { text: "वर, सर्वात डावीकडे", roman: "var, sarvat davikade" },
    "dense-top-mid-left": { text: "वर, मध्यापासून डावीकडे", roman: "var, madhyapasun davikade" },
    "dense-top-mid-right": { text: "वर, मध्यापासून उजवीकडे", roman: "var, madhyapasun ujvikade" },
    "dense-top-far-right": { text: "वर, सर्वात उजवीकडे", roman: "var, sarvat ujvikade" },
    "dense-upper-far-left": { text: "वरचा अर्धा भाग, सर्वात डावीकडे", roman: "varcha ardha bhag, sarvat davikade" },
    "dense-upper-mid-left": { text: "वरचा अर्धा भाग, मध्यापासून डावीकडे", roman: "varcha ardha bhag, madhyapasun davikade" },
    "dense-upper-mid-right": { text: "वरचा अर्धा भाग, मध्यापासून उजवीकडे", roman: "varcha ardha bhag, madhyapasun ujvikade" },
    "dense-upper-far-right": { text: "वरचा अर्धा भाग, सर्वात उजवीकडे", roman: "varcha ardha bhag, sarvat ujvikade" },
    "dense-lower-far-left": { text: "खालचा अर्धा भाग, सर्वात डावीकडे", roman: "khalacha ardha bhag, sarvat davikade" },
    "dense-lower-mid-left": { text: "खालचा अर्धा भाग, मध्यापासून डावीकडे", roman: "khalacha ardha bhag, madhyapasun davikade" },
    "dense-lower-mid-right": { text: "खालचा अर्धा भाग, मध्यापासून उजवीकडे", roman: "khalacha ardha bhag, madhyapasun ujvikade" },
    "dense-lower-far-right": { text: "खालचा अर्धा भाग, सर्वात उजवीकडे", roman: "khalacha ardha bhag, sarvat ujvikade" },
    "dense-bottom-far-left": { text: "खाली, सर्वात डावीकडे", roman: "khali, sarvat davikade" },
    "dense-bottom-mid-left": { text: "खाली, मध्यापासून डावीकडे", roman: "khali, madhyapasun davikade" },
    "dense-bottom-mid-right": { text: "खाली, मध्यापासून उजवीकडे", roman: "khali, madhyapasun ujvikade" },
    "dense-bottom-far-right": { text: "खाली, सर्वात उजवीकडे", roman: "khali, sarvat ujvikade" },
  },
  tamil: {
    "top-left": { text: "மேல் இடது", roman: "mel idathu" },
    "top-center": { text: "மேல் நடு", roman: "mel naru" },
    "top-right": { text: "மேல் வலது", roman: "mel valathu" },
    "center-left": { text: "நடு இடது", roman: "naru idathu" },
    center: { text: "நடு", roman: "naru" },
    "center-right": { text: "நடு வலது", roman: "naru valathu" },
    "bottom-left": { text: "கீழ் இடது", roman: "kel idathu" },
    "bottom-center": { text: "கீழ் நடு", roman: "kel naru" },
    "bottom-right": { text: "கீழ் வலது", roman: "kel valathu" },
    "independent-top-left": { text: "மேல் இடது", roman: "mel idathu" },
    "independent-top-right": { text: "மேல் வலது", roman: "mel valathu" },
    "independent-bottom-left": { text: "கீழ் இடது", roman: "kel idathu" },
    "independent-bottom-right": { text: "கீழ் வலது", roman: "kel valathu" },
    "dense-top-far-left": { text: "மேல், மிக இடது", roman: "mel, miga idathu" },
    "dense-top-mid-left": { text: "மேல், நடுவில் இருந்து இடது", roman: "mel, naduvil irunthu idathu" },
    "dense-top-mid-right": { text: "மேல், நடுவில் இருந்து வலது", roman: "mel, naduvil irunthu valathu" },
    "dense-top-far-right": { text: "மேல், மிக வலது", roman: "mel, miga valathu" },
    "dense-upper-far-left": { text: "மேல் பாதி, மிக இடது", roman: "mel paathi, miga idathu" },
    "dense-upper-mid-left": { text: "மேல் பாதி, நடுவில் இருந்து இடது", roman: "mel paathi, naduvil irunthu idathu" },
    "dense-upper-mid-right": { text: "மேல் பாதி, நடுவில் இருந்து வலது", roman: "mel paathi, naduvil irunthu valathu" },
    "dense-upper-far-right": { text: "மேல் பாதி, மிக வலது", roman: "mel paathi, miga valathu" },
    "dense-lower-far-left": { text: "கீழ் பாதி, மிக இடது", roman: "kel paathi, miga idathu" },
    "dense-lower-mid-left": { text: "கீழ் பாதி, நடுவில் இருந்து இடது", roman: "kel paathi, naduvil irunthu idathu" },
    "dense-lower-mid-right": { text: "கீழ் பாதி, நடுவில் இருந்து வலது", roman: "kel paathi, naduvil irunthu valathu" },
    "dense-lower-far-right": { text: "கீழ் பாதி, மிக வலது", roman: "kel paathi, miga valathu" },
    "dense-bottom-far-left": { text: "கீழ், மிக இடது", roman: "kel, miga idathu" },
    "dense-bottom-mid-left": { text: "கீழ், நடுவில் இருந்து இடது", roman: "kel, naduvil irunthu idathu" },
    "dense-bottom-mid-right": { text: "கீழ், நடுவில் இருந்து வலது", roman: "kel, naduvil irunthu valathu" },
    "dense-bottom-far-right": { text: "கீழ், மிக வலது", roman: "kel, miga valathu" },
  },
};

/** Catalog: one entry per event kind per language (original short text). */
const CATALOG: Record<GuidanceLanguage, Record<string, GuidancePhrase>> = {
  english: {
    "camera-started": {
      text: "Camera started. Move into camera view.",
    },
    "face-no-face": { text: "Move into camera view" },
    "face-face-too-far": { text: "Move closer" },
    "face-face-too-close": { text: "Move back slightly" },
    // Instruction = the corrective direction (measured condition inverted):
    // face-left (user on their own left) → move right.
    "face-face-left": { text: "Move slightly right" },
    "face-face-right": { text: "Move slightly left" },
    "face-face-top": { text: "Move slightly down" },
    "face-face-bottom": { text: "Move slightly up" },
    "face-face-not-frontal": { text: "Keep your face straight" },
    "face-face-centered": { text: "Hold still" },
    "face-face-unstable": { text: "Face not detected. Reposition" },
    "face-tracking-lost": { text: "Face not detected. Reposition" },
    "face-face-ready": { text: "Starting calibration..." },
    "face-instructions": {
      text: "Center your face.",
    },
    "face-ready-hold": {
      text: "Starting calibration...",
    },
    "calibration-restarted": { text: "Calibration restarted." },
    point: {
      text: "Point {n} of {total}. Look toward the {dir} area of the screen and hold still.",
    },
    "point-advance": {
      text: "Point {n} complete. Now look toward the {dir} area and hold still.",
    },
    "point-advance-last": { text: "Point {total} complete. Fitting calibration." },
    "point-nudge": {
      text: "Still on point {n}. Keep looking at the marker and hold still.",
    },
    "validation-start": {
      text: "Checking the calibration. Look at each marker again and hold still.",
    },
    "validation-point": {
      text: "Validation point {n} of {total}. Look toward the {dir} area and hold still.",
    },
    "validation-point-ok": { text: "Point {n} verified." },
    "validation-point-failed": {
      text: "The gaze position does not match the target yet. Keep your face steady and try this point again.",
    },
    "validation-success": {
      text: "Calibration successful. Gaze control is ready.",
    },
    "independent-validation-start": {
      text: "Calibration accepted. Now checking accuracy at four new positions the calibration did not use.",
    },
    "independent-validation-point": {
      text: "Accuracy check {n} of 4. Look toward the {dir} area and hold still.",
    },
    "independent-validation-point-ok": { text: "Accuracy check point {n} passed." },
    "independent-validation-point-failed": {
      text: "The gaze position does not match this accuracy target yet. Keep your face steady and try this point again.",
    },
    "independent-validation-success": {
      text: "Accuracy checks passed at all four held-out positions. Gaze control is ready.",
    },
    "independent-validation-failed": {
      text: "Accuracy check failed at a held-out position. The calibration cannot be trusted yet. Keep your face steady and try again.",
      interrupt: true,
    },
    "calibration-success": {
      text: "Calibration completed successfully.",
    },
    "calibration-success-imprecise": {
      text: "Calibration completed, but it may be imprecise. Selections can sometimes miss. You can recalibrate from the settings.",
    },
    "calibration-failed": {
      text: "Calibration could not be completed. Keep your face steady and try again.",
      interrupt: true,
    },
    "dwell-target": {
      text: "Target detected. Hold your gaze to select.",
    },
    "dwell-done-success": { text: "Selection complete." },
    "dwell-done-failed": { text: "Not selected." },
    paused: { text: "Gaze control paused." },
    stopped: { text: "Gaze control stopped." },
    "camera-lost": {
      text: "Camera lost. Gaze control stopped.",
      interrupt: true,
    },
  },
  hindi: {
    "camera-started": {
      text: "कैमरा चालू हो गया है। कैमरे के सामने आएं।",
      roman: "Camera chalu ho gaya hai. Camera ke samne aayein.",
    },
    "face-no-face": {
      text: "कैमरे के सामने आएं",
      roman: "Camera ke samne aayein",
    },
    "face-face-too-far": {
      text: "पास आएं",
      roman: "Paas aayein",
    },
    "face-face-too-close": {
      text: "थोड़ा पीछे जाएं",
      roman: "Thoda peeche jaayein",
    },
    "face-face-left": {
      text: "थोड़ा दाएँ जाएँ",
      roman: "Thoda daen jaayein",
    },
    "face-face-right": {
      text: "थोड़ा बाएँ जाएँ",
      roman: "Thoda baen jaayein",
    },
    "face-face-top": {
      text: "थोड़ा नीचे आएँ",
      roman: "Thoda neeche aayein",
    },
    "face-face-bottom": {
      text: "थोड़ा ऊपर आएँ",
      roman: "Thoda upar aayein",
    },
    "face-face-not-frontal": {
      text: "चेहरा सीधा रखें",
      roman: "Chehra seedha rakhein",
    },
    "face-face-centered": {
      text: "स्थिर रहें",
      roman: "Sthir rahein",
    },
    "face-face-unstable": {
      text: "चेहरा नहीं दिखा। फिर से सामने आएं",
      roman: "Chehra nahin dikha. Phir se samne aayein",
    },
    "face-tracking-lost": {
      text: "चेहरा नहीं दिखा। फिर से सामने आएं",
      roman: "Chehra nahin dikha. Phir se samne aayein",
    },
    "face-face-ready": {
      text: "कैलिब्रेशन शुरू हो रहा है...",
      roman: "Calibration shuru ho raha hai...",
    },
    "face-instructions": {
      text: "चेहरा बीच में लाएं।",
      roman: "Chehra beech mein laayein.",
    },
    "face-ready-hold": {
      text: "कैलिब्रेशन शुरू हो रहा है...",
      roman: "Calibration shuru ho raha hai...",
    },
    "calibration-restarted": {
      text: "कैलिब्रेशन फिर से शुरू हो रहा है।",
      roman: "Calibration phir se shuru ho raha hai.",
    },
    point: {
      text: "बिंदु {n} में से {total}। स्क्रीन के {dir} हिस्से की ओर देखें और रुके रहें।",
      roman: "Bindu {n} mein se {total}. Screen ke {dir} hisse ki or dekhein aur ruke rahein.",
    },
    "point-advance": {
      text: "बिंदु {n} पूरा हुआ। अब स्क्रीन के {dir} हिस्से की ओर देखें और रुके रहें।",
      roman: "Bindu {n} pura hua. Ab screen ke {dir} hisse ki or dekhein aur ruke rahein.",
    },
    "point-advance-last": {
      text: "बिंदु {total} पूरा हुआ। कैलिब्रेशन तैयार हो रहा है।",
      roman: "Bindu {total} pura hua. Calibration taiyar ho raha hai.",
    },
    "point-nudge": {
      text: "अभी भी बिंदु {n} पर। निशान की ओर देखते रहें और रुके रहें।",
      roman: "Abhi bhi bindu {n} par. Nishan ki or dekhte rahein aur ruke rahein.",
    },
    "validation-start": {
      text: "कैलिब्रेशन जाँच रहा है। हर निशान की ओर फिर से देखें और रुके रहें।",
      roman: "Calibration jaanch raha hai. Har nishan ki or phir se dekhein aur ruke rahein.",
    },
    "validation-point": {
      text: "जाँच बिंदु {n} में से {total}। स्क्रीन के {dir} हिस्से की ओर देखें और रुके रहें।",
      roman: "Jaanch bindu {n} mein se {total}. Screen ke {dir} hisse ki or dekhein aur ruke rahein.",
    },
    "validation-point-ok": { text: "बिंदु {n} जाँच पास।", roman: "Bindu {n} jaanch pass." },
    "validation-point-failed": {
      text: "गेज़ की जगह अभी लक्ष्य से मेल नहीं खाती। चेहरा स्थिर रखें और इस बिंदु पर फिर से कोशिश करें।",
      roman: "Gaze ki jagah abhi lakshya se mel nahi khati. Chehra sthir rakhein aur is bindu par phir se koshish karein.",
    },
    "validation-success": {
      text: "कैलिब्रेशन सफल। गेज़ नियंत्रण तैयार है।",
      roman: "Calibration safal. Gaze niyantran taiyar hai.",
    },
    "independent-validation-start": {
      text: "कैलिब्रेशन स्वीकृत। अब चार नई स्थितियों पर सटीकता जाँची जा रही है जिन्हें कैलिब्रेशन ने उपयोग नहीं किया।",
      roman: "Calibration swikrit. Ab chaar nai sthitiyon par sateekta jaanchi ja rahi hai jinhen calibration ne upyog nahi kiya.",
    },
    "independent-validation-point": {
      text: "सटीकता जाँच {n} में से 4। {dir} क्षेत्र की ओर देखें और स्थिर रहें।",
      roman: "Sateekta jaanch {n} mein se 4. {dir} kshetra ki ore dekhein aur sthir rahein.",
    },
    "independent-validation-point-ok": { text: "सटीकता जाँच बिंदु {n} पास।", roman: "Sateekta jaanch bindu {n} pass." },
    "independent-validation-point-failed": {
      text: "गेज़ की जगह इस सटीकता लक्ष्य से अभी मेल नहीं खाती। चेहरा स्थिर रखें और फिर से कोशिश करें।",
      roman: "Gaze ki jagah is sateekta lakshya se abhi mel nahi khati. Chehra sthir rakhein aur phir se koshish karein.",
    },
    "independent-validation-success": {
      text: "चारों होल्ड-आउट स्थितियों पर सटीकता जाँच पास। गेज़ नियंत्रण तैयार है।",
      roman: "Charon held-out sthitiyon par sateekta jaanch pass. Gaze niyantran taiyar hai.",
    },
    "independent-validation-failed": {
      text: "होल्ड-आउट स्थिति पर सटीकता जाँच विफल। कैलिब्रेशन अभी भरोसेमंद नहीं है। चेहरा स्थिर रखें और फिर से कोशिश करें।",
      roman: "Held-out sthiti par sateekta jaanch vifal. Calibration abhi bharosemand nahi hai. Chehra sthir rakhein aur phir se koshish karein.",
      interrupt: true,
    },
    "calibration-success": {
      text: "कैलिब्रेशन सफलतापूर्वक पूरा हुआ।",
      roman: "Calibration safaltapurvak pura hua.",
    },
    "calibration-success-imprecise": {
      text: "कैलिब्रेशन पूरा हुआ, पर सटीकता कम हो सकती है। चयन कभी-कभी गलत हो सकते हैं। सेटिंग्स से फिर से कैलिब्रेशन कर सकते हैं।",
      roman: "Calibration pura hua, par sateekta kam ho sakti hai. Chunav kabhi-kabhi galat ho sakte hain. Settings se phir se calibration kar sakte hain.",
    },
    "calibration-failed": {
      text: "कैलिब्रेशन पूरा नहीं हो सका। चेहरा स्थिर रखें और फिर से कोशिश करें।",
      roman: "Calibration pura nahi ho saka. Chehra sthir rakhein aur phir se koshish karein.",
      interrupt: true,
    },
    "dwell-target": {
      text: "लक्ष्य मिल गया। चयन के लिए नज़र टिकाए रखें।",
      roman: "Lakshya mil gaya. Chunav ke liye nazar tikaye rakhein.",
    },
    "dwell-done-success": {
      text: "चयन पूरा हुआ।",
      roman: "Chunav pura hua.",
    },
    "dwell-done-failed": {
      text: "चयन नहीं हुआ।",
      roman: "Chunav nahi hua.",
    },
    paused: {
      text: "गेज़ नियंत्रण रोक दिया गया।",
      roman: "Gaze niyantran rok diya gaya.",
    },
    stopped: {
      text: "गेज़ नियंत्रण बंद कर दिया गया।",
      roman: "Gaze niyantran band kar diya gaya.",
    },
    "camera-lost": {
      text: "कैमरा नहीं मिल रहा। गेज़ नियंत्रण बंद कर दिया गया।",
      roman: "Camera nahi mil raha. Gaze niyantran band kar diya gaya.",
      interrupt: true,
    },
  },
  marathi: {
    "camera-started": {
      text: "कॅमेरा सुरू झाला आहे। कॅमेरासमोर या.",
      roman: "Camera suru zhala ahe. Cameraasamor ya.",
    },
    "face-no-face": {
      text: "कॅमेरासमोर या",
      roman: "Cameraasamor ya",
    },
    "face-face-too-far": {
      text: "जवळ या",
      roman: "Javal ya",
    },
    "face-face-too-close": {
      text: "थोडे मागे व्हा",
      roman: "Thode maage vha",
    },
    "face-face-left": {
      text: "थोडे उजवीकडे व्हा",
      roman: "Thode ujveekade vha",
    },
    "face-face-right": {
      text: "थोडे डावीकडे व्हा",
      roman: "Thode daaveekade vha",
    },
    "face-face-top": {
      text: "थोडे खाली व्हा",
      roman: "Thode khaalee vha",
    },
    "face-face-bottom": {
      text: "थोडे वर व्हा",
      roman: "Thode var vha",
    },
    "face-face-not-frontal": {
      text: "चेहरा सरळ ठेवा",
      roman: "Chehra saral theva",
    },
    "face-face-centered": {
      text: "शांत राहा",
      roman: "Shaant raaha",
    },
    "face-face-unstable": {
      text: "चेहरा आढळला नाही. पुन्हा समोर या",
      roman: "Chehra aadhalla naahi. Punha samor ya",
    },
    "face-tracking-lost": {
      text: "चेहरा आढळला नाही. पुन्हा समोर या",
      roman: "Chehra aadhalla naahi. Punha samor ya",
    },
    "face-face-ready": {
      text: "कॅलिब्रेशन सुरू होत आहे...",
      roman: "Calibration suru hot aahe...",
    },
    "face-instructions": {
      text: "चेहरा मध्यभागी आणा.",
      roman: "Chehra madhyabhagi aana.",
    },
    "face-ready-hold": {
      text: "कॅलिब्रेशन सुरू होत आहे...",
      roman: "Calibration suru hot aahe...",
    },
    "calibration-restarted": {
      text: "कॅलिब्रेशन पुन्हा सुरू होत आहे.",
      roman: "Calibration punha suru hot ahe.",
    },
    point: {
      text: "बिंदू {n} पैकी {total}। स्क्रीनच्या {dir} बाजूकडे पाहा आणि थांबा.",
      roman: "Bindu {n} paiki {total}. Screencha {dir} bajukade paha aani thamba.",
    },
    "point-advance": {
      text: "बिंदू {n} पूर्ण झाला। आता स्क्रीनच्या {dir} बाजूकडे पाहा आणि थांबा.",
      roman: "Bindu {n} purn zhala. Ata screencha {dir} bajukade paha aani thamba.",
    },
    "point-advance-last": {
      text: "बिंदू {total} पूर्ण झाला। कॅलिब्रेशन तयार होत आहे.",
      roman: "Bindu {total} purn zhala. Calibration tayar hot ahe.",
    },
    "point-nudge": {
      text: "अजूनही बिंदू {n} वर। खूणकडे पाहत राहा आणि थांबा.",
      roman: "Ajunhi bindu {n} var. Khunkade pahat raha aani thamba.",
    },
    "validation-start": {
      text: "कॅलिब्रेशन तपासत आहे। प्रत्येक खूणकडे पुन्हा पाहा आणि थांबा.",
      roman: "Calibration tapat ahe. Pratyek khunkade punha paha aani thamba.",
    },
    "validation-point": {
      text: "तपास बिंदू {n} पैकी {total}। स्क्रीनच्या {dir} बाजूकडे पाहा आणि थांबा.",
      roman: "Tapas bindu {n} paiki {total}. Screencha {dir} bajukade paha aani thamba.",
    },
    "validation-point-ok": {
      text: "बिंदू {n} तपास पारित.",
      roman: "Bindu {n} tapas parit.",
    },
    "validation-point-failed": {
      text: "गेजची जागा अजून लक्ष्याशी जुळत नाही। चेहरा स्थिर ठेवा आणि या बिंदूवर पुन्हा प्रयत्न करा.",
      roman: "Gazechi jaga ajun lakshyashi julat nahi. Chehra sthir theva aani ya binduvar punha prayatna kara.",
    },
    "validation-success": {
      text: "कॅलिब्रेशन यशस्वी। गेज नियंत्रण तयार आहे.",
      roman: "Calibration yashasvi. Gaze niyantran tayar ahe.",
    },
    "independent-validation-start": {
      text: "कॅलिब्रेशन मान्य. आता चार नव्या ठिकाणी अचूकता तपासली जात आहे जी कॅलिब्रेशनने वापरल्या नाहीत.",
      roman: "Calibration manya. Aata chaar navya thikani achukta tapasli jaat ahi ji calibrationne vaparlya nahit.",
    },
    "independent-validation-point": {
      text: "अचूकता तपास {n} पैकी 4। {dir} भागाकडे पाहा आणि स्थिर राहा.",
      roman: "Achukta tapas {n} paiki 4. {dir} bhagakade paha aani sthir raha.",
    },
    "independent-validation-point-ok": { text: "अचूकता तपास बिंदू {n} पास.", roman: "Achukta tapas bindu {n} pass." },
    "independent-validation-point-failed": {
      text: "गेजची जागा या अचूकता लक्ष्याशी अजून जुळत नाही. चेहरा स्थिर ठेवा आणि पुन्हा प्रयत्न करा.",
      roman: "Gazechi jaga ya achukta lakshyashi ajun julat nahi. Chehra sthir theva aani punha prayatna kara.",
    },
    "independent-validation-success": {
      text: "चारही होल्ड-आउट ठिकाणी अचूकता तपास पास. गेज नियंत्रण तयार आहे.",
      roman: "Charihi held-out thikani achukta tapas pass. Gaze niyantran tayar ahe.",
    },
    "independent-validation-failed": {
      text: "होल्ड-आउट ठिकाणी अचूकता तपास अयशस्वी. कॅलिब्रेशन अजून विश्वासार्ह नाही. चेहरा स्थिर ठेवा आणि पुन्हा प्रयत्न करा.",
      roman: "Held-out thikani achukta tapas ayashasvi. Calibration ajun vishwasarha nahi. Chehra sthir theva aani punha prayatna kara.",
      interrupt: true,
    },
    "calibration-success": {
      text: "कॅलिब्रेशन यशस्वीरित्या पूर्ण झाले.",
      roman: "Calibration yashasviritya purn zhale.",
    },
    "calibration-success-imprecise": {
      text: "कॅलिब्रेशन पूर्ण झाले, पण अचूकता कमी असू शकते। निवडी कधीकधी चुकू शकतात। सेटिंग्जमधून पुन्हा कॅलिब्रेशन करू शकता.",
      roman: "Calibration purn zhale, pan achukta kami asu shakat. Nivdi kadhikadhi chuku shakatat. Settingsmadhun punha calibration karu shakta.",
    },
    "calibration-failed": {
      text: "कॅलिब्रेशन पूर्ण झाले नाही। चेहरा स्थिर ठेवा आणि पुन्हा प्रयत्न करा.",
      roman: "Calibration purn zhale nahi. Chehra sthir theva aani punha prayatna kara.",
      interrupt: true,
    },
    "dwell-target": {
      text: "लक्ष्य सापडले। निवडण्यासाठी दृष्टी टिकवून ठेवा.",
      roman: "Lakshya sapadle. Nivdnyasathi drushti tikavun theva.",
    },
    "dwell-done-success": {
      text: "निवड पूर्ण झाली.",
      roman: "Nivad purn zhali.",
    },
    "dwell-done-failed": {
      text: "निवड झाली नाही.",
      roman: "Nivad zhali nahi.",
    },
    paused: {
      text: "गेज नियंत्रण थांबवले.",
      roman: "Gaze niyantran thambavle.",
    },
    stopped: {
      text: "गेज नियंत्रण बंद केले.",
      roman: "Gaze niyantran band kele.",
    },
    "camera-lost": {
      text: "कॅमेरा सापडला नाही। गेज नियंत्रण बंद केले.",
      roman: "Camera sapadla nahi. Gaze niyantran band kele.",
      interrupt: true,
    },
  },
  tamil: {
    "camera-started": {
      text: "கேமரா இயக்கப்பட்டது. கேமரா முன் வாருங்கள்.",
      roman: "Camera iyakkappattathu. Camera mun vaarungal.",
    },
    "face-no-face": {
      text: "கேமரா முன் வாருங்கள்",
      roman: "Camera mun vaarungal",
    },
    "face-face-too-far": {
      text: "அருகில் வாருங்கள்",
      roman: "Arugil vaarungal",
    },
    "face-face-too-close": {
      text: "சற்று பின் செல்லுங்கள்",
      roman: "Satru pin sellungal",
    },
    "face-face-left": {
      text: "சற்று வலதுபுறம் நகருங்கள்",
      roman: "Satru valathupuram nagarungal",
    },
    "face-face-right": {
      text: "சற்று இடதுபுறம் நகருங்கள்",
      roman: "Satru idathupuram nagarungal",
    },
    "face-face-top": {
      text: "சற்று கீழே வாருங்கள்",
      roman: "Satru keezhe vaarungal",
    },
    "face-face-bottom": {
      text: "சற்று மேலே வாருங்கள்",
      roman: "Satru maele vaarungal",
    },
    "face-face-not-frontal": {
      text: "முகத்தை நேராக வையுங்கள்",
      roman: "Mugathai neraaga vaiyungal",
    },
    "face-face-centered": {
      text: "அசையாமல் இருங்கள்",
      roman: "Asaiyaamal irungal",
    },
    "face-face-unstable": {
      text: "முகம் தெரியவில்லை. மீண்டும் நிலைநிறுத்தவும்",
      roman: "Mugam theriyavillai. Meendum nilainiruthavum",
    },
    "face-tracking-lost": {
      text: "முகம் தெரியவில்லை. மீண்டும் நிலைநிறுத்தவும்",
      roman: "Mugam theriyavillai. Meendum nilainiruthavum",
    },
    "face-face-ready": {
      text: "அளவுத்திருத்தம் தொடங்குகிறது...",
      roman: "Alavuthiruththam thodangugirathu...",
    },
    "face-instructions": {
      text: "முகத்தை நடுவில் வைக்கவும்.",
      roman: "Mugathai naduvil vaikkavum.",
    },
    "face-ready-hold": {
      text: "அளவுத்திருத்தம் தொடங்குகிறது...",
      roman: "Alavuthiruththam thodangugirathu...",
    },
    "calibration-restarted": {
      text: "ஒருங்கிணைப்பு மீண்டும் தொடங்குகிறது.",
      roman: "Orunginaippu meendum thodangugirathu.",
    },
    point: {
      text: "புள்ளி {n}, {total} இல் ஒன்று. திரையின் {dir} பகுதியை நோக்கி பார்த்து நில்லுங்கள்.",
      roman: "Pulli {n}, {total} il ondru. Thiraiyin {dir} pagudhiyai nokki paarthu nillungal.",
    },
    "point-advance": {
      text: "புள்ளி {n} முடிந்தது. இப்போது திரையின் {dir} பகுதியை நோக்கி பார்த்து நில்லுங்கள்.",
      roman: "Pulli {n} mudinthathu. Ippothu thiraiyin {dir} pagudhiyai nokki paarthu nillungal.",
    },
    "point-advance-last": {
      text: "புள்ளி {total} முடிந்தது. ஒருங்கிணைப்பு தயாராகிறது.",
      roman: "Pulli {total} mudinthathu. Orunginaippu thayaragirathu.",
    },
    "point-nudge": {
      text: "இன்னும் புள்ளி {n} இல். குறியீட்டை நோக்கி பார்த்துக் கொண்டே நில்லுங்கள்.",
      roman: "Innum pulli {n} il. Kuriyittai nokki paarthu konde nillungal.",
    },
    "validation-start": {
      text: "ஒருங்கிணைப்பை சரிபார்க்கிறது. ஒவ்வொரு குறியீட்டையும் மீண்டும் பார்த்து நில்லுங்கள்.",
      roman: "Orunginaippai saripaarkirathu. Ovvoru kuriyittaiyum meendum paarthu nillungal.",
    },
    "validation-point": {
      text: "சரிபார்ப்பு புள்ளி {n}, {total} இல் ஒன்று. திரையின் {dir} பகுதியை நோக்கி பார்த்து நில்லுங்கள்.",
      roman: "Saripaarruppu pulli {n}, {total} il ondru. Thiraiyin {dir} pagudhiyai nokki paarthu nillungal.",
    },
    "validation-point-ok": {
      text: "புள்ளி {n} சரிபார்ப்பு வெற்றி.",
      roman: "Pulli {n} saripaarruppu vettri.",
    },
    "validation-point-failed": {
      text: "பார்வை இடம் இன்னும் இலக்குடன் பொருந்தவில்லை. முகத்தை நிலையாக வைத்து இப்புள்ளியில் மீண்டும் முயற்சிக்கவும்.",
      roman: "Paarvai idam innum ilakkudan porunthavillai. Mugathai nilaiyaaga vaithu ippulliyil meendum muyaatchikka vum.",
    },
    "validation-success": {
      text: "ஒருங்கிணைப்பு வெற்றி. கண் கட்டுப்பாடு தயாராக உள்ளது.",
      roman: "Orunginaippu vettri. Kan kattuppadu thayaraga ullathu.",
    },
    "independent-validation-start": {
      text: "ஒருங்கிணைப்பு ஏற்கப்பட்டது. இப்போது ஒருங்கிணைப்பு பயன்படுத்தாத நான்கு புதிய நிலைகளில் துல்லியம் சரிபார்க்கப்படுகிறது.",
      roman: "Orunginaippu erkapattathu. Ippodhu orunginaippu payanpadutthaatha naangu pudhiya nilaigalil thulliyam saribaarkkapadugirathu.",
    },
    "independent-validation-point": {
      text: "துல்லியம் சரிபார்ப்பு {n} / 4. {dir} பக்கம் பார்த்து நிலையாக இருங்கள்.",
      roman: "Thulliyam saribaarppu {n} / 4. {dir} pakkam paarthu nilaiyaaga irungal.",
    },
    "independent-validation-point-ok": { text: "துல்லியம் சரிபார்ப்பு புள்ளி {n} தேர்ச்சி.", roman: "Thulliyam saribaarppu pulli {n} therchi." },
    "independent-validation-point-failed": {
      text: "பார்வை இடம் இந்தத் துல்லிய இலக்குடன் இன்னும் பொருந்தவில்லை. முகத்தை நிலையாக வைத்து மீண்டும் முயற்சிக்கவும்.",
      roman: "Paarvai idam intha thulliya ilakkudan innum porunthavillai. Mugathai nilaiyaaga vaithu meendum muyaatchikka vum.",
    },
    "independent-validation-success": {
      text: "நான்கு ஹோல்ட்-அவுட் நிலைகளிலும் துல்லியம் சரிபார்ப்பு தேர்ச்சி. கண் கட்டுப்பாடு தயாராக உள்ளது.",
      roman: "Naangu held-out nilaigalilum thulliyam saribaarppu therchi. Kan kattuppadu thayaraga ullathu.",
    },
    "independent-validation-failed": {
      text: "ஹோல்ட்-அவுட் நிலையில் துல்லியம் சரிபார்ப்பு தோல்வி. ஒருங்கிணைப்பு இன்னும் நம்பகமானது அல்ல. முகத்தை நிலையாக வைத்து மீண்டும் முயற்சிக்கவும்.",
      roman: "Held-out nilaiyil thulliyam saribaarppu tholvi. Orunginaippu innum nambakamaanatha alla. Mugathai nilaiyaaga vaithu meendum muyaatchikka vum.",
      interrupt: true,
    },
    "calibration-success": {
      text: "ஒருங்கிணைப்பு வெற்றிகரமாக முடிந்தது.",
      roman: "Orunginaippu verkrikaramaaga mudinthathu.",
    },
    "calibration-success-imprecise": {
      text: "ஒருங்கிணைப்பு முடிந்தது, ஆனால் துல்லியம் குறைவாக இருக்கலாம். தேர்வுகள் சில நேரங்களில் தவறக்கூடும். அமைப்புகளிலிருந்து மீண்டும் ஒருங்கிணைக்கலாம்.",
      roman: "Orunginaippu mudinthathu, aanaal thulliyam kuraivaaga irukkalaam. Thervugal sila nerangalil thavarakkoodum. Amaippugalirunthu meendum orunginaikkalaam.",
    },
    "calibration-failed": {
      text: "ஒருங்கிணைப்பை முடிக்க முடியவில்லை. முகத்தை நிலையாக வைத்து மீண்டும் முயற்சிக்கவும்.",
      roman: "Orunginaippai mudikka mudiyavillai. Mugathai nilaiyaaga vaithu meendum muyaatchikka vum.",
      interrupt: true,
    },
    "dwell-target": {
      text: "இலக்கு கிடைத்தது. தேர்வு செய்ய பார்வையை நிலைநிறுத்துங்கள்.",
      roman: "Ilakku kidaithathu. Thervu seyya paarvaiyai nilainiruthungal.",
    },
    "dwell-done-success": {
      text: "தேர்வு முடிந்தது.",
      roman: "Thervu mudinthathu.",
    },
    "dwell-done-failed": {
      text: "தேர்வு ஆகவில்லை.",
      roman: "Thervu aagavillai.",
    },
    paused: {
      text: "கண் கட்டுப்பாடு தற்காலிகமாக நிறுத்தப்பட்டது.",
      roman: "Kan kattuppadu tharkaalikamaaga niruthappattathu.",
    },
    stopped: {
      text: "கண் கட்டுப்பாடு நிறுத்தப்பட்டது.",
      roman: "Kan kattuppadu niruthappattathu.",
    },
    "camera-lost": {
      text: "கேமரா கிடைக்கவில்லை. கண் கட்டுப்பாடு நிறுத்தப்பட்டது.",
      roman: "Camera kidaikkavillai. Kan kattuppadu niruthappattathu.",
      interrupt: true,
    },
  },
};

/** Cooldowns (ms): face guidance is slower-moving than discrete events. */
const FACE_SAME_REPEAT_MS = 6000;
const FACE_MIN_GAP_MS = 1500;
const EVENT_DEDUPE_MS = 1500;
const DWELL_TARGET_DEDUPE_MS = 2000;

export interface GuidanceEngineOptions {
  /**
   * Speak a phrase (maps to the app's useVoiceOutput speak contract).
   * `onEnd` (Phase 17.1) fires when the utterance FINISHES — or immediately
   * when it can never speak (TTS unavailable, empty text, dropped). Callers
   * must never wait on it as a hard requirement: always pair with a timeout.
   */
  speak: (
    text: string,
    roman: string | undefined,
    interrupt: boolean,
    onEnd?: () => void
  ) => void;
  /** Flush/cancel any queued speech (stop/restart/pause/dispose). */
  cancelSpeech: () => void;
  /** Clock injection for deterministic tests (default Date.now). */
  now?: () => number;
  /** Part 4: concise instructions during calibration (default false for test backward compatibility). */
  concise?: boolean;
}

export const CONCISE_CATALOG: Record<
  GuidanceLanguage,
  {
    noFace: GuidancePhrase;
    centerFace: GuidancePhrase;
    holdStill: GuidancePhrase;
    startingCal: GuidancePhrase;
    lookAtDot: GuidancePhrase;
    ready: GuidancePhrase;
  }
> = {
  english: {
    noFace: { text: "Face not detected." },
    centerFace: { text: "Center your face." },
    holdStill: { text: "Hold still." },
    startingCal: { text: "Starting calibration." },
    lookAtDot: { text: "Look at the dot." },
    ready: { text: "Eye control ready." },
  },
  hindi: {
    noFace: { text: "चेहरा नहीं दिखा।", roman: "Chehra nahin dikha." },
    centerFace: { text: "चेहरा बीच में लाएं।", roman: "Chehra beech mein laayein." },
    holdStill: { text: "स्थिर रहें।", roman: "Sthir rahein." },
    startingCal: { text: "कैलिब्रेशन शुरू हो रहा है।", roman: "Calibration shuru ho raha hai." },
    lookAtDot: { text: "बिंदु को देखें।", roman: "Bindu ko dekhein." },
    ready: { text: "आई कंट्रोल तैयार है।", roman: "Eye control taiyar hai." },
  },
  marathi: {
    noFace: { text: "चेहरा आढळला नाही.", roman: "Chehra aadhalla naahi." },
    centerFace: { text: "चेहरा मध्यभागी आणा.", roman: "Chehra madhyabhagi aana." },
    holdStill: { text: "स्थिर राहा.", roman: "Sthir raha." },
    startingCal: { text: "कॅलिब्रेशन सुरू होत आहे.", roman: "Calibration suru hot aahe." },
    lookAtDot: { text: "ठिपक्याकडे पहा.", roman: "Thipkyakade paha." },
    ready: { text: "आय कंट्रोल तयार आहे.", roman: "Eye control tyaar aahe." },
  },
  tamil: {
    noFace: { text: "முகம் கண்டறியப்படவில்லை.", roman: "Mugam kandariyappadavillai." },
    centerFace: { text: "முகத்தை நடுவில் வைக்கவும்.", roman: "Mugathai naduvil vaikkavum." },
    holdStill: { text: "அசையாமல் இருங்கள்.", roman: "Asaiyamal irungal." },
    startingCal: { text: "அளவீடு தொடங்குகிறது.", roman: "Alaveedu thodangugiradhu." },
    lookAtDot: { text: "புள்ளியைப் பார்க்கவும்.", roman: "Pulliyai paarkkavum." },
    ready: { text: "கண் கட்டுப்பாடு தயார்.", roman: "Kan kattuppadu thayaar." },
  },
};

export interface GuidanceEngine {
  /**
   * Feed an event; returns true if it was spoken (not suppressed).
   * `onSpoken` (Phase 17.1) is forwarded to speak's onEnd when the event
   * actually queues speech; invoked immediately when suppressed/unavailable
   * so speech-paced callers (calibration pacing) always unblock.
   */
  notify: (event: GuidanceEvent, onSpoken?: () => void) => boolean;
  /** Re-speaks the current instruction (accessible repeat control). */
  repeatLast: () => boolean;
  /** Drop conversational state and flush queued speech. */
  cancel: () => void;
  /** Terminal: ignore everything afterwards. */
  dispose: () => void;
  /** Last spoken text (diagnostics/repeat). */
  lastSpoken: () => string | null;
}

function directionFor(
  lang: GuidanceLanguage,
  name: string
): { text: string; roman?: string } {
  return DIRECTIONS[lang][name] ?? DIRECTIONS[lang].center!;
}

function pointText(
  lang: GuidanceLanguage,
  entry: GuidancePhrase,
  n: number,
  dirName: string,
  total?: number
): GuidancePhrase {
  const dir = directionFor(lang, dirName);
  // Phase 18/T3: {total} is the ACTIVE fitting-grid length (9 production /
  // 16 experimental dense). Absent total → production nine, so every
  // legacy caller's spoken text stays byte-identical.
  const totalStr = String(total ?? 9);
  const text = entry.text
    .replace("{n}", String(n))
    .replace("{total}", totalStr)
    .replace("{dir}", dir.text);
  const roman = entry.roman
    ? entry.roman
        .replace("{n}", String(n))
        .replace("{total}", totalStr)
        .replace("{dir}", dir.roman ?? dir.text)
    : undefined;
  return { text, roman, interrupt: entry.interrupt };
}

/** Resolve an event to its phrase (null = nothing to say). */
export function formatGuidance(
  event: GuidanceEvent,
  language: GuidanceLanguage
): GuidancePhrase | null {
  const cat = CATALOG[language] ?? CATALOG.english;
  switch (event.kind) {
    case "face": {
      const key =
        event.condition === "no-face"
          ? "face-no-face"
          : event.condition === "tracking-lost"
            ? "face-tracking-lost"
            : `face-${event.condition}`;
      return cat[key] ?? cat["face-face-unstable"] ?? null;
    }
    case "point": {
      const n = event.index + 1;
      return pointText(language, cat.point!, n, event.name, event.total);
    }
    case "point-advance": {
      if (event.nextName == null) {
        const entry = cat["point-advance-last"];
        return entry
          ? pointText(language, entry, event.completedIndex + 1, "center", event.total)
          : null;
      }
      const n = event.completedIndex + 1;
      return pointText(language, cat["point-advance"]!, n, event.nextName, event.total);
    }
    case "calibration-success": {
      const key = event.imprecise
        ? "calibration-success-imprecise"
        : "calibration-success";
      const entry = cat[key];
      return entry ? { ...entry } : null;
    }
    case "calibration-failed": {
      const entry = cat["calibration-failed"];
      return entry ? { ...entry } : null;
    }
    case "dwell-target": {
      const entry = cat["dwell-target"];
      return entry ? { ...entry } : null;
    }
    case "dwell-done": {
      const key = event.success ? "dwell-done-success" : "dwell-done-failed";
      const entry = cat[key];
      return entry ? { ...entry } : null;
    }
    case "camera-started": {
      const entry = cat["camera-started"];
      return entry ? { ...entry } : null;
    }
    case "face-instructions": {
      const entry = cat["face-instructions"];
      return entry ? { ...entry } : null;
    }
    case "face-ready-hold": {
      const entry = cat["face-ready-hold"];
      return entry ? { ...entry } : null;
    }
    case "point-nudge": {
      const n = event.index + 1;
      const entry = cat["point-nudge"];
      return entry ? pointText(language, entry, n, "center") : null;
    }
    case "validation-start": {
      const entry = cat["validation-start"];
      return entry ? { ...entry } : null;
    }
    case "validation-point": {
      const n = event.index + 1;
      const entry = cat["validation-point"];
      return entry ? pointText(language, entry, n, event.name, event.total) : null;
    }
    case "validation-point-ok": {
      const n = event.index + 1;
      const entry = cat["validation-point-ok"];
      return entry
        ? {
            text: entry.text.replace("{n}", String(n)),
            roman: entry.roman?.replace("{n}", String(n)),
          }
        : null;
    }
    case "validation-point-failed": {
      const entry = cat["validation-point-failed"];
      return entry ? { ...entry } : null;
    }
    case "validation-success": {
      const entry = cat["validation-success"];
      return entry ? { ...entry } : null;
    }
    case "independent-validation-start": {
      const entry = cat["independent-validation-start"];
      return entry ? { ...entry } : null;
    }
    case "independent-validation-point": {
      const n = event.index + 1;
      const entry = cat["independent-validation-point"];
      return entry ? pointText(language, entry, n, event.name) : null;
    }
    case "independent-validation-point-ok": {
      const n = event.index + 1;
      const entry = cat["independent-validation-point-ok"];
      return entry
        ? {
            text: entry.text.replace("{n}", String(n)),
            roman: entry.roman?.replace("{n}", String(n)),
          }
        : null;
    }
    case "independent-validation-point-failed": {
      const entry = cat["independent-validation-point-failed"];
      return entry ? { ...entry } : null;
    }
    case "independent-validation-success": {
      const entry = cat["independent-validation-success"];
      return entry ? { ...entry } : null;
    }
    case "independent-validation-failed": {
      const entry = cat["independent-validation-failed"];
      return entry ? { ...entry } : null;
    }
    case "calibration-restarted": {
      const entry = cat["calibration-restarted"];
      return entry ? { ...entry } : null;
    }
    case "paused": {
      const entry = cat.paused;
      return entry ? { ...entry } : null;
    }
    case "stopped": {
      const entry = cat.stopped;
      return entry ? { ...entry } : null;
    }
    case "camera-lost": {
      const entry = cat["camera-lost"];
      return entry ? { ...entry } : null;
    }
    default:
      return null;
  }
}

/** Stable dedupe key per event (face events keyed by condition). */
function eventKey(event: GuidanceEvent): string {
  if (event.kind === "face") return `face:${event.condition}`;
  if (event.kind === "dwell-done") return `dwell-done:${event.success}`;
  if (event.kind === "calibration-success")
    return `calibration-success:${event.imprecise}`;
  // Phase 17.1: index-bearing events must not collide across points.
  if (event.kind === "point-nudge") return `point-nudge:${event.index}`;
  if (event.kind === "validation-point")
    return `validation-point:${event.index}`;
  if (event.kind === "validation-point-ok")
    return `validation-point-ok:${event.index}`;
  if (event.kind === "validation-point-failed")
    return `validation-point-failed:${event.index}`;
  if (event.kind === "independent-validation-point")
    return `independent-validation-point:${event.index}`;
  if (event.kind === "independent-validation-point-ok")
    return `independent-validation-point-ok:${event.index}`;
  if (event.kind === "independent-validation-point-failed")
    return `independent-validation-point-failed:${event.index}`;
  return event.kind;
}

export function createGazeGuidanceEngine(
  options: GuidanceEngineOptions,
  language: GuidanceLanguage
): GuidanceEngine {
  const now = options.now ?? Date.now;
  let disposed = false;
  let lastKey: string | null = null;
  let lastAt = 0;
  let lastText: string | null = null;
  let lastPhrase: GuidancePhrase | null = null;

  const speakPhrase = (phrase: GuidancePhrase, onSpoken?: () => void): boolean => {
    lastText = phrase.text;
    lastPhrase = phrase;
    options.speak(phrase.text, phrase.roman, phrase.interrupt === true, onSpoken);
    return true;
  };

  return {
    notify(event: GuidanceEvent, onSpoken?: () => void): boolean {
      if (disposed) {
        onSpoken?.(); // unblock speech-paced callers even when dead
        return false;
      }
      let phrase: GuidancePhrase | null = null;
      let cat: (typeof CONCISE_CATALOG)[GuidanceLanguage] | undefined;
      if (options.concise) {
        cat = CONCISE_CATALOG[language] || CONCISE_CATALOG.english;
        if (event.kind === "face") {
          if (event.condition === "no-face" || event.condition === "tracking-lost") {
            phrase = cat.noFace;
          } else if (event.condition === "face-centered") {
            phrase = cat.holdStill;
          } else if (event.condition === "face-ready") {
            phrase = cat.startingCal;
          } else {
            phrase = cat.centerFace;
          }
        } else if (event.kind === "face-instructions") {
          phrase = cat.centerFace;
        } else if (event.kind === "face-ready-hold") {
          phrase = cat.startingCal;
        } else if (
          event.kind === "point" ||
          event.kind === "point-advance" ||
          event.kind === "point-nudge" ||
          event.kind === "validation-point" ||
          event.kind === "independent-validation-point"
        ) {
          phrase = cat.lookAtDot;
        } else if (
          event.kind === "calibration-success" ||
          event.kind === "validation-success" ||
          event.kind === "independent-validation-success"
        ) {
          phrase = cat.ready;
        } else {
          phrase = formatGuidance(event, language);
        }
      } else {
        phrase = formatGuidance(event, language);
      }
      if (!phrase) {
        onSpoken?.();
        return false;
      }
      const key = eventKey(event);
      const t = now();

      // In concise mode, "Look at the dot." is spoken once at the start of calibration, not repeated 9 times
      if (options.concise && phrase === cat?.lookAtDot && lastText === phrase.text) {
        onSpoken?.();
        return false;
      }

      if (event.kind === "face") {
        const same = lastKey === key || (options.concise && lastText === phrase.text);
        if (same && t - lastAt < FACE_SAME_REPEAT_MS) {
          onSpoken?.();
          return false;
        }
        if (!same && t - lastAt < FACE_MIN_GAP_MS) {
          onSpoken?.();
          return false;
        }
        lastKey = key;
        lastAt = t;
        return speakPhrase(phrase, onSpoken);
      }

      const dedupe =
        event.kind === "dwell-target" ? DWELL_TARGET_DEDUPE_MS : EVENT_DEDUPE_MS;
      if (lastKey === key && t - lastAt < dedupe) {
        onSpoken?.();
        return false;
      }
      lastKey = key;
      lastAt = t;
      return speakPhrase(phrase, onSpoken);
    },

    repeatLast(): boolean {
      if (disposed || !lastPhrase) return false;
      // Repeat speaks the CURRENT instruction even inside the cooldown —
      // it is an explicit user action, not a transition.
      options.speak(lastPhrase.text, lastPhrase.roman, false);
      return true;
    },

    cancel(): void {
      lastKey = null;
      lastAt = 0;
      lastText = null;
      lastPhrase = null;
      options.cancelSpeech();
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      lastKey = null;
      lastAt = 0;
      lastText = null;
      lastPhrase = null;
      options.cancelSpeech();
    },

    lastSpoken: () => lastText,
  };
}
