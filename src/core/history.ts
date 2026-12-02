import { buildSampleClass, rng, sampleAnswers, sampleReport, type SampleClass } from './sample.ts';

export interface SessionAnswer { prompt: number; text: string; correct: boolean | null }

export interface Session {
  daysAgo: number;
  dist: number;
  steps: number;
  step: number;
  /** Minutes for 1 km at the pace walked in this session. */
  minutes: number;
  answers: SessionAnswer[];
}

export interface StudentHistory { id: string; name: string; color: string; kind: 'class' | 'team'; sessions: Session[] }

/** Class walks happen on the same days for everyone; the last one is today's sample walk. */
export const SESSION_DAYS = [21, 18, 14, 10, 7, 0];
export const FEATURED_ID = 'sample-8';
export const WEEK_GOAL_KM = 2;

/** Minutes per km saved between the first walk and today's. */
const GAINS = [0.8, 1.4, 0.6, 1.1, -0.3, 1.7, 1.0, 2.0];
const WRONG_STEPS = [
  '400 steps, because 1000 divided by 2.5 is 400.',
  '250 steps. I did 0.25 times 1000.',
  '40000, because 1000 m is a lot of centimetres.',
];

export function buildHistory(cls: SampleClass = buildSampleClass(), seed = 21): StudentHistory[] {
  const rows = sampleReport(cls).rows;
  const last = SESSION_DAYS.length - 1;
  return cls.people.map((p, i): StudentHistory => {
    const r = rng(seed * 1000 + i * 17 + 5), row = rows[i];
    const today = { dist: row.dist, steps: row.steps, step: row.step, minutes: row.minutes ?? 12 };
    const grow = 0.02 + r() * 0.05, mult = [0.45 + r() * 0.45, 0.9 + r() * 0.6, 1.1 + r() * 0.8, 1.3 + r() * 0.9, 1.4 + r() * 0.9];
    const sessions = SESSION_DAYS.map((daysAgo, s): Session => {
      const left = (last - s) / last;
      const rolls = [r(), r(), r(), r()];
      const dist = s === last ? today.dist : Math.round(today.dist * mult[s]);
      const step = s === last ? today.step : today.step / (1 + grow * left);
      const minutes = s === last ? today.minutes : today.minutes + GAINS[i] * left + (s === 0 ? 0 : (rolls[0] - 0.5) * 0.24);
      const steps = s === last ? today.steps : Math.round(dist / step);
      const wrong = s === 0 || rolls[1] < Math.max(0, 0.8 - 0.18 * s);
      const err = s === 0 ? (rolls[2] < 0.5 ? -1 : 1) * (2 + Math.floor(rolls[3] * 2)) : Math.round((rolls[2] - 0.5) * 2 * Math.max(0, 4 - s * 0.8));
      const guess = Math.round(minutes) + err;
      const answers: SessionAnswer[] = [
        { prompt: 1, text: wrong ? WRONG_STEPS[Math.floor(rolls[3] * WRONG_STEPS.length)] : '4000, because 0.25 goes into 1 m four times and 1 km is 1000 m.', correct: !wrong },
        { prompt: 3, text: `About ${guess} min.`, correct: Math.abs(err) <= 1 },
      ];
      return { daysAgo, dist, steps, step, minutes, answers };
    });
    const todays = sessions[last].answers;
    for (const a of [1, 3]) {
      const said = sampleAnswers(a, cls).find((x) => x.name === p.name);
      if (said) todays[todays.findIndex((x) => x.prompt === a)] = { prompt: a, text: said.text, correct: true };
    }
    return { id: p.id, name: p.name, color: p.color, kind: 'class', sessions };
  });
}

export const TEAMMATE_ID = 'sample-team-1';

/** One employee walking a few times a week for six weeks; the oldest week misses the weekly goal. */
export function buildTeammate(seed = 5): StudentHistory {
  const r = rng(seed * 1000 + 3);
  const perWeek = [1, 2, 3, 3, 3, 4], sessions: Session[] = [];
  for (let w = 5; w >= 0; w--) {
    const n = perWeek[5 - w], span = [0, 2, 4, 6];
    for (let k = n - 1; k >= 0; k--) {
      const daysAgo = w * 7 + span[k], t = (5 - w) / 5;
      const dist = Math.round(w === 5 ? 1150 : 800 + r() * 500 + t * 250);
      const step = 0.66 + 0.06 * t + (r() - 0.5) * 0.01;
      sessions.push({ daysAgo, dist, steps: Math.round(dist / step), step, minutes: 12.6 - 1.6 * t + (r() - 0.5) * 0.3, answers: [] });
    }
  }
  return { id: TEAMMATE_ID, name: 'Asha', color: '#2ee6a6', kind: 'team', sessions };
}
