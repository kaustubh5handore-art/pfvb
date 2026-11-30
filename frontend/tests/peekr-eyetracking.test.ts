import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Direct unit tests for the VENDORED eyetracking pump (Phase 12/T5).
 *
 * The module keeps worker/model/generation state at module scope and captures
 * `globalThis.FaceMesh` at import time, so every test loads a FRESH copy
 * (vi.resetModules + dynamic import) against its own fakes:
 *   - Worker  → records instances, lets the test emit worker messages
 *   - FaceMesh → send() resolves on demand (in-flight pump chains)
 *   - rAF     → a deterministic queue the test flushes
 *
 * Covered deviations from upstream (see the file header in eyetracking.js):
 *   D2 worker rebind/replayed readiness (the 30s restart-timeout defect)
 *   D3 generation guard (a stop during an awaited send can't double the pump)
 *   D4 play-listener replacement (never stacked)
 *   D5 worker-bridge serialization + submission-generation delivery fence
 *   D6 bounded recovery from rejected faceMesh.send() calls
 */

type EyetrackingModule = typeof import("@/lib/control/peekr/eyetracking");

class FakeWorker {
  static instances: FakeWorker[] = [];
  onmessage: ((e: { data: any }) => void) | null = null;
  posted: any[] = [];
  constructor(
    public url: unknown,
    public opts?: unknown
  ) {
    FakeWorker.instances.push(this);
  }
  postMessage(msg: unknown) {
    this.posted.push(msg);
  }
  terminate() {}
  /** Deliver a worker → main-thread message (modelLoaded, gaze, …). */
  emit(data: unknown) {
    this.onmessage?.({ data });
  }
}

const faceMeshState = {
  sendCalls: 0,
  resolvers: [] as Array<() => void>,
  /** Per-call send plan: "fail" rejects that call; default/empty = success. */
  sendPlan: [] as Array<"ok" | "fail">,
  resultsCallback: null as ((results: unknown) => void) | null,
};
class FakeFaceMesh {
  constructor(_config?: unknown) {}
  setOptions(_options?: unknown) {}
  onResults(callback?: unknown) {
    // PFVB (Phase 13): the pump pipeline is driven for REAL in E1/E5 — the
    // test invokes the captured callback the way MediaPipe would.
    faceMeshState.resultsCallback = (callback as (results: unknown) => void) ?? null;
  }
  send(_input?: unknown) {
    faceMeshState.sendCalls++;
    const plan = faceMeshState.sendPlan.shift() ?? "ok";
    if (plan === "fail") return Promise.reject(new Error("gpu died"));
    return new Promise<void>((resolve) => faceMeshState.resolvers.push(resolve));
  }
}
/** Resolve the oldest in-flight faceMesh.send() (FIFO = chain order) and let
 *  the awaiting chain resume before the test asserts on its effects. */
async function resolveSend() {
  const resolve = faceMeshState.resolvers.shift();
  if (!resolve) throw new Error("resolveSend(): no pending send()");
  resolve();
  await Promise.resolve(); // flush the microtask that resumes the pump chain
}
/** Settle a REJECTED faceMesh.send() and let the pump's catch block run. */
async function settleRejectedSend() {
  await Promise.resolve();
  await Promise.resolve();
}

/** Full-size FaceMesh landmark fixture — only the eye indices the pump reads
 *  (…463) need finite coordinates; uniform coords give zero-size eye boxes,
 *  which is fine for transport/fence tests. */
const LANDMARKS = Array.from({ length: 478 }, () => ({ x: 0.3, y: 0.4 }));

function fakeCanvas() {
  return {
    getContext: () => ({
      drawImage: vi.fn(),
      getImageData: () => ({ data: new Uint8ClampedArray(128 * 128 * 4) }),
    }),
  } as unknown as HTMLCanvasElement;
}

/** Drive the REAL onResultsFaceMesh pipeline → one worker submission. */
function submitFrame() {
  faceMeshState.resultsCallback?.({ multiFaceLandmarks: [LANDMARKS] });
}

const rafQueue = new Map<number, () => void>();
let rafNext = 1;

function fakeVideoEl() {
  return {
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    srcObject: null,
    play: async () => {},
    videoWidth: 640,
    videoHeight: 480,
  } as unknown as HTMLVideoElement & {
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
  };
}

async function loadModule(): Promise<EyetrackingModule> {
  vi.resetModules(); // fresh module state (worker/model/generation are module-level)
  return await import("@/lib/control/peekr/eyetracking");
}

beforeEach(() => {
  FakeWorker.instances = [];
  faceMeshState.sendCalls = 0;
  faceMeshState.resolvers = [];
  faceMeshState.sendPlan = [];
  faceMeshState.resultsCallback = null;
  rafQueue.clear();
  rafNext = 1;
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("FaceMesh", FakeFaceMesh);
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => {
    const handle = rafNext++;
    rafQueue.set(handle, cb);
    return handle;
  });
  vi.stubGlobal("cancelAnimationFrame", (handle: number) => {
    rafQueue.delete(handle);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("peekr eyetracking — worker rebind across restarts (Phase 12/T5, deviation 2)", () => {
  it("E1. a restart rebinds gaze callbacks to the cached worker and REPLAYS model readiness", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    const gaze1 = vi.fn();
    const ready1 = vi.fn();
    const gaze2 = vi.fn();
    const ready2 = vi.fn();

    mod.setupFaceMesh(video, ready1, gaze1, fakeCanvas(), fakeCanvas());
    expect(FakeWorker.instances).toHaveLength(1);
    FakeWorker.instances[0].emit({ type: "modelLoaded" });
    expect(ready1).toHaveBeenCalledTimes(1);

    // init #1 submits a REAL inference request (the frame pipeline runs:
    // landmarks → eye crops → postMessage).
    submitFrame();
    expect(FakeWorker.instances[0].posted).toHaveLength(1);

    // RESTART: second init — upstream returned the cached worker WITHOUT
    // rebinding, so modelLoaded (posted once) never reached init #2 and every
    // restart hit the 30s init timeout.
    mod.setupFaceMesh(video, ready2, gaze2, fakeCanvas(), fakeCanvas());
    expect(FakeWorker.instances).toHaveLength(1); // cached worker reused
    expect(ready2).toHaveBeenCalledTimes(1); // readiness replayed — no 30s wait

    // The response to init #1's submission arrives AFTER the restart: its
    // generation is dead, so it must reach NEITHER binding (deviation 5).
    FakeWorker.instances[0].emit({ x: 1 });
    expect(gaze1).not.toHaveBeenCalled();
    expect(gaze2).not.toHaveBeenCalled();

    // A genuinely new submission under the NEW binding is delivered to it only.
    submitFrame();
    expect(FakeWorker.instances[0].posted).toHaveLength(2);
    FakeWorker.instances[0].emit({ x: 2 });
    expect(gaze2).toHaveBeenCalledTimes(1);
    expect(gaze2).toHaveBeenCalledWith({ x: 2 });
    expect(gaze1).not.toHaveBeenCalled(); // old binding is gone
  });

  it("E2. a restart BEFORE modelLoaded queues readiness — one modelLoaded satisfies every waiter", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    const ready1 = vi.fn();
    const ready2 = vi.fn();

    mod.setupFaceMesh(video, ready1, vi.fn());
    mod.setupFaceMesh(video, ready2, vi.fn());
    expect(FakeWorker.instances).toHaveLength(1);
    expect(ready1).not.toHaveBeenCalled(); // model still loading…
    expect(ready2).not.toHaveBeenCalled();

    FakeWorker.instances[0].emit({ type: "modelLoaded" });
    expect(ready1).toHaveBeenCalledTimes(1); // …both inits become ready together
    expect(ready2).toHaveBeenCalledTimes(1);
  });
});

describe("peekr eyetracking — single-pump inference generation (Phase 12/T5, deviation 3)", () => {
  it("E3. stop→start during an awaited send leaves EXACTLY one live pump chain", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    mod.setupFaceMesh(video, vi.fn(), vi.fn());

    mod.startInference(); // chain 1 starts and awaits its first send()
    expect(faceMeshState.sendCalls).toBe(1);
    mod.stopInference(); // stop lands WHILE chain 1's send is in flight…
    mod.startInference(); // …then the run restarts before it resolves
    expect(faceMeshState.sendCalls).toBe(2);
    await resolveSend(); // chain 1's stale send resolves → must NOT re-arm
    expect(rafQueue.size).toBe(0); // chain 2 is still awaiting its own send
    await resolveSend(); // chain 2 resolves → arms exactly ONE callback
    expect(rafQueue.size).toBe(1);

    // the armed handle is canceled by stop, not left dangling
    mod.stopInference();
    expect(rafQueue.size).toBe(0);

    // stop→start again: a send pending at stop time can never resurrect the pump
    mod.startInference();
    expect(faceMeshState.sendCalls).toBe(3);
    mod.stopInference(); // stop while send #3 is in flight
    await resolveSend();
    expect(rafQueue.size).toBe(0);
    expect(faceMeshState.sendCalls).toBe(3); // no further pump activity

    // a fresh start still works after all that (generation keeps counting)
    mod.startInference();
    expect(faceMeshState.sendCalls).toBe(4);
    await resolveSend();
    expect(rafQueue.size).toBe(1); // the new chain runs — exactly one
    mod.stopInference();
    expect(rafQueue.size).toBe(0);
  });
});

describe("peekr eyetracking — play-listener hygiene (Phase 12/T5, deviation 4)", () => {
  it("E4. re-running setupFaceMesh REPLACES the play listener instead of stacking it", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();

    mod.setupFaceMesh(video, vi.fn(), vi.fn());
    mod.setupFaceMesh(video, vi.fn(), vi.fn());

    const playAdds = video.addEventListener.mock.calls.filter(([type]) => type === "play");
    const playRemoves = video.removeEventListener.mock.calls.filter(([type]) => type === "play");
    expect(playAdds).toHaveLength(2); // each setup registers its handler…
    expect(playRemoves).toHaveLength(1); // …after removing the previous one
    expect(playRemoves[0][1]).toBe(playAdds[0][1]); // the OLD handler, not the new
  });
});

describe("peekr eyetracking — worker-bridge ordering & generation fence (Phase 13/T5, deviation 5)", () => {
  it("E5. one in-flight request, newest queued payload wins, stale-generation responses never deliver", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    const gaze = vi.fn();
    mod.setupFaceMesh(video, vi.fn(), gaze, fakeCanvas(), fakeCanvas());
    const worker = FakeWorker.instances[0];
    worker.emit({ type: "modelLoaded" });

    // first submission goes straight out — one in-flight request
    submitFrame();
    expect(worker.posted).toHaveLength(1);

    // more frames while #1 is in flight: NOT posted (serialization); only
    // the newest is kept so a drained backlog skips intermediate frames
    submitFrame();
    submitFrame();
    expect(worker.posted).toHaveLength(1);

    // response #1 arrives → delivered, and the single queued payload flushes
    worker.emit({ x: 1 });
    expect(gaze).toHaveBeenCalledWith({ x: 1 });
    expect(worker.posted).toHaveLength(2);
    worker.emit({ x: 2 });
    expect(gaze).toHaveBeenLastCalledWith({ x: 2 });
    expect(gaze).toHaveBeenCalledTimes(2);

    // cross-run fence: a response AND a queued payload in flight when the
    // generation dies (stop/pause/restart all bump it) deliver NOTHING and
    // post nothing further — ordering is structural, not accidental.
    submitFrame(); // in-flight request #3
    submitFrame(); // queued (newest-wins) pending payload
    expect(worker.posted).toHaveLength(3);
    mod.stopInference(); // the pause()/stop() path: generation bumps
    worker.emit({ x: 3 }); // the in-flight response of the dead generation
    expect(gaze).toHaveBeenCalledTimes(2); // dropped — the old run can't feed us
    expect(worker.posted).toHaveLength(3); // the stale pending payload never flushed
  });

  it("E6. three consecutive re-inits share ONE worker and replay readiness every time", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    mod.setupFaceMesh(video, vi.fn(), vi.fn());
    expect(FakeWorker.instances).toHaveLength(1);
    FakeWorker.instances[0].emit({ type: "modelLoaded" });

    for (let i = 0; i < 3; i++) {
      const ready = vi.fn();
      mod.setupFaceMesh(video, ready, vi.fn());
      expect(FakeWorker.instances).toHaveLength(1); // the SAME worker every time
      expect(ready).toHaveBeenCalledTimes(1); // readiness replayed on every re-init
    }

    // listeners never stack: one add per setup, one remove per re-init
    const playAdds = video.addEventListener.mock.calls.filter(([type]) => type === "play");
    const playRemoves = video.removeEventListener.mock.calls.filter(([type]) => type === "play");
    expect(playAdds).toHaveLength(4); // initial + 3 re-inits
    expect(playRemoves).toHaveLength(3); // each re-init removed its predecessor
  });
});

describe("peekr eyetracking — rejected faceMesh.send stays bounded (Phase 13/T5, deviation 6)", () => {
  it("E8. consecutive send failures are caught: bounded retries, then the pump stops — no unhandled rejection, no spam", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    mod.setupFaceMesh(video, vi.fn(), vi.fn());
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    faceMeshState.sendPlan = ["fail", "fail", "fail", "fail", "fail"];
    mod.startInference(); // chain starts: send() #1 rejects
    for (let i = 0; i < 5; i++) {
      await settleRejectedSend(); // catch runs; below the limit the pump re-arms
      if (rafQueue.size > 0) {
        const [cb] = [...rafQueue.values()];
        rafQueue.clear();
        cb(); // fire the re-armed pump → the next send()
      }
    }

    expect(faceMeshState.sendCalls).toBe(5); // the whole budget, then stop
    expect(rafQueue.size).toBe(0); // pump halted — no hot loop
    expect(errSpy).toHaveBeenCalledTimes(1); // first failure only — no log spam
    // reaching the end of this test with no vitest unhandled-rejection error
    // IS the assertion that the rejection was consumed by the catch block.
  });

  it("E9. the failure budget resets after genuine recovery; same-init restarts keep the episode; a new init resets it", async () => {
    const mod = await loadModule();
    const video = fakeVideoEl();
    mod.setupFaceMesh(video, vi.fn(), vi.fn(), fakeCanvas(), fakeCanvas());
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fire = () => {
      const [cb] = [...rafQueue.values()];
      rafQueue.clear();
      cb();
    };

    // #1–#2 fail, #3 succeeds (the genuine recovery), #4–#8 fail, #9 fails
    // after a same-init stop→start, #10 fails after a fresh init.
    faceMeshState.sendPlan = [
      "fail", "fail", "ok", "fail", "fail", "fail", "fail", "fail", "fail", "fail",
    ];
    mod.startInference(); // send #1
    await settleRejectedSend(); // failures=1 → re-arm
    fire(); // send #2
    await settleRejectedSend(); // failures=2 → re-arm
    fire(); // send #3 — the success
    await resolveSend(); // success path: sendFailures RESET to 0 → re-arm
    fire(); // send #4
    await settleRejectedSend(); // failures=1 (not 3 — the reset is real)
    fire(); // #5 → failures=2
    await settleRejectedSend();
    fire(); // #6 → failures=3
    await settleRejectedSend();
    fire(); // #7 → failures=4
    await settleRejectedSend();
    // without the post-recovery reset the limit would have been hit at #5
    expect(faceMeshState.sendCalls).toBe(7);
    expect(rafQueue.size).toBe(1); // still pumping — the budget was renewed

    fire(); // #8 → failures=5 → bounded stop
    await settleRejectedSend();
    expect(faceMeshState.sendCalls).toBe(8);
    expect(rafQueue.size).toBe(0); // stopped — no hot loop
    expect(errSpy).toHaveBeenCalledTimes(2); // one log per streak start

    // same-init stop→start CONTINUES the failure episode (bounded, honest):
    // one more failure exceeds the carried budget and the new chain stops.
    mod.stopInference();
    mod.startInference(); // send #9
    await settleRejectedSend();
    expect(faceMeshState.sendCalls).toBe(9);
    expect(rafQueue.size).toBe(0);

    // a NEW init (setupFaceMesh) resets the budget: one failure is again
    // merely the first of five — the pump keeps running.
    mod.setupFaceMesh(video, vi.fn(), vi.fn(), fakeCanvas(), fakeCanvas());
    mod.startInference(); // send #10
    await settleRejectedSend();
    expect(faceMeshState.sendCalls).toBe(10);
    expect(rafQueue.size).toBe(1); // fresh budget — alive after one failure
    mod.stopInference();
    expect(rafQueue.size).toBe(0);
  });
});
