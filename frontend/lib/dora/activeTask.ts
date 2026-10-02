/**
 * activeTask.ts — PFVB's ACTIVE TASK registry (Phase B).
 *
 * Lets a running feature (today: Guided Journey) register a small set of
 * DETERMINISTIC, typed voice handlers so Dora can continue the task instead
 * of re-opening it. The handlers are CLOSURES created by the feature page
 * over its own state — Dora never executes arbitrary code, never duplicates
 * business logic, and never invents capabilities. This is the same trust
 * model as the typed action registry (lib/dora/actions.ts).
 *
 * Lifecycle contract:
 *   - The feature page calls setActiveTask() on mount and clearActiveTask()
 *     on unmount (alongside its own GPS/camera cleanup).
 *   - No active task, or no keyword match → callers fall through to the
 *     existing global intent pipeline, which stays 100% unchanged.
 *   - Safety override lives in the caller (useDora): an SOS intent always
 *     beats a task handler.
 */

export type ActiveTaskType = "journey";

export type TaskHandlerId =
  | "confirm"
  | "whereAmI"
  | "howFar"
  | "repeatStep"
  | "nextInstruction"
  | "stopNavigation"
  | "changeDestination"
  | "goBack"
  | "help";

export interface ActiveTaskHandler {
  id: TaskHandlerId;
  /** Deterministic triggers in all four languages + romanized forms. */
  keywords: string[];
  /** Short user-facing confirmation shown in the Dora transcript. */
  description: string;
  /** The feature's own closure — speaks/acts via the feature's state. */
  run: () => void;
}

export interface ActiveTask {
  type: ActiveTaskType;
  route: string;
  label: string;
  handlers: ActiveTaskHandler[];
}

let active: ActiveTask | null = null;

export function setActiveTask(task: ActiveTask): void {
  active = task;
}

export function clearActiveTask(): void {
  active = null;
}

export function getActiveTask(): ActiveTask | null {
  return active;
}

/**
 * Match an utterance against the active task's handler keywords.
 * Long keywords match by containment; very short ones (हाँ, ok, जी) match
 * as whole tokens only — so "हालाँकि" never triggers "हाँ".
 * Returns null when nothing matches (caller falls through).
 */
export function matchTaskHandler(
  task: ActiveTask,
  text: string
): ActiveTaskHandler | null {
  const lower = text.toLowerCase().trim();
  if (!lower) return null;
  const tokens = lower.split(/\s+/).filter(Boolean);

  for (const handler of task.handlers) {
    for (const keyword of handler.keywords) {
      const k = keyword.toLowerCase();
      if (k.length <= 3) {
        if (tokens.includes(k)) return handler;
      } else if (lower.includes(k)) {
        return handler;
      }
    }
  }
  return null;
}

/**
 * Journey handler keywords — one source of truth, used by the Journey page
 * (both the Dora-surface path and the in-journey hands-free loop) and by
 * tests. All four languages + romanized forms.
 */
export const JOURNEY_HANDLER_KEYWORDS: Record<TaskHandlerId, string[]> = {
  confirm: [
    "हाँ", "हां", "ठीक है", "ठीक", "सही", "बरोबर", "जी",
    "yes", "ok", "okay", "sure", "haan", "theek", "barobar",
    "சரி", "ஆம்",
  ],
  whereAmI: [
    "मी कुठे आहे", "मी कुठे", "मैं कहाँ हूँ", "मैं कहां हूं", "where am i",
    "mi kuthe", "mai kahan", "kuthe mi", "நான் எங்கே",
    "व्हेयर आई", "मैं कहां",
  ],
  howFar: [
    "किती लांब", "किती दूर", "कितना दूर", "कितनी दूर", "how far",
    "kitni door", "kitna dur", "kiti lamb", "எவ்வளவு தூரம்",
    "हाउ फार",
  ],
  repeatStep: [
    "दोहरा", "दोहराओ", "फिर से बोलो", "फिर से", "दोबारा", "पुन्हा सांगा",
    "पुन्हा", "repeat", "again", "punha", "dobara", "மீण्टुम्",
    "रिपीट",
  ],
  nextInstruction: [
    "अगला", "आगे का", "पुढचं", "पुढे काय", "next instruction", "next",
    "agla", "pudhe", "அடுத்த",
    "नेक्स्ट",
  ],
  stopNavigation: [
    "रोको", "थांब", "रोक दो", "बंद करो", "बंद करा", "थांबवा",
    "stop navigation", "stop guidance", "गाइडेंस बंद", "स्टॉप",
    "rok do", "band karo", "band kara", "thamba", "நிறுத்து",
  ],
  changeDestination: [
    "मंज़िल बदल", "मंजिल बदल", "जगह बदल", "destination बदल",
    "change destination", "दुसरी जागा", "manzil badal", "destination badal",
    "dusri jagah", "இலக்கை மாற்று",
  ],
  goBack: ["पीछे", "मागे", "go back", "back", "peeche", "mage"],
  help: ["मदत", "मदद", "help", "உதவி"],
};
