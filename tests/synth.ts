import type { Lm, PoseFrame } from '../src/core/types.ts';

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
const gauss = (r: () => number) => (r() + r() + r() + r() - 2) * 1.73;

export interface Walk {
  height?: number;
  step: number;      // metres between the ankles at the widest point
  cadence: number;   // steps per second
  seconds: number;
  fps?: number;
  w?: number;
  h?: number;
  pxPerM?: number;
  noiseMetres?: number;
  start?: number;    // seconds of standing before moving
  moving?: boolean;  // false: ankles swing but the body stays put
  stand?: boolean;   // true: no ankle swing at all
  dir?: 1 | -1;
  world?: boolean;
  seed?: number;
  t0?: number;
  x0?: number;
}

const blank = (): Lm => ({ x: 0, y: 0, z: 0, visibility: 0 });

/** A person walking sideways: ankles open sinusoidally, hips drift at step x cadence, head bobs. */
export function walk(o: Walk): PoseFrame[] {
  const H = o.height ?? 1.3, fps = o.fps ?? 30, W = o.w ?? 1920, Ht = o.h ?? 720, ppm = o.pxPerM ?? 200;
  const noise = (o.noiseMetres ?? 0.005) * ppm, r = rng(o.seed ?? 7), dir = o.dir ?? 1;
  const speed = o.step * o.cadence, floor = Ht * 0.93, frames: PoseFrame[] = [];
  const n = Math.round(o.seconds * fps);
  let hipX = o.x0 ?? (dir > 0 ? 0.1 * W : 0.9 * W);
  for (let i = 0; i < n; i++) {
    const t = i / fps, active = t >= (o.start ?? 0), tw = t - (o.start ?? 0);
    const phase = Math.PI * o.cadence * tw;
    const open = o.stand ? 0 : active ? o.step * Math.sin(phase) : 0;
    if (active && o.moving !== false && !o.stand) hipX += dir * speed * ppm / fps;
    const bob = active && !o.stand ? 0.008 * H * Math.sin(2 * phase) : 0;
    const lift = (s: number) => (active && !o.stand ? 0.02 * H * Math.max(0, Math.sin(phase + s)) : 0);
    const P = (x: number, yM: number): Lm => ({ x: (x + gauss(r) * noise) / W, y: (floor - yM * ppm + gauss(r) * noise) / Ht, z: 0, visibility: 0.99 });
    const lm: Lm[] = Array.from({ length: 33 }, blank);
    const hipY = 0.53 * H + bob, m = ppm;
    lm[0] = P(hipX + dir * 0.04 * m, 0.915 * H + bob);
    lm[7] = P(hipX - dir * 0.02 * m, 0.925 * H + bob);
    lm[8] = P(hipX - dir * 0.02 * m, 0.925 * H + bob);
    lm[11] = P(hipX, 0.8 * H + bob); lm[12] = P(hipX, 0.8 * H + bob);
    lm[23] = P(hipX, hipY); lm[24] = P(hipX, hipY);
    lm[25] = P(hipX + dir * open * m / 2 * 0.6, 0.28 * H + lift(0)); lm[26] = P(hipX - dir * open * m / 2 * 0.6, 0.28 * H + lift(Math.PI));
    lm[27] = P(hipX + dir * open * m / 2, 0.04 * H + lift(0)); lm[28] = P(hipX - dir * open * m / 2, 0.04 * H + lift(Math.PI));
    let world: Lm[] | undefined;
    if (o.world) {
      world = Array.from({ length: 33 }, blank);
      const Wd = (x: number, yUp: number): Lm => ({ x, y: -yUp + 0.53 * H, z: 0, visibility: 0.99 });
      world[0] = Wd(dir * 0.04 * m, 0.915 * H); world[27] = Wd(dir * open * m / 2, 0.04 * H); world[28] = Wd(-dir * open * m / 2, 0.04 * H);
    }
    frames.push({ t: (o.t0 ?? 0) + t * 1000, width: W, height: Ht, lm, world });
  }
  return frames;
}

/** Same frames with the body cut off by the bottom of the view. */
export const cutOff = (frames: PoseFrame[]): PoseFrame[] => frames.map((f) => ({ ...f, lm: f.lm!.map((p, i) => (i >= 25 ? { ...p, visibility: 0.1, y: 1.2 } : p)) }));
