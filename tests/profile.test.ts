import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHistory, buildTeammate, FEATURED_ID, SESSION_DAYS, type StudentHistory } from '../src/core/history.ts';
import { buildOverview, buildProfile, formatDay, weeklyStats } from '../src/core/profile.ts';
import { buildSampleClass, sampleReport } from '../src/core/sample.ts';

const TODAY = new Date(2026, 11, 2);
const mk = (minutes: number[], dist: number[], over: Partial<StudentHistory> = {}): StudentHistory => ({
  id: 'x', name: 'Kit', color: '#fff', kind: 'class',
  sessions: minutes.map((m, i) => ({ daysAgo: 21 - i * 7, dist: dist[i], steps: Math.round(dist[i] / 0.6), step: 0.6, minutes: m, answers: [] })),
  ...over,
});

test('the history is deterministic and seed dependent', () => {
  assert.deepEqual(buildHistory(), buildHistory());
  assert.notDeepEqual(buildHistory(buildSampleClass(), 21), buildHistory(buildSampleClass(), 22));
  assert.deepEqual(buildTeammate(), buildTeammate());
});

test('every student has about six sessions over three weeks, ending with today\'s walk', () => {
  const cls = buildSampleClass(), hs = buildHistory(cls), rows = sampleReport(cls).rows;
  assert.equal(hs.length, 8);
  hs.forEach((h, i) => {
    assert.equal(h.sessions.length, 6);
    assert.deepEqual(h.sessions.map((s) => s.daysAgo), SESSION_DAYS);
    const last = h.sessions[5];
    assert.equal(last.dist, rows[i].dist);
    assert.equal(last.steps, rows[i].steps);
    assert.equal(last.minutes, rows[i].minutes);
    for (const s of h.sessions) { assert.ok(s.dist > 40 && s.dist < 600 && s.steps > 50 && s.minutes > 8 && s.minutes < 20, JSON.stringify(s)); assert.ok(Math.abs(s.dist / s.steps - s.step) / s.step < 0.02); }
  });
});

test('answers get better over the weeks and today\'s sample answers are carried over', () => {
  const hs = buildHistory();
  assert.ok(hs.every((h) => h.sessions[0].answers.some((a) => a.correct === false)));
  assert.ok(hs.every((h) => h.sessions[5].answers.every((a) => a.correct)));
  const early = hs.flatMap((h) => h.sessions.slice(0, 2).flatMap((s) => s.answers)).filter((a) => !a.correct).length;
  const late = hs.flatMap((h) => h.sessions.slice(3).flatMap((s) => s.answers)).filter((a) => !a.correct).length;
  assert.ok(early > late, `${early} vs ${late}`);
  assert.match(hs[0].sessions[5].answers[0].text, /^4000\. Every metre/);
});

test('the featured student is Pebble and the note says what changed', () => {
  const p = buildProfile(buildHistory().find((h) => h.id === FEATURED_ID)!, TODAY);
  assert.equal(p.name, 'Pebble');
  assert.equal(p.note, "Pebble's pace improved by 2 min per km in 3 weeks.");
  assert.equal(p.joined, '11 Nov');
});

test('records come from the best session, not the latest', () => {
  const p = buildProfile(mk([14, 13, 12, 12.5], [80, 300, 120, 150]), TODAY);
  assert.equal(p.records.longest.value, 300);
  assert.equal(p.records.longest.date, formatDay(14, TODAY));
  assert.equal(p.records.bestPace.value, 12);
  assert.equal(p.records.bestPace.date, formatDay(7, TODAY));
  assert.equal(p.totals.sessions, 4);
  assert.ok(Math.abs(p.totals.km - 0.65) < 1e-9);
  assert.equal(p.totals.steps, [80, 300, 120, 150].reduce((a, d) => a + Math.round(d / 0.6), 0));
  assert.equal(p.records.longestStep.value, 0.6);
});

test('milestones are dated when earned and say not yet otherwise', () => {
  const p = buildProfile(mk([14, 13, 13.5, 13.4], [60, 300, 400, 300]), TODAY);
  const m = Object.fromEntries(p.milestones.map((x) => [x.id, x]));
  assert.equal(m['first-100m'].date, formatDay(14, TODAY));
  assert.equal(m['first-km'].date, formatDay(0, TODAY));
  assert.equal(m['beat-pace'].date, formatDay(14, TODAY));
  const q = buildProfile(mk([12, 13, 13, 14], [50, 60, 70, 80]), TODAY);
  assert.deepEqual(q.milestones.map((x) => x.earned), [false, false, false]);
  assert.ok(q.milestones.every((x) => x.date === null));
});

test('pace notes cover faster, slower and steady, without pronouns', () => {
  const note = (m: number[]) => buildProfile(mk(m, [100, 100, 100, 100]), TODAY).note;
  assert.equal(note([14, 13, 12.5, 12]), "Kit's pace improved by 2 min per km in 3 weeks.");
  assert.equal(note([12, 12.5, 13, 13.7]), "Kit's pace is 1.7 min per km slower than 3 weeks ago.");
  assert.equal(note([12, 12.5, 12.2, 12.1]), "Kit's pace has stayed steady over 3 weeks.");
  for (const h of buildHistory()) assert.doesNotMatch(buildProfile(h, TODAY).note, /\b(he|she|his|her|they|their)\b/i);
});

test('steps per km fall as the step grows', () => {
  const p = buildProfile(buildHistory()[0], TODAY);
  assert.ok(p.stepsPerKm.first > p.stepsPerKm.last);
  assert.match(p.stepsPerKm.text, /fewer than on 11 Nov/);
});

test('the class overview totals each walk and names who improved most', () => {
  const hs = buildHistory(), o = buildOverview(hs, TODAY);
  assert.equal(o.sessions.length, 6);
  const sum = hs.reduce((a, h) => a + h.sessions[2].dist, 0) / 1000;
  assert.ok(Math.abs(o.sessions[2].km - sum) < 1e-9);
  assert.equal(o.best!.name, 'Pebble');
  assert.match(o.text, /Pebble improved most, 2 min faster per km/);
  assert.ok(o.sessions[0].minutes > o.sessions[5].minutes);
});

test('the teammate has weekly walks, km per week and a streak', () => {
  const h = buildTeammate(), { weeks, streak } = weeklyStats(h, TODAY);
  assert.equal(weeks.length, 6);
  assert.equal(streak, 5);
  assert.ok(weeks[0].km < 2 && weeks.slice(1).every((w) => w.km >= 2));
  assert.equal(weeks.reduce((a, w) => a + w.walks, 0), h.sessions.length);
  const p = buildProfile(h, TODAY);
  assert.equal(p.kind, 'team');
  assert.match(p.note, /^Asha has walked 5 weeks in a row, \d\.\d km this week\.$/);
  assert.deepEqual(p.milestones.map((x) => x.id), ['first-5km', 'first-10km', 'streak-4']);
  assert.ok(p.milestones.every((x) => x.earned));
  assert.deepEqual(p.answers, []);
});

test('a broken week resets the streak', () => {
  const h = buildTeammate();
  h.sessions = h.sessions.filter((s) => Math.floor(s.daysAgo / 7) !== 2);
  assert.equal(weeklyStats(h, TODAY).streak, 2);
});
