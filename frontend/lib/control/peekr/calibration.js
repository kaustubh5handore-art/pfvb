/*
 * Peekr calibration math — VENDORED into PFVB from:
 *   HugoFara/peekr @ d3ea61e4a34ce9463d83979c286ba9a8712b514a (src/index.js)
 *   MIT License © 2025 AryamanTaore
 *
 * Verbatim extraction of the exported calibration mapping math (the only
 * parts of Peekr's demo entry point that PFVB's thin wrapper reuses):
 *   MODEL_DIST_X / MODEL_DIST_Y  — model-space distance constants (cm)
 *   calculateCoefficients(dist)  — linear coefficients from screen distance
 *   moveCalibratedDot(...)       — raw model output → calibrated screen px
 */

// Model distance constants (in cm)
export const MODEL_DIST_X = -270;
export const MODEL_DIST_Y = 350;

/**
 * Calculate the coefficients for the linear model based on the distance to screen.
 *
 * @param {number} distToScreen - The distance to the screen in cm.
 * @returns {Object} An object containing the coefficients for the linear model.
 */
export function calculateCoefficients(distToScreen) {
  const coef_x = MODEL_DIST_X / distToScreen;
  const coef_y = MODEL_DIST_Y / distToScreen;
  return { coef_x, coef_y };
}

export function moveCalibratedDot(rawX, rawY, distToScreen, x_intercept, y_intercept, affine) {
  if (affine && Array.isArray(affine.weightsX) && Array.isArray(affine.weightsY)) {
    const cx = rawX - 0.5;
    const cy = rawY - 0.5;
    const [wx0, wx1, wx2] = affine.weightsX;
    const [wy0, wy1, wy2] = affine.weightsY;
    const xpred = (wx0 * cx + wx1 * cy + wx2) * screen.width;
    const ypred = (wy0 * cx + wy1 * cy + wy2) * screen.height;
    return [ xpred, ypred ];
  }

  // Calculate coefficients based on distance
  const { coef_x, coef_y } = calculateCoefficients(distToScreen);
  const xpred = (coef_x * (rawX - 0.5) + x_intercept) * screen.width;
  const ypred = (coef_y * rawY + y_intercept) * screen.height;

  return [ xpred, ypred ];
}
