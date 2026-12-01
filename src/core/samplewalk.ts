import type { Lm, PoseFrame } from './types.ts';

export const FRAME_W = 640, FRAME_H = 480;
const FPS = 30, VIEW_FRACTION = 0.4, GAP_S = 1.2;

const blank = (): Lm => ({ x: 0, y: 0, z: 0, visibility: 0 });

/** A scripted person crossing the view, leaving it, and crossing back. Each crossing is whole strides. */
export class ScriptedWalker {
  private t = 0;
  private hipX = 0;
  private phase = 0;
  private dir: 1 | -1 = 1;
  private out = 0;
  private readonly ppm: number;
  readonly speed: number;
  get time() { return this.t * 1000; }

  constructor(public height: number, public step: number, public cadence = 2) {
    this.ppm = (VIEW_FRACTION * FRAME_H) / (0.88 * height);
    this.speed = step * cadence;
    this.hipX = 0.08 * FRAME_W;
  }

  /** Advance by dt seconds and return the pose, or null while the walker is out of view. */
  next(dt = 1 / FPS): PoseFrame | null {
    this.t += dt;
    if (this.out > 0) { this.out -= dt; return null; }
    this.phase += Math.PI * this.cadence * dt;
    this.hipX += this.dir * this.speed * this.ppm * dt;
    if (this.hipX > 0.92 * FRAME_W || this.hipX < 0.08 * FRAME_W) {
      this.dir = this.dir === 1 ? -1 : 1;
      this.hipX = this.dir === 1 ? 0.08 * FRAME_W : 0.92 * FRAME_W;
      this.out = GAP_S;
      this.phase = 0;
      return null;
    }
    return this.pose();
  }

  private pose(): PoseFrame {
    const H = this.height, m = this.ppm, d = this.dir, floor = FRAME_H * 0.95, open = this.step * Math.sin(this.phase);
    const bob = 0.008 * H * Math.sin(2 * this.phase), x = this.hipX;
    const lift = (s: number) => 0.02 * H * Math.max(0, Math.sin(this.phase + s));
    const P = (px: number, yM: number): Lm => ({ x: px / FRAME_W, y: (floor - yM * m) / FRAME_H, z: 0, visibility: 0.99 });
    const lm: Lm[] = Array.from({ length: 33 }, blank);
    lm[0] = P(x + d * 0.04 * m, 0.915 * H + bob);
    lm[7] = P(x - d * 0.02 * m, 0.925 * H + bob);
    lm[8] = lm[7];
    lm[11] = P(x, 0.8 * H + bob); lm[12] = lm[11];
    lm[23] = P(x, 0.53 * H + bob); lm[24] = lm[23];
    lm[25] = P(x + d * open * m * 0.3, 0.28 * H + lift(0));
    lm[26] = P(x - d * open * m * 0.3, 0.28 * H + lift(Math.PI));
    lm[27] = P(x + d * open * m / 2, 0.04 * H + lift(0));
    lm[28] = P(x - d * open * m / 2, 0.04 * H + lift(Math.PI));
    lm[13] = P(x - d * open * m * 0.25, 0.6 * H + bob); lm[15] = P(x - d * open * m * 0.35, 0.42 * H + bob);
    lm[14] = P(x + d * open * m * 0.25, 0.6 * H + bob); lm[16] = P(x + d * open * m * 0.35, 0.42 * H + bob);
    for (const i of [13, 14, 15, 16]) lm[i].visibility = 0.99;
    return { t: this.t * 1000, width: FRAME_W, height: FRAME_H, lm };
  }
}

export const SAMPLE_FPS = FPS;
