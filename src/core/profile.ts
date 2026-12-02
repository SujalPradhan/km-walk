import { KM, stepsForKm } from './kilometre.ts';
import { WEEK_GOAL_KM, type StudentHistory } from './history.ts';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatDay(daysAgo: number, today: Date): string {
  const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** One decimal, no trailing zero: 2, 1.5. */
export const tidy = (x: number) => String(Math.round(x * 10) / 10);

export interface Milestone { id: string; label: string; earned: boolean; date: string | null }
export interface Record3 { value: number; date: string }
export interface Profile {
  id: string;
  name: string;
  color: string;
  kind: 'class' | 'team';
  joined: string;
  note: string;
  totals: { km: number; sessions: number; steps: number };
  records: { longest: Record3; bestPace: Record3; longestStep: Record3 };
  stepsPerKm: { first: number; last: number; text: string };
  chart: { date: string; dist: number; minutes: number }[];
  milestones: Milestone[];
  answers: { date: string; items: { prompt: number; text: string; correct: boolean | null }[] }[];
  weeks: { label: string; km: number; walks: number }[];
  streak: number;
}

export function weeklyStats(h: StudentHistory, today: Date) {
  const oldest = Math.max(...h.sessions.map((s) => Math.floor(s.daysAgo / 7)));
  const weeks = [];
  for (let w = oldest; w >= 0; w--) {
    const inWeek = h.sessions.filter((s) => Math.floor(s.daysAgo / 7) === w);
    weeks.push({ label: formatDay(w * 7 + 6, today), km: inWeek.reduce((a, s) => a + s.dist, 0) / KM, walks: inWeek.length });
  }
  let streak = 0;
  for (let i = weeks.length - 1; i >= 0 && weeks[i].km >= WEEK_GOAL_KM; i--) streak++;
  return { weeks, streak };
}

const best = <T>(xs: T[], better: (a: T, b: T) => boolean) => xs.reduce((a, b) => (better(b, a) ? b : a));

export function buildProfile(h: StudentHistory, today = new Date()): Profile {
  const s = h.sessions, first = s[0], last = s[s.length - 1], day = (x: { daysAgo: number }) => formatDay(x.daysAgo, today);
  const longest = best(s, (a, b) => a.dist > b.dist), fast = best(s, (a, b) => a.minutes < b.minutes), long = best(s, (a, b) => a.step > b.step);
  const { weeks, streak } = weeklyStats(h, today);
  const days = first.daysAgo - last.daysAgo, span = Math.max(1, Math.round(days / 7)), span$ = `${span} ${span === 1 ? 'week' : 'weeks'}`;
  const gain = first.minutes - last.minutes;

  let running = 0;
  const crossed = (m: number) => { running = 0; return s.find((x) => (running += x.dist) >= m) ?? null; };
  const slow = s.slice(1).find((x, i) => x.minutes < Math.min(...s.slice(0, i + 1).map((y) => y.minutes)) - 0.05);
  const mk = (id: string, label: string, hit: { daysAgo: number } | null): Milestone => ({ id, label, earned: !!hit, date: hit ? day(hit) : null });
  let milestones: Milestone[], note: string;
  if (h.kind === 'class') {
    milestones = [mk('first-100m', 'First 100 m', s.find((x) => x.dist >= 100) ?? null), mk('first-km', 'First full kilometre in total', crossed(KM)), mk('beat-pace', 'Beat own pace', slow ?? null)];
    note = gain >= 0.5 ? `${h.name}'s pace improved by ${tidy(gain)} min per km in ${span$}.`
      : gain <= -0.5 ? `${h.name}'s pace is ${tidy(-gain)} min per km slower than ${span$} ago.`
      : `${h.name}'s pace has stayed steady over ${span$}.`;
  } else {
    let run = 0, hit: { daysAgo: number } | null = null;
    for (let i = 0; i < weeks.length && !hit; i++) {
      run = weeks[i].km >= WEEK_GOAL_KM ? run + 1 : 0;
      if (run >= 4) hit = [...s].reverse().find((x) => Math.floor(x.daysAgo / 7) === weeks.length - 1 - i) ?? null;
    }
    milestones = [mk('first-5km', 'First 5 km in total', crossed(5 * KM)), mk('first-10km', 'First 10 km in total', crossed(10 * KM)), mk('streak-4', '4 weeks in a row', hit)];
    const wk = weeks[weeks.length - 1];
    note = `${h.name} has walked ${streak} ${streak === 1 ? 'week' : 'weeks'} in a row, ${wk.km.toFixed(1)} km this week.`;
  }

  const answers = h.kind === 'class' ? [...s].reverse().filter((x) => x.answers.length).map((x) => ({ date: day(x), items: x.answers })) : [];
  const spk = (x: { step: number }) => stepsForKm(x.step) ?? 0;
  const diff = spk(first) - spk(last);
  return {
    id: h.id, name: h.name, color: h.color, kind: h.kind,
    joined: day(first), note,
    totals: { km: s.reduce((a, x) => a + x.dist, 0) / KM, sessions: s.length, steps: s.reduce((a, x) => a + x.steps, 0) },
    records: { longest: { value: longest.dist, date: day(longest) }, bestPace: { value: fast.minutes, date: day(fast) }, longestStep: { value: long.step, date: day(long) } },
    stepsPerKm: {
      first: spk(first), last: spk(last),
      text: diff > 0 ? `${spk(last)} steps per km now, ${diff} fewer than on ${day(first)}.` : diff < 0 ? `${spk(last)} steps per km now, ${-diff} more than on ${day(first)}.` : `${spk(last)} steps per km, the same as on ${day(first)}.`,
    },
    chart: s.map((x) => ({ date: day(x), dist: x.dist, minutes: x.minutes })),
    milestones, answers, weeks, streak,
  };
}

export interface Overview {
  sessions: { date: string; km: number; minutes: number }[];
  best: { name: string; gain: number } | null;
  text: string;
}

export function buildOverview(hs: readonly StudentHistory[], today = new Date()): Overview {
  const n = hs[0].sessions.length;
  const sessions = Array.from({ length: n }, (_, i) => ({ date: formatDay(hs[0].sessions[i].daysAgo, today), km: hs.reduce((a, h) => a + h.sessions[i].dist, 0) / KM, minutes: hs.reduce((a, h) => a + h.sessions[i].minutes, 0) / hs.length }));
  const gains = hs.map((h) => ({ name: h.name, gain: h.sessions[0].minutes - h.sessions[n - 1].minutes }));
  const top = best(gains, (a, b) => a.gain > b.gain);
  const first = sessions[0], lastS = sessions[n - 1];
  const text = `Class total per walk went from ${first.km.toFixed(2)} km to ${lastS.km.toFixed(2)} km. ${top.gain >= 0.5 ? `${top.name} improved most, ${tidy(top.gain)} min faster per km.` : 'Paces stayed about the same.'}`;
  return { sessions, best: top.gain >= 0.5 ? top : null, text };
}
