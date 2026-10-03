/**
 * cameraOwnership.ts — explicit camera ownership registry (Phase 2).
 *
 * PFVB's cameras must never fight: PathFinder owns the REAR camera while
 * navigating; Gesture Control needs the FRONT camera. Both register here
 * before touching getUserMedia and release on stop/unmount. An owner can
 * re-acquire its own claim (React strict-mode double-mounts are safe);
 * a DIFFERENT owner is refused with a clear, honest reason.
 *
 * Within one tab only one route is mounted at a time, so conflicts are
 * rare — this registry makes the handoff EXPLICIT instead of silent, and
 * is the seam future background-capable features must go through.
 */

export type CameraFacing = "front" | "rear";

export interface CameraOwner {
  owner: string;
  facing: CameraFacing;
}

let current: CameraOwner | null = null;

/**
 * Try to claim the camera for `owner`. Returns false when a different
 * owner currently holds it (caller must surface an honest message and
 * must NOT start its own stream).
 */
export function acquireCameraOwnership(owner: string, facing: CameraFacing): boolean {
  if (current && current.owner !== owner) return false;
  current = { owner, facing };
  return true;
}

/** Release the claim (idempotent; a stale owner name is ignored). */
export function releaseCameraOwnership(owner: string): void {
  if (current?.owner === owner) current = null;
}

export function getCameraOwner(): CameraOwner | null {
  return current ? { ...current } : null;
}

/** Test-only reset. */
export function resetCameraOwnershipForTests(): void {
  current = null;
}
