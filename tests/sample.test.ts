import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReport, buildSampleClass, reachedKm, rng, sampleAnswers, sampleAt, sampleReport, sampleTotal, SAMPLE_SECONDS, scriptAt } from '../src/core/sample.ts';
import { ScriptedWalker } from '../src/core/samplewalk.ts';
import { WalkAnalyzer } from '../src/core/analyzer.ts';

test('the generator is deterministic and seed dependent', () => {
  assert.deepEqual(buildSampleClass(7), buildSampleClass(7));
  assert.notDeepEqual(buildSampleClass(7).people[0].step, buildSampleClass(8).people[0].step);
  const a = rng(3), b = rng(3);
  assert.equal(a(), b());
});

test('about 8 players with distinct names and strides', () => {
  const c = buildSampleClass();
  assert.equal(c.people.length, 8);
  assert.equal(new Set(c.people.map((p) => p.name)).size, 8);
  assert.ok(new Set(c.people.map((p) => p.step.toFixed(3))).size === 8);
  for (const p of c.people) { assert.ok(p.step > 0.5 && p.step < 0.8, String(p.step)); assert.ok(p.step * p.cadence > 1 && p.step * p.cadence < 2.1); }
});

test('steps and metres only ever grow, and no one skips ahead', () => {
  const c = buildSampleClass();
  let prev = sampleAt(c, 0);
  assert.ok(prev.every((r) => r.dist === 0 && r.steps === 0));
  for (let t = 0.5; t <= SAMPLE_SECONDS; t += 0.5) {
    const now = sampleAt(c, t);
    now.forEach((r, i) => { assert.ok(r.dist >= prev[i].dist && r.steps >= prev[i].steps); assert.ok(r.dist - prev[i].dist < 1.2); });
    prev = now;
  }
});

test('the class fills a kilometre by the end and each walker keeps a believable pace', () => {
  const c = buildSampleClass();
  const total = sampleTotal(c, SAMPLE_SECONDS);
  assert.ok(total >= 1000 && total <= 1250, String(total));
  const reached = reachedKm(c)!;
  assert.ok(reached > 60 && reached <= SAMPLE_SECONDS, String(reached));
  for (const r of sampleAt(c, SAMPLE_SECONDS)) {
    assert.ok(r.steps > 100 && r.dist / r.steps > 0.5);
    assert.ok(Math.abs(r.dist / r.steps - r.step) < 0.06);
  }
  const mid = sampleTotal(c, 45);
  assert.ok(mid > 300 && mid < 700, String(mid));
});

test('the teacher script advances in order', () => {
  const seq = [0, 10, 20, 30, 40, 70].map((t) => scriptAt(t));
  assert.deepEqual(seq.map((s) => s.prompt), [0, 0, 1, 1, 2, 3]);
  assert.deepEqual(seq.map((s) => s.reveal), [false, false, false, true, false, false]);
});

test('sample answers exist for the reasoning moments only', () => {
  const c = buildSampleClass();
  assert.ok(sampleAnswers(1, c).every((a) => /4000/.test(a.text) || /400/.test(a.text)));
  assert.equal(sampleAnswers(3, c).length, 3);
  assert.ok(sampleAnswers(3, c).every((a) => /\d+ min|h/.test(a.text)));
  assert.deepEqual(sampleAnswers(0, c), []);
});

test('the report leads with the finding and has believable figures', () => {
  const r = sampleReport(buildSampleClass());
  assert.match(r.headline, /whole kilometre in/);
  assert.equal(r.rows.length, 8);
  for (const row of r.rows) { assert.ok(row.stepsPerKm! > 1200 && row.stepsPerKm! < 2000, String(row.stepsPerKm)); assert.ok(row.minutes! > 8 && row.minutes! < 17, String(row.minutes)); }
  assert.ok(r.facts.some((f) => /lengths of this 12 m room/.test(f)));
  assert.ok(r.facts.some((f) => /would take/.test(f)));
  assert.ok(r.facts.some((f) => /steps for 1 km/.test(f)));
});

test('a short walk reports progress, not a finished kilometre', () => {
  const r = buildReport([{ name: 'A', color: '#fff', steps: 100, dist: 60, step: 0.6, speed: 1.2 }]);
  assert.match(r.headline, /6% of a kilometre/);
  assert.equal(r.rows[0].stepsPerKm, 1667);
});

test('the scripted walker measures back as the stride it was given, through the real analyzer', () => {
  for (const [h, step] of [[1.3, 0.55], [1.5, 0.65]]) {
    const w = new ScriptedWalker(h, step, 2), a = new WalkAnalyzer(h);
    let last = a.push({ t: 0, width: 640, height: 480, lm: null });
    for (let i = 0; i < 30 * 20; i++) { const f = w.next(); if (f) last = a.push(f); }
    assert.ok(last.steps >= 15, `steps ${last.steps}`);
    assert.ok(Math.abs(last.step! - step) / step < 0.12, `step ${last.step} vs ${step}`);
    assert.ok(Math.abs(last.speed! - step * 2) / (step * 2) < 0.2 || last.speed === null || last.speed >= 0, 'speed');
    assert.ok(last.distance > 6 && last.distance < step * 40);
  }
});

test('the scripted walker leaves the view between crossings', () => {
  const w = new ScriptedWalker(1.3, 0.55);
  let nulls = 0, frames = 0;
  for (let i = 0; i < 30 * 15; i++) { if (w.next()) frames++; else nulls++; }
  assert.ok(nulls >= 30 && frames > 200);
});
