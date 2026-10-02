/**
 * First-launch state (V3 voice welcome) — one flag, shared by every
 * first-use surface. No second store.
 *
 * pathfinder_onboarding values:
 *   (absent)   → never seen any first-launch screen → show VoiceWelcome
 *   "voice-done" → language was established via the voice welcome;
 *                 accessibility-preset onboarding is still pending, so the
 *                 existing home presets section still shows and /welcome
 *                 stays reachable.
 *   "done"     → fully onboarded (existing sentinel, unchanged semantics).
 */

export const ONBOARDING_FLAG = "pathfinder_onboarding";
export const ONBOARDING_DONE = "done";
export const ONBOARDING_VOICE_DONE = "voice-done";

/** True only when the user has never seen a first-launch screen. */
export function isFirstLaunch(onboardingValue: string | null | undefined): boolean {
  return onboardingValue == null;
}
