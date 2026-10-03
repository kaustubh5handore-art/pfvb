"use client";

/**
 * ControlProvider — mounts the multimodal control foundation (Phase 1).
 *
 * Disabled by default (pathfinder_settings.controlEnabled === false); when
 * enabled, attaches the keyboard + pointer control adapters. Future phases
 * add gaze/gesture adapters behind the same gate.
 */

import { useControlOrchestrator } from "@/lib/control/useControlOrchestrator";

export default function ControlProvider() {
  useControlOrchestrator();
  return null;
}
