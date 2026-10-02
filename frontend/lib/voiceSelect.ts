/**
 * voiceSelect.ts — the ONE speech-synthesis voice selection module.
 *
 * Extracted verbatim from hooks/useVoiceOutput.ts (Phase A, P0-3) so every
 * speaking surface — the Navigate priority queue, and the universal
 * deliver() announcer — shares the same fallback chains, scoring, and
 * honest-degradation rules. There is deliberately no second selection
 * implementation.
 *
 * Fallback chains: Marathi/Tamil voices are missing on many platforms;
 * Hindi (same Devanagari script) is a decent intermediate for Marathi, and
 * the caller falls back to romanised text + Indian English when nothing
 * matches. English prefers Indian English first.
 */

export type VoiceLanguage = "hindi" | "marathi" | "tamil" | "english";

/** BCP-47 utterance.lang per PFVB language (en-IN/hi-IN/mr-IN/ta-IN). */
export const SPEECH_LANG_MAP: Record<VoiceLanguage, string> = {
  hindi: "hi-IN",
  marathi: "mr-IN",
  tamil: "ta-IN",
  english: "en-IN",
};

export interface VoiceLike {
  lang: string;
  name?: string;
  voiceURI?: string;
}

/** Voice search order per app language (existing behavior, unchanged). */
export const VOICE_FALLBACKS: Record<VoiceLanguage, string[]> = {
  hindi: ["hi-IN", "hi"],
  marathi: ["mr-IN", "mr", "hi-IN", "hi"],
  tamil: ["ta-IN", "ta"],
  english: ["en-IN", "en-IN", "en-GB", "en"],
};

export function fallbackPrefixes(lang: VoiceLanguage): string[] {
  return VOICE_FALLBACKS[lang] ?? ["en-IN", "en"];
}

export function scoreVoice(voice: VoiceLike, prefixes: string[]): number {
  const lang = voice.lang.replace("_", "-").toLowerCase();
  for (let i = 0; i < prefixes.length; i++) {
    const p = prefixes[i].toLowerCase();
    if (lang === p) return 100 - i;
    if (lang.startsWith(p + "-") || lang.startsWith(p + "_")) return 80 - i;
  }
  return -1;
}

export function preferLocal(voice: VoiceLike): number {
  // Prefer Google/Microsoft network voices — they pronounce Indic languages best.
  const name = (voice.name ?? "").toLowerCase();
  if (name.includes("google")) return 10;
  if (name.includes("microsoft")) return 6;
  return 0;
}

/** Best available voice for the language, or null (caller degrades honestly). */
export function selectVoice(
  voices: VoiceLike[],
  lang: VoiceLanguage
): VoiceLike | null {
  const prefixes = fallbackPrefixes(lang);
  let best: VoiceLike | null = null;
  let bestScore = -1;
  for (const voice of voices) {
    const s = scoreVoice(voice, prefixes);
    if (s > 0) {
      const total = s + preferLocal(voice) * 0.01;
      if (total > bestScore) {
        bestScore = total;
        best = voice;
      }
    }
  }
  return best;
}

/**
 * Does any installed voice natively speak the language (including the
 * same-script approximation entries in the chain)? Used to decide native
 * text vs romanised fallback — existing honest-degradation behavior.
 */
export function hasNativeVoiceFor(voices: VoiceLike[], lang: VoiceLanguage): boolean {
  return voices.some((v) => scoreVoice(v, fallbackPrefixes(lang)) > 0);
}

/** Best Indian-English voice (en-IN > en-GB > en) for romanised fallbacks. */
export function selectEnglishVoice(voices: VoiceLike[]): VoiceLike | null {
  return selectVoice(voices, "english");
}
