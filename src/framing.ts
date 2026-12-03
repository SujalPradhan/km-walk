import type { PoseFrame } from './core/types.ts';

export const HOLD_MS = 600;
const MIN_VIS = 0.5, TOP = 0.02, BOTTOM = 0.98, SIDE = 0.02, MAX_RUN = 150, STALL_MS = 500;

export type FrameHint = 'nobody' | 'head' | 'feet' | 'middle' | 'hold';

export interface FrameCheck {
  head: boolean;
  hips: boolean;
  feet: boolean;
  /** Head, hips and feet are all visible and inside the frame. */
  ready: boolean;
  hint: FrameHint;
}

export const FRAME_MESSAGES: Record<FrameHint, string> = {
  nobody: 'Step into the view',
  head: 'Step back until your head shows',
  feet: 'Step back until your feet show',
  middle: 'Move into the middle',
  hold: 'Hold still',
};

/** Is the whole body (nose, both hips, both ankles) in view right now? */
export function checkFrame(f: PoseFrame): FrameCheck {
  const lm = f.lm;
  if (!lm || lm.length < 29) return { head: false, hips: false, feet: false, ready: false, hint: 'nobody' };
  const seen = (i: number) => lm[i].visibility > MIN_VIS;
  const inY = (i: number) => seen(i) && lm[i].y > TOP && lm[i].y < BOTTOM;
  const inX = (i: number) => lm[i].x > SIDE && lm[i].x < 1 - SIDE;
  const head = inY(0), hips = inY(23) && inY(24), feet = inY(27) && inY(28);
  if (![0, 11, 12, 23, 24, 27, 28].some(seen)) return { head, hips, feet, ready: false, hint: 'nobody' };
  const middle = [0, 23, 24, 27, 28].every(inX);
  const hint: FrameHint = !head ? 'head' : !hips || !feet ? 'feet' : !middle ? 'middle' : 'hold';
  return { head, hips, feet, ready: head && hips && feet && middle, hint };
}

export interface GateResult {
  check: FrameCheck;
  /** 0 to 1 of the hold time reached. */
  progress: number;
  framed: boolean;
  /** Every frame of the hold window, to run through the analyzer once framed. */
  replay: PoseFrame[];
}

/** Waits for a full body held still for HOLD_MS of frame time, remembering those frames so no steps are lost. */
export class FramingGate {
  framed = false;
  private run: PoseFrame[] = [];

  push(f: PoseFrame): GateResult {
    const check = checkFrame(f);
    if (this.run.length && f.t - this.run[this.run.length - 1].t > STALL_MS) this.run = [];
    if (!check.ready) {
      this.run = [];
      return { check, progress: 0, framed: false, replay: [] };
    }
    this.run.push(f);
    if (this.run.length > MAX_RUN) this.run.shift();
    const progress = Math.min(1, (f.t - this.run[0].t) / HOLD_MS);
    if (progress >= 1) {
      this.framed = true;
      const replay = this.run;
      this.run = [];
      return { check, progress, framed: true, replay };
    }
    return { check, progress, framed: false, replay: [] };
  }

  reset() {
    this.framed = false;
    this.run = [];
  }
}
