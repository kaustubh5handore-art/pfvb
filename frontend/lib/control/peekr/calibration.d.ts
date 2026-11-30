/**
 * Type declarations for the vendored (untyped JS) Peekr calibration math.
 * See calibration.js — vendored from HugoFara/peekr @ d3ea61e (MIT).
 */
export declare const MODEL_DIST_X: number;
export declare const MODEL_DIST_Y: number;
export declare function calculateCoefficients(distToScreen: number): {
  coef_x: number;
  coef_y: number;
};
export declare function moveCalibratedDot(
  rawX: number,
  rawY: number,
  distToScreen: number,
  x_intercept: number,
  y_intercept: number,
  affine?: {
    weightsX: [number, number, number];
    weightsY: [number, number, number];
  }
): number[];
