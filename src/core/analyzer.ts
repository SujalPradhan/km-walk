import { ANKLE_L, ANKLE_R, EAR_L, EAR_R, HIP_L, HIP_R, NOSE, type Lm, type PoseFrame, type Reading, type Status } from './types.ts';

const PROMPTS: Record<Status, string> = {
  ok: 'Looking good. Keep walking across.',
  walk: 'Walk sideways across the view, at least 5 steps.',
  back: 'Move further back. I need to see your whole body.',
  closer: 'Move a little closer so you fill more of the view.',
  nobody: 'Step into the view.',
  frame: 'Stay inside the view, head to feet.',
  idle: 'Waiting.',
};

// Anthropometric heights as a fraction of body height: nose/ear line and ankle joint above the floor.
const EYE_LINE = 0.92, ANKLE_LINE = 0.04;
const MIN_VIS = 0.5, MIN_SEP = 0.08, FALL = 0.75, WINDOW_S = 0.8, GAP_S = 1;
const MIN_BODY = 0.22, MAX_BODY = 0.92;

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b), n = s.length;
  return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : 0;
};
const seen = (p: Lm | undefined) => !!p && p.visibility >= MIN_VIS;
const inside = (p: Lm, top = 0.005) => p.x > 0.005 && p.x < 0.995 && p.y > top && p.y < 0.995;

interface Sample { t: number; x: number; y: number; sep: number }

/** Turns a stream of pose frames of someone walking sideways into step length, speed, steps and distance. */
export class WalkAnalyzer {
  private mpps: { t: number; v: number }[] = [];
  private hips: Sample[] = [];
  private seps: number[] = [];
  private armed = 0;
  private peak = 0;
  private peakSign = 0;
  private lastT = -Infinity;
  private lastStepT = -Infinity;
  private accepted: number[] = [];
  private speedEma: number | null = null;
  private steps = 0;
  private distance = 0;
  private lastStatus: Status = 'idle';

  constructor(public height: number) {}

  reset() {
    this.clearWindow();
    this.accepted = [];
    this.steps = 0;
    this.distance = 0;
    this.lastStatus = 'idle';
  }

  private clearWindow() {
    this.mpps = [];
    this.hips = [];
    this.seps = [];
    this.armed = 0;
    this.peak = 0;
    this.peakSign = 0;
    this.speedEma = null;
  }

  private reading(status: Status, newSteps = 0, speed: number | null = null): Reading {
    this.lastStatus = status;
    return { status, prompt: PROMPTS[status], step: this.accepted.length ? median(this.accepted.slice(-7)) : null, speed, steps: this.steps, distance: this.distance, newSteps };
  }

  private check(f: PoseFrame): Status | null {
    const lm = f.lm;
    if (!lm || lm.length < 29) return 'nobody';
    const nose = lm[NOSE], hl = lm[HIP_L], hr = lm[HIP_R], al = lm[ANKLE_L], ar = lm[ANKLE_R];
    const any = [nose, hl, hr, al, ar].some(seen);
    if (!any) return 'nobody';
    if (!seen(nose) || !seen(al) || !seen(ar) || !seen(hl) || !seen(hr)) return 'back';
    if (!inside(nose) || !inside(al) || !inside(ar)) return 'back';
    const body = (Math.max(al.y, ar.y) - nose.y);
    if (body < MIN_BODY) return 'closer';
    if (body > MAX_BODY) return 'back';
    return null;
  }

  push(f: PoseFrame): Reading {
    const bad = this.check(f);
    if (bad) {
      this.clearWindow();
      this.lastT = f.t;
      return this.reading(bad);
    }
    if (f.t - this.lastT > GAP_S * 1000) this.clearWindow();
    this.lastT = f.t;
    const lm = f.lm!, W = f.width, H = f.height;
    const px = (p: Lm) => ({ x: p.x * W, y: p.y * H });
    const nose = px(lm[NOSE]);
    const ears = [lm[EAR_L], lm[EAR_R]].filter(seen).map(px);
    const eyeY = ears.length ? (nose.y + ears.reduce((s, e) => s + e.y, 0) / ears.length) / 2 : nose.y;
    const al = px(lm[ANKLE_L]), ar = px(lm[ANKLE_R]);
    const floorY = Math.max(al.y, ar.y);
    if (floorY - eyeY < 5) return this.reading(this.lastStatus === 'ok' ? 'ok' : 'walk');

    // Head top sits above the eye line; metres per pixel comes from the eye line to ankle joint span.
    this.mpps.push({ t: f.t, v: ((EYE_LINE - ANKLE_LINE) * this.height) / (floorY - eyeY) });
    while (this.mpps.length && f.t - this.mpps[0].t > 1200) this.mpps.shift();
    const mpp = median(this.mpps.map((m) => m.v));

    const hip = { x: ((lm[HIP_L].x + lm[HIP_R].x) / 2) * W, y: ((lm[HIP_L].y + lm[HIP_R].y) / 2) * H };
    const dir = this.direction();
    const sepPx = (al.x - ar.x) * dir.x + (al.y - ar.y) * dir.y;
    let sepM = sepPx * mpp;
    const world = this.worldSep(f);
    if (world !== null && Math.abs(sepM) > 0.02) {
      const ratio = Math.abs(world) / Math.abs(sepM);
      if (ratio > 0.7 && ratio < 1.43) sepM = Math.sign(sepM) * (Math.abs(sepM) + Math.abs(world)) / 2;
    }

    this.hips.push({ t: f.t, x: hip.x, y: hip.y, sep: sepM });
    while (this.hips.length && f.t - this.hips[0].t > 2000) this.hips.shift();
    this.seps.push(sepM);
    if (this.seps.length > 3) this.seps.shift();
    const d = median(this.seps);

    const speed = this.speed(mpp);
    const newSteps = this.detect(f.t, d, mpp, dir);
    return this.reading(this.steps >= 5 || this.accepted.length >= 5 ? 'ok' : 'walk', newSteps, speed);
  }

  private worldSep(f: PoseFrame): number | null {
    const w = f.world;
    if (!w || w.length < 29 || !seen(w[ANKLE_L]) || !seen(w[ANKLE_R]) || !seen(w[NOSE])) return null;
    const noseToAnkle = Math.max(w[ANKLE_L].y, w[ANKLE_R].y) - w[NOSE].y;
    if (noseToAnkle < 0.3) return null;
    const scale = ((EYE_LINE - ANKLE_LINE) * this.height) / noseToAnkle;
    return (w[ANKLE_L].x - w[ANKLE_R].x) * scale;
  }

  private direction() {
    const n = this.hips.length;
    if (n < 6) return { x: 1, y: 0 };
    const a = this.hips[Math.max(0, n - 30)], b = this.hips[n - 1];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
    if (len < 12 || Math.abs(dx) < Math.abs(dy)) return { x: 1, y: 0 };
    return { x: dx / len, y: dy / len };
  }

  /** Least-squares slope of the hip midpoint over the last second, converted to m/s. */
  private speed(mpp: number): number | null {
    const recent = this.hips.filter((h) => this.lastT - h.t <= 1000);
    if (recent.length < 6 || recent[recent.length - 1].t - recent[0].t < 500) return this.speedEma;
    const t0 = recent[0].t, n = recent.length;
    const slope = (key: 'x' | 'y') => {
      const mt = recent.reduce((s, h) => s + (h.t - t0), 0) / n, mv = recent.reduce((s, h) => s + h[key], 0) / n;
      let num = 0, den = 0;
      for (const h of recent) { num += (h.t - t0 - mt) * (h[key] - mv); den += (h.t - t0 - mt) ** 2; }
      return den ? (num / den) * 1000 : 0;
    };
    let v = Math.hypot(slope('x'), slope('y')) * mpp;
    if (v < 0.12) v = 0;
    this.speedEma = this.speedEma === null ? v : this.speedEma * 0.6 + v * 0.4;
    return this.speedEma < 0.05 ? 0 : this.speedEma;
  }

  /** Each half stride the ankles open to a peak; that peak is one step and its width is the step length. */
  private detect(t: number, d: number, mpp: number, dir: { x: number; y: number }): number {
    const sign = Math.sign(d), mag = Math.abs(d);
    if (t - this.lastStepT > 1500) this.armed = 0;
    if (!this.peakSign) {
      if (mag >= MIN_SEP && (this.armed === 0 || sign === this.armed)) { this.peakSign = sign; this.peak = mag }
      return 0;
    }
    if (sign === this.peakSign && mag > this.peak) { this.peak = mag }
    if (sign === this.peakSign && mag >= this.peak * FALL) return 0;
    const length = this.peak, s = this.peakSign;
    this.peakSign = 0;
    this.peak = 0;
    this.armed = -s;
    this.lastStepT = t;
    if (!this.moving(t, length, mpp, dir)) return 0;
    return this.accept(length) ? 1 : 0;
  }

  /** The hips must have travelled; ankles swinging while standing or shuffling is not walking. */
  private moving(t: number, length: number, mpp: number, dir: { x: number; y: number }) {
    const past = this.hips.find((h) => t - h.t <= WINDOW_S * 1000), now = this.hips[this.hips.length - 1];
    if (!past || !now || now.t - past.t < 300) return false;
    const travelled = Math.abs((now.x - past.x) * dir.x + (now.y - past.y) * dir.y) * mpp;
    return travelled >= Math.max(0.08, 0.3 * length);
  }

  private accept(length: number) {
    if (length < 0.1 || length > 1.5) return false;
    const recent = this.accepted.slice(-7);
    let used = length;
    if (recent.length >= 3) {
      const m = median(recent);
      if (length > m * 1.6 || length < m * 0.5) used = m;
    }
    this.accepted.push(used);
    this.steps++;
    this.distance += used;
    return true;
  }
}
