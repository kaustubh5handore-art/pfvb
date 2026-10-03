/**
 * useControlOrchestrator.ts — the control layer's single mount point.
 *
 * Wires modality adapters (Phase 1: keyboard + pointer/touch observation)
 * to the dispatch gateway, gated by the centralized settings store
 * (controlEnabled, default FALSE — the feature ships disabled).
 *
 * Dora integration seam: DoraChat registers its existing runAction via
 * setControlActionExecutor (lib/control/dispatch.ts); the orchestrator only
 * calls it — it never duplicates Dora's intent/language/feedback duties.
 */

import { useEffect, useMemo } from "react";

import { useSettings } from "@/lib/settings";
import { getActiveTask } from "@/lib/dora/activeTask";
import { dispatchControlEvent, type ControlDispatchResult } from "./dispatch";
import { attachKeyboardAdapter } from "./adapters/keyboard";
import { attachPointerAdapter } from "./adapters/pointer";
import type { ControlMode } from "./types";

export interface ControlOrchestratorState {
  enabled: boolean;
  mode: ControlMode;
}

export function useControlOrchestrator(): ControlOrchestratorState {
  const [settings] = useSettings();
  const enabled = settings.controlEnabled === true;
  const mode: ControlMode = "standard"; // Phase 1 ships STANDARD only

  const onEvent = useMemo(
    () => (event: Parameters<typeof dispatchControlEvent>[0], execute: boolean) => {
      dispatchControlEvent(event, { execute });
    },
    []
  );

  useEffect(() => {
    if (!enabled) return;
    const detachKeyboard = attachKeyboardAdapter({
      enabled,
      onEvent,
      getFocusedTargetId: () => {
        const el = document.activeElement as HTMLElement | null;
        return el?.closest<HTMLElement>("[data-pfvb-control]")?.dataset.pfvbControl ?? null;
      },
    });
    const detachPointer = attachPointerAdapter({ enabled, onEvent });
    void getActiveTask; // active-task handlers are dispatched via Escape/Arrows
    return () => {
      detachKeyboard();
      detachPointer();
    };
  }, [enabled, onEvent]);

  return { enabled, mode };
}
