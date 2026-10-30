import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Phase 17.4 (T2/T7) — the vendored Peekr model input contract.
 *
 * Static assertions over the ACTUAL vendored sources (lib/control/peekr/*,
 * verbatim from HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a,
 * MIT) pinning the model input contract, crop geometry, mirroring,
 * normalization and tensor layout — so a silent edit to the vendored
 * preprocessing (which would change the model's intended inputs and
 * invalidate every calibration) fails loudly here first. The real model
 * was also executed against these contracts in Node (Phase 17.4/T2
 * evidence: inputs input1/input2 [1,3,128,128] + kps [1,8]; zero patches
 * → (0.554, 0.074); kps/patch changes move the output). These are
 * CODE-PATH contracts, NOT webcam-accuracy claims.
 */

const ROOT = join(process.cwd(), "lib", "control", "peekr");
const eye = readFileSync(join(ROOT, "eyetracking.js"), "utf8");
const cal = readFileSync(join(ROOT, "calibration.js"), "utf8");
const worker = readFileSync(join(ROOT, "worker.js"), "utf8");
const core = readFileSync(join(ROOT, "core.js"), "utf8");

describe("Phase 17.4 — vendored Peekr model input contract (T2/T7)", () => {
  it("face mesh: selfie mode + iris refinement, single face", () => {
    expect(eye).toMatch(/selfieMode:\s*true/);
    expect(eye).toMatch(/refineLandmarks:\s*true/);
    expect(eye).toMatch(/maxNumFaces:\s*1/);
  });

  it("eye crop geometry: the four MediaPipe landmark corners per eye (upstream indices)", () => {
    expect(eye).toContain("collectCoordinates(landmarks, [130, 27, 243, 23], leftEyeCoor)");
    expect(eye).toContain("collectCoordinates(landmarks, [463, 257, 359, 253], rightEyeCoor)");
  });

  it("mirroring: crops are un-mirrored against raw video pixels while kps stay in selfie space", () => {
    // the crop source x = w − ulx − width un-mirrors selfie landmarks
    // against unmirrored video pixels — exactly twice (left + right eye)
    const occurrences = eye.match(/w - ulx - width/g) ?? [];
    expect(occurrences.length).toBe(2);
    // kps are normalized BEFORE any un-mirroring — the training convention
    // (raw selfie-space fractions of face center + box size)
    expect(eye).toMatch(/ulx \/ w/);
    expect(eye).toMatch(/uly \/ h/);
  });

  it("tensor layout: 128×128 patches, /255 normalize, BGR channel order, NCHW", () => {
    // both eye crops render at the model's 128×128 input size
    const sizes = eye.match(/getImageData\(0, 0, 128, 128\)/g) ?? [];
    expect(sizes.length).toBe(2);
    // RGBA floats /255, then channel picks: ch0 ← RGBA idx 2 (B),
    // ch1 ← idx 1 (G), ch2 ← idx 0 (R) — BGR, matching training
    expect(eye).toContain("ops.divseq(dataFromImage, 255.0)");
    expect(eye).toMatch(
      /dataProcessed\.pick\(0, 0, null, null\),\s*\n\s*dataFromImage\.pick\(null, null, 2\)/
    );
    expect(eye).toMatch(
      /dataProcessed\.pick\(0, 1, null, null\),\s*\n\s*dataFromImage\.pick\(null, null, 1\)/
    );
    expect(eye).toMatch(
      /dataProcessed\.pick\(0, 2, null, null\),\s*\n\s*dataFromImage\.pick\(null, null, 0\)/
    );
  });

  it("worker feeds use the model's declared names and shapes (input1, input2, kps)", () => {
    expect(worker).toContain('new ort.Tensor("float32", input1.data, [1, 3, 128, 128])');
    expect(worker).toContain('new ort.Tensor("float32", input2.data, [1, 3, 128, 128])');
    expect(worker).toContain('new ort.Tensor("float32", kps.data, [1, 8])');
    expect(worker).toContain("input1: inputTensor1");
    expect(worker).toContain("input2: inputTensor2");
    // the feed name is the model's declared `kps`, never the payload key
    expect(worker).toContain("kps: kpsTensor");
  });

  it("calibration equations: the vendored −270/350 constants and screen-basis mapping", () => {
    expect(cal).toContain("export const MODEL_DIST_X = -270");
    expect(cal).toContain("export const MODEL_DIST_Y = 350");
    expect(cal).toContain(
      "const xpred = (coef_x * (rawX - 0.5) + x_intercept) * screen.width"
    );
    expect(cal).toContain("const ypred = (coef_y * rawY + y_intercept) * screen.height");
  });

  it("the model loads from the commit-pinned upstream artifact", () => {
    expect(worker).toContain(
      "https://cdn.jsdelivr.net/gh/HugoFara/peekr@d3ea61e4a34ce9463d83979c286ba9a8712b514a/public/peekr.onnx"
    );
  });

  it("core: front camera + the vendored pipeline surface (onGaze semantics unchanged)", () => {
    expect(core).toMatch(/facingMode:\s*"user"/);
    expect(core).toContain("export function initEyeTracking");
    expect(core).toContain("export function runEyeTracking");
    expect(core).toContain("export function stopEyeTracking");
  });

  it("PFVB deviations are callback/transport hardening only — one math copy each, MIT attribution kept", () => {
    // every vendored file carries the upstream citation + license
    for (const src of [eye, cal, worker, core]) {
      expect(src).toContain("HugoFara/peekr");
      expect(src).toContain("d3ea61e4a34ce9463d83979c286ba9a8712b514a");
      expect(src).toMatch(/MIT/);
    }
    // the eye-math functions exist exactly once each — no parallel edited
    // copy could hide a preprocessing change
    expect((eye.match(/function convertToYolo/g) ?? []).length).toBe(1);
    expect((eye.match(/function preprocess\(/g) ?? []).length).toBe(1);
    expect((eye.match(/function preprocess_kps/g) ?? []).length).toBe(1);
    expect((eye.match(/function collectCoordinates/g) ?? []).length).toBe(1);
    expect((cal.match(/export function moveCalibratedDot/g) ?? []).length).toBe(1);
    expect((cal.match(/export function calculateCoefficients/g) ?? []).length).toBe(1);
  });
});
