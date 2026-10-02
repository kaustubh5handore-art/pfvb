"use client";

/**
 * Dora typed action registry — the ONLY way Dora executes anything.
 *
 * Design rules (Phase 1 approved):
 *  - Dora never runs arbitrary code or calls privileged APIs directly.
 *  - Actions either navigate the user into an existing PFVB workflow
 *    (which enforces its own auth/confirmations), change a whitelisted
 *    preference via the central settings store, or control Dora itself.
 *  - Every action carries a risk level; "consequential" actions are the
 *    ones whose destination flow already asks for confirmation.
 *
 * Nothing in this file talks to the network.
 */

export type DoraActionType =
  | "open_feature" // open a known PFVB route
  | "navigate_to" // hand off to the Navigate experience
  | "start_grievance" // open the grievance workflow (it confirms submission itself)
  | "open_sos" // open the SOS panel (its own armed-confirmation applies)
  | "open_assist" // open the categorized feature directory
  | "open_settings" // open the Accessibility Center
  | "read_page_aloud" // read the current page aloud (existing read-aloud path)
  | "repeat_last" // repeat Dora's last spoken line
  | "stop_speech" // stop Dora's speech
  | "show_help" // explain the current screen (context scripts)
  | "go_back" // browser back
  | "change_setting" // { key, value } — whitelisted accessibility keys only
  | "change_language" // { language } — one of the 4 supported languages
  | "start_over" // reset the Dora conversation to its intro (V2 Phase 8)
  | "cancel_pending" // stop any in-flight Dora work
  | "continue_last_feature"; // return to the last feature the user was on

export type DoraRisk = "low" | "consequential";

/** Whitelist of settings Dora may change — everything else is refused. */
export const DORA_SETTING_KEYS = [
  "highContrast",
  "textSize",
  "letterSpacing",
  "lineSpacing",
  "grayscale",
  "bigTargets",
  "reduceMotion",
  "sensoryMode",
  "focusMode",
  "simpleMode",
  "readAloud",
  "confirmMode",
  "dyslexiaFont",
  "cloudVoice",
  "alertFeedback",
] as const;

export type DoraSettingKey = (typeof DORA_SETTING_KEYS)[number];

/** The four languages PFVB actually supports (LanguagePicker is the truth). */
export const DORA_LANGUAGES = ["hindi", "marathi", "tamil", "english"] as const;

export interface DoraAction {
  type: DoraActionType;
  /** For open_feature / open_sos / navigate_to etc.: the destination route. */
  route?: string;
  /** For open_feature("/journey") only: a destination HINT extracted
   *  deterministically from the utterance (Step 14). The Journey page uses
   *  it to pre-fill its destination field — its own candidate/confirmation
   *  flow still runs, and it never invents a place when the hint is empty. */
  destinationHint?: string;
  /** For change_setting. */
  settingKey?: DoraSettingKey;
  settingValue?: boolean | string | number;
  /** For change_language. */
  language?: (typeof DORA_LANGUAGES)[number];
  risk: DoraRisk;
}

/** Runtime context the executor needs — injected by the Dora surface
 *  (chat panel / voice bar) so this module stays framework-light. */
export interface DoraActionContext {
  push: (route: string) => void;
  back: () => void;
  setSetting: (key: DoraSettingKey, value: boolean | string | number) => void;
  readPageAloud: () => void;
  repeatLast: () => void;
  stopSpeech: () => void;
  showHelp: () => void;
  /** V2 Phase 8 continuity controls. */
  startOver: () => void;
  cancelPending: () => void;
  continueLastFeature: () => void;
}

/** Validate an incoming action against the whitelist before executing. */
export function isSafeAction(action: DoraAction): boolean {
  if (action.type === "change_setting") {
    return (
      !!action.settingKey && DORA_SETTING_KEYS.includes(action.settingKey)
    );
  }
  if (action.type === "change_language") {
    return !!action.language && DORA_LANGUAGES.includes(action.language);
  }
  if (action.route !== undefined) {
    // Only internal routes — no external URLs, no protocol tricks.
    return action.route.startsWith("/");
  }
  return true;
}

/** Execute a validated action. Unknown/unsafe actions are refused loudly
 *  in development and ignored safely in production. */
export function runDoraAction(action: DoraAction, ctx: DoraActionContext): void {
  if (!isSafeAction(action)) {
    if (process.env.NODE_ENV !== "production") {
      console.warn("[dora] refused unsafe action", action.type);
    }
    return;
  }
  switch (action.type) {
    case "open_feature":
    case "navigate_to":
    case "start_grievance":
    case "open_sos":
    case "open_assist":
    case "open_settings":
      if (action.route) {
        // A destination hint is passed to the feature as a query parameter —
        // the feature's own flow owns validation/confirmation of it.
        ctx.push(
          action.destinationHint
            ? `${action.route}?dest=${encodeURIComponent(action.destinationHint)}`
            : action.route
        );
      }
      break;
    case "read_page_aloud":
      ctx.readPageAloud();
      break;
    case "repeat_last":
      ctx.repeatLast();
      break;
    case "stop_speech":
      ctx.stopSpeech();
      break;
    case "show_help":
      ctx.showHelp();
      break;
    case "go_back":
      ctx.back();
      break;
    case "start_over":
      ctx.startOver();
      break;
    case "cancel_pending":
      ctx.cancelPending();
      break;
    case "continue_last_feature":
      ctx.continueLastFeature();
      break;
    case "change_setting":
      if (action.settingKey) {
        ctx.setSetting(action.settingKey, action.settingValue ?? true);
      }
      break;
    case "change_language":
      // Language change routes through the Accessibility Center where the
      // existing LanguagePicker state lives (Phase 3 wires the handoff).
      ctx.push("/settings");
      break;
  }
}

/** Convenience builders used by the intent matcher and the chat UI. */
export const doraActions = {
  openFeature: (route: string, destinationHint?: string): DoraAction => ({
    type: "open_feature",
    route,
    ...(destinationHint ? { destinationHint } : {}),
    risk: "low",
  }),
  navigateTo: (): DoraAction => ({ type: "navigate_to", route: "/navigate", risk: "low" }),
  startGrievance: (): DoraAction => ({
    type: "start_grievance",
    route: "/grievance",
    risk: "consequential", // submission itself is confirmed inside /grievance
  }),
  openSos: (): DoraAction => ({
    type: "open_sos",
    route: "/sos",
    risk: "consequential", // the SOS panel arms/confirm-guards itself
  }),
  openAssist: (): DoraAction => ({ type: "open_assist", route: "/assist", risk: "low" }),
  openSettings: (): DoraAction => ({ type: "open_settings", route: "/settings", risk: "low" }),
  readPageAloud: (): DoraAction => ({ type: "read_page_aloud", risk: "low" }),
  repeatLast: (): DoraAction => ({ type: "repeat_last", risk: "low" }),
  stopSpeech: (): DoraAction => ({ type: "stop_speech", risk: "low" }),
  showHelp: (): DoraAction => ({ type: "show_help", risk: "low" }),
  goBack: (): DoraAction => ({ type: "go_back", risk: "low" }),
  changeSetting: (
    settingKey: DoraSettingKey,
    settingValue: boolean | string | number
  ): DoraAction => ({ type: "change_setting", settingKey, settingValue, risk: "low" }),
  changeLanguage: (
    language: (typeof DORA_LANGUAGES)[number]
  ): DoraAction => ({ type: "change_language", language, risk: "low" }),
  startOver: (): DoraAction => ({ type: "start_over", risk: "low" }),
  cancelPending: (): DoraAction => ({ type: "cancel_pending", risk: "low" }),
  continueLastFeature: (): DoraAction => ({
    type: "continue_last_feature",
    risk: "low",
  }),
};
