export interface Lm { x: number; y: number; z: number; visibility: number }

/** One pose result. `lm` is normalised image coordinates; `world` is metres around the hips when the model gives it. */
export interface PoseFrame {
  t: number;
  width: number;
  height: number;
  lm: Lm[] | null;
  world?: Lm[] | null;
}

export type Status = 'ok' | 'walk' | 'back' | 'closer' | 'nobody' | 'frame' | 'idle';

export interface Reading {
  status: Status;
  prompt: string;
  /** Smoothed step length in metres, null until a step is seen. */
  step: number | null;
  /** Walking speed in m/s, null while the body is not fully visible. */
  speed: number | null;
  steps: number;
  distance: number;
  newSteps: number;
}

export const NOSE = 0, EAR_L = 7, EAR_R = 8, HIP_L = 23, HIP_R = 24, KNEE_L = 25, KNEE_R = 26, ANKLE_L = 27, ANKLE_R = 28;
