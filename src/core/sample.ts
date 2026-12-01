import { compare, formatDistance, formatDuration, KM, minutesPerKm, stepsForKm } from './kilometre.ts';

export const SAMPLE_SECONDS = 90;
export const SAMPLE_ROOM_M = 12;

const NAMES = ['Pip', 'Juno', 'Biscuit', 'Mango', 'Zig', 'Olive', 'Nova', 'Pebble'];
const COLORS = ['#ff6b6b', '#ffb703', '#2ee6a6', '#3aa8ff', '#c77dff', '#ff8fab', '#7bd88f', '#f4a261'];
const DT = 0.25;

export function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SamplePerson {
  id: string;
  name: string;
  color: string;
  height: number;
  step: number;
  cadence: number;
  start: number;
  /** Cumulative metres every 0.25 s. */
  track: number[];
  pace: number[];
}

export interface SampleClass { seed: number; people: SamplePerson[] }

export interface SampleRow {
  id: string;
  name: string;
  color: string;
  status: 'walk' | 'ok';
  step: number;
  speed: number;
  steps: number;
  dist: number;
}

export function buildSampleClass(seed = 7): SampleClass {
  const r = rng(seed);
  const people = NAMES.map((name, i): SamplePerson => {
    const height = 1.24 + r() * 0.3;
    const step = height * (0.445 + r() * 0.07);
    const cadence = 2.15 + r() * 0.55;
    const start = r() * 5;
    const wobble = { amp: 0.04 + r() * 0.05, period: 5 + r() * 6, phase: r() * 6.28 };
    const pause = i % 3 === 1 ? { from: 25 + r() * 30, len: 3 + r() * 3 } : null;
    const base = step * cadence;
    const track = [0], pace = [0];
    const n = Math.round(SAMPLE_SECONDS / DT);
    for (let k = 1; k <= n; k++) {
      const t = k * DT;
      const ramp = Math.min(1, Math.max(0, (t - start) / 2.5));
      const paused = pause && t >= pause.from && t < pause.from + pause.len;
      const v = paused ? 0 : base * ramp * (1 + wobble.amp * Math.sin((t / wobble.period) * 6.28 + wobble.phase));
      pace.push(v);
      track.push(track[k - 1] + v * DT);
    }
    return { id: `sample-${i + 1}`, name, color: COLORS[i], height, step, cadence, start, track, pace };
  });
  return { seed, people };
}

const at = (xs: number[], t: number) => {
  const f = Math.min(Math.max(t, 0), SAMPLE_SECONDS) / DT, i = Math.min(Math.floor(f), xs.length - 2), w = f - i;
  return xs[i] * (1 - w) + xs[i + 1] * w;
};

export function sampleAt(cls: SampleClass, t: number): SampleRow[] {
  return cls.people.map((p) => {
    const dist = at(p.track, t), steps = Math.floor(dist / p.step), speed = at(p.pace, t);
    return { id: p.id, name: p.name, color: p.color, status: steps >= 5 ? 'ok' : 'walk', step: steps >= 2 ? p.step : 0, speed, steps, dist };
  });
}

export const sampleTotal = (cls: SampleClass, t: number) => sampleAt(cls, t).reduce((s, r) => s + r.dist, 0);

/** Seconds into the walk when the whole class passed 1 km, or null. */
export function reachedKm(cls: SampleClass): number | null {
  for (let t = 0; t <= SAMPLE_SECONDS; t += DT) if (sampleTotal(cls, t) >= KM) return Math.round(t * 10) / 10;
  return null;
}

export const SAMPLE_SCRIPT: { at: number; prompt: number; reveal: boolean }[] = [
  { at: 0, prompt: 0, reveal: false },
  { at: 14, prompt: 1, reveal: false },
  { at: 28, prompt: 1, reveal: true },
  { at: 36, prompt: 2, reveal: false },
  { at: 62, prompt: 3, reveal: false },
];

export function scriptAt(t: number) {
  let i = 0;
  SAMPLE_SCRIPT.forEach((s, k) => { if (t >= s.at) i = k; });
  return { index: i, ...SAMPLE_SCRIPT[i] };
}

export interface SampleAnswer { name: string; text: string }

export function sampleAnswers(prompt: number, cls: SampleClass): SampleAnswer[] {
  if (prompt === 1) return [
    { name: NAMES[0], text: '4000. Every metre is 4 steps, so 1000 metres is 4000 steps.' },
    { name: NAMES[3], text: '1000 divided by 0.25, which is 4000 steps.' },
    { name: NAMES[6], text: 'I guessed 400 first. But 400 steps is only 100 m, so it is 4000.' },
  ];
  if (prompt === 3) {
    return [0, 2, 5].map((i) => {
      const p = cls.people[i], avg = p.track[p.track.length - 1] / (SAMPLE_SECONDS - p.start);
      return { name: p.name, text: `About ${formatDuration(minutesPerKm(avg))}, if I keep this pace.` };
    });
  }
  return [];
}

export interface ReportInput { name: string; color: string; steps: number; dist: number; step: number; speed: number }

export interface Report {
  headline: string;
  sub: string;
  totalM: number;
  rows: { name: string; color: string; steps: number; dist: number; step: number; stepsPerKm: number | null; minutes: number | null }[];
  facts: string[];
}

export const formatClock = (s: number) => {
  const t = Math.round(s), m = Math.floor(t / 60), sec = t % 60;
  return m ? `${m} min ${sec} s` : `${sec} s`;
};

export function buildReport(input: readonly ReportInput[], opts: { seconds?: number | null; reachedAt?: number | null; roomM?: number } = {}): Report {
  const total = input.reduce((s, p) => s + Math.max(0, p.dist), 0);
  const rows = input.map((p) => {
    const step = p.steps > 0 ? p.dist / p.steps : p.step;
    return { name: p.name, color: p.color, steps: p.steps, dist: p.dist, step, stepsPerKm: step > 0 ? stepsForKm(step) : null, minutes: minutesPerKm(p.speed) };
  });
  const done = total >= KM;
  const headline = done
    ? opts.reachedAt ? `Together, the class walked a whole kilometre in ${formatClock(opts.reachedAt)}.` : 'The class walked a whole kilometre.'
    : `The class walked ${formatDistance(total)}, ${Math.round((total / KM) * 100)}% of a kilometre.`;
  const sub = `${input.length} students, ${formatDistance(total)} in total${opts.seconds ? `, over ${formatClock(opts.seconds)}` : ''}.`;
  const facts: string[] = [];
  const c = compare(total);
  if (c) facts.push(`Together that is ${c.text}.`);
  if (opts.roomM) facts.push(`1 km is about ${Math.round(KM / opts.roomM)} lengths of this ${opts.roomM} m room.`);
  const timed = rows.filter((r) => r.minutes !== null && r.stepsPerKm !== null);
  if (timed.length) {
    const quick = timed.reduce((a, b) => (b.minutes! < a.minutes! ? b : a)), slow = timed.reduce((a, b) => (b.minutes! > a.minutes! ? b : a));
    facts.push(`At their own pace, ${quick.name} would take ${formatDuration(quick.minutes)} to walk 1 km and ${slow.name} ${formatDuration(slow.minutes)}.`);
    const few = timed.reduce((a, b) => (b.stepsPerKm! < a.stepsPerKm! ? b : a)), many = timed.reduce((a, b) => (b.stepsPerKm! > a.stepsPerKm! ? b : a));
    facts.push(`${few.name} needs ${few.stepsPerKm} steps for 1 km, ${many.name} needs ${many.stepsPerKm}. Longer steps mean fewer steps.`);
  }
  return { headline, sub, totalM: total, rows, facts };
}

export function sampleReport(cls: SampleClass): Report {
  const rows = sampleAt(cls, SAMPLE_SECONDS).map((r, i) => ({ ...r, speed: r.dist / (SAMPLE_SECONDS - cls.people[i].start) }));
  return buildReport(rows, { seconds: SAMPLE_SECONDS, reachedAt: reachedKm(cls), roomM: SAMPLE_ROOM_M });
}
