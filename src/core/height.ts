export const HEIGHT_BY_AGE: Record<number, number> = { 6: 1.15, 7: 1.21, 8: 1.26, 9: 1.3, 10: 1.36, 11: 1.42, 12: 1.49, 13: 1.56, 14: 1.63, 15: 1.68 };
export const ADULT_HEIGHT = 1.7;
export const DEFAULT_HEIGHT = HEIGHT_BY_AGE[9];
export const MIN_HEIGHT = 0.8, MAX_HEIGHT = 2.2;

export const clampHeight = (m: number) => (Number.isFinite(m) ? Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, m)) : DEFAULT_HEIGHT);

/** Step length from height when only the motion sensors are available. */
export const STEP_PER_HEIGHT = 0.415;
export const stepFromHeight = (height: number) => STEP_PER_HEIGHT * height;
