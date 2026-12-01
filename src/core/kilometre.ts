export const KM = 1000;

/** Minutes for 1 km at a speed in m/s, or null when the pace is too slow to mean anything. */
export function minutesPerKm(speed: number | null | undefined): number | null {
  if (speed == null || !Number.isFinite(speed) || speed < 0.1) return null;
  return KM / speed / 60;
}

export function formatDuration(minutes: number | null): string {
  if (minutes === null) return '--';
  const total = Math.round(minutes);
  if (total < 1) return 'under 1 min';
  if (total < 60) return `${total} min`;
  const h = Math.floor(total / 60), m = total % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export const stepsForKm = (stepLength: number) => (stepLength > 0 ? Math.ceil(KM / stepLength - 1e-9) : null);

export interface Walker { id: string; distance: number; speed: number | null; live: boolean }

/** Everyone's distance added up, including people who have since left. */
export const totalDistance = (walkers: readonly { distance: number }[]) => walkers.reduce((sum, w) => sum + (Number.isFinite(w.distance) ? Math.max(0, w.distance) : 0), 0);

export function progress(total: number, goal = KM) {
  const fraction = goal > 0 ? Math.min(1, Math.max(0, total / goal)) : 0;
  return { fraction, done: total >= goal, remaining: Math.max(0, goal - total) };
}

/** The walker moving fastest right now. Anyone slower than a stroll does not count. */
export function fastest(walkers: readonly Walker[], minSpeed = 0.3): string | null {
  let best: Walker | null = null;
  for (const w of walkers) if (w.live && w.speed !== null && w.speed >= minSpeed && (!best || w.speed > best.speed!)) best = w;
  return best?.id ?? null;
}

const UNITS = [
  { name: 'running track lap', plural: 'running track laps', metres: 400 },
  { name: 'football pitch', plural: 'football pitches', metres: 105 },
  { name: 'tennis court', plural: 'tennis courts', metres: 24 },
  { name: 'school bus', plural: 'school buses', metres: 12 },
  { name: 'car', plural: 'cars', metres: 4.5 },
] as const;

/** The biggest familiar thing that fits at least once, e.g. "about 3 school buses in a row". */
export function compare(metres: number): { count: number; text: string } | null {
  if (!(metres > 0)) return null;
  const unit = UNITS.find((u) => metres >= u.metres * 0.95);
  if (!unit) return null;
  const raw = metres / unit.metres, count = raw >= 10 ? Math.round(raw) : Math.round(raw * 10) / 10;
  const shown = Number.isInteger(count) ? String(count) : count.toFixed(1);
  return { count, text: `about ${shown} ${count === 1 ? unit.name : unit.plural} in a row` };
}

export const formatDistance = (metres: number) => (metres >= 1000 ? `${(metres / 1000).toFixed(2)} km` : `${Math.round(metres)} m`);
