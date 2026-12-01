import { stepFromHeight } from './height.ts';

export interface MotionSample { t: number; x: number; y: number; z: number }

const MIN_GAP = 0.28, MAX_GAP = 1.0, CHAIN = 4, REGULAR = 0.35, MIN_PEAK = 1.2, MAX_PEAK = 25, IDLE_S = 1.5;

/** Counts steps from accelerometer magnitude peaks that arrive in a steady rhythm; one-off bumps and shaking do not count. */
export class Pedometer {
  steps = 0;
  walking = false;
  cadence = 0;
  private gravity: number | null = null;
  private smooth = 0;
  private prev: [number, number] = [0, 0];
  private valley = 0;
  private lastPeak = -Infinity;
  private lastGap = 0;
  private chain = 0;
  private lastT: number | null = null;

  constructor(public height: number) {}

  get stepLength() { return stepFromHeight(this.height); }
  get speed() { return this.walking ? this.cadence * this.stepLength : 0; }
  get distance() { return this.steps * this.stepLength; }

  reset() { this.steps = 0; this.walking = false; this.cadence = 0; this.chain = 0; this.lastPeak = -Infinity; }

  push(s: MotionSample): number {
    const t = s.t / 1000, mag = Math.hypot(s.x, s.y, s.z);
    const dt = this.lastT === null ? 0.016 : Math.max(0.001, Math.min(0.2, t - this.lastT));
    this.lastT = t;
    this.gravity = this.gravity === null ? mag : this.gravity + (mag - this.gravity) * (1 - Math.exp(-dt / 1.0));
    const a = mag - this.gravity;
    this.smooth += (a - this.smooth) * (1 - Math.exp(-dt / 0.05));
    const [p2, p1] = this.prev;
    this.prev = [p1, this.smooth];
    this.valley = Math.min(this.valley + dt * 2, this.smooth);
    let counted = 0;
    if (p1 > p2 && p1 >= this.smooth && p1 - this.valley >= MIN_PEAK) {
      counted = this.peak(t, p1);
      this.valley = this.smooth;
    }
    if (this.walking && t - this.lastPeak > IDLE_S) { this.walking = false; this.chain = 0; this.cadence = 0; }
    return counted;
  }

  private peak(t: number, height: number): number {
    if (height > MAX_PEAK) { this.chain = 0; return 0; }
    const gap = t - this.lastPeak;
    this.lastPeak = t;
    if (gap < MIN_GAP) { this.chain = 0; this.lastGap = 0; return 0; }
    if (gap > MAX_GAP) { this.chain = 1; this.lastGap = 0; return 0; }
    const regular = !this.lastGap || Math.abs(gap - this.lastGap) <= REGULAR * this.lastGap + (this.walking ? 0.15 : 0);
    this.lastGap = gap;
    if (!regular) { this.chain = 1; return 0; }
    this.chain++;
    this.cadence = this.cadence ? this.cadence * 0.7 + (1 / gap) * 0.3 : 1 / gap;
    if (this.walking) { this.steps++; return 1; }
    if (this.chain >= CHAIN) { this.walking = true; this.steps += CHAIN; return CHAIN; }
    return 0;
  }
}
