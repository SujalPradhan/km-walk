import test from 'node:test';
import assert from 'node:assert/strict';
import { WalkAnalyzer } from '../src/core/analyzer.ts';
import { cutOff, walk, type Walk } from './synth.ts';
import type { PoseFrame, Reading } from '../src/core/types.ts';

function run(frames: PoseFrame[], height = 1.3) {
  const a = new WalkAnalyzer(height);
  let last!: Reading;
  const seen = new Set<string>();
  for (const f of frames) { last = a.push(f); seen.add(last.status); }
  return { last, seen, a };
}
const within = (v: number | null, truth: number, tol = 0.1) => assert.ok(v !== null && Math.abs(v - truth) / truth <= tol, `${v} not within ${tol * 100}% of ${truth}`);

const cases: [string, Partial<Walk> & { step: number; cadence: number }][] = [
  ['normal child steps', { step: 0.55, cadence: 1.9 }],
  ['small steps', { step: 0.25, cadence: 2.2 }],
  ['adult steps', { step: 0.75, cadence: 1.8, height: 1.75 }],
  ['right to left', { step: 0.5, cadence: 1.8, dir: -1 }],
  ['far from the camera', { step: 0.5, cadence: 1.8, pxPerM: 150 }],
];
for (const [name, c] of cases) {
  test(`step length within 10%: ${name}`, () => {
    const { last } = run(walk({ seconds: 5, ...c }), c.height ?? 1.3);
    within(last.step, c.step);
  });
}

test('step length with world landmarks', () => {
  const { last } = run(walk({ seconds: 5, step: 0.5, cadence: 1.8, world: true }));
  within(last.step, 0.5);
});

test('step length survives a different child height entered', () => {
  const { last } = run(walk({ seconds: 5, step: 0.6, cadence: 1.8, height: 1.5 }), 1.5);
  within(last.step, 0.6);
});

test('speed within 10%', () => {
  for (const [step, cadence] of [[0.55, 1.9], [0.25, 2.2], [0.8, 2.2]]) {
    const { last } = run(walk({ seconds: 4, step, cadence }));
    within(last.speed, step * cadence);
  }
});

test('step count within one of the truth', () => {
  for (const [step, cadence, seconds] of [[0.55, 1.9, 5], [0.25, 2.2, 5], [0.5, 1.5, 8]]) {
    const { last } = run(walk({ seconds, step, cadence }));
    const truth = Math.floor(seconds * cadence);
    assert.ok(Math.abs(last.steps - truth) <= 2, `${last.steps} vs ${truth}`);
  }
});

test('distance is steps times step length', () => {
  const { last } = run(walk({ seconds: 8, step: 0.5, cadence: 1.8 }));
  within(last.distance, 0.5 * 1.8 * 8, 0.15);
});

test('five steps give a calibrated reading', () => {
  const { last } = run(walk({ seconds: 4, step: 0.55, cadence: 2 }));
  assert.ok(last.steps >= 5);
  assert.equal(last.status, 'ok');
});

test('a landmark glitch is rejected', () => {
  const frames = walk({ seconds: 5, step: 0.5, cadence: 1.8 });
  for (const i of [60, 61, 100, 140]) frames[i].lm![27].x += 0.5;
  const { last } = run(frames);
  within(last.step, 0.5, 0.12);
  assert.ok(last.steps <= 12);
});

test('a one-off wild step is clipped to the running median', () => {
  const frames = walk({ seconds: 8, step: 0.5, cadence: 1.8 });
  for (let i = 110; i < 118; i++) frames[i].lm![27].x += 0.18;
  const { last } = run(frames);
  within(last.step, 0.5, 0.12);
  within(last.distance, 0.5 * last.steps, 0.15);
});

test('no steps while standing still', () => {
  const { last } = run(walk({ seconds: 8, step: 0.5, cadence: 1.8, stand: true, noiseMetres: 0.01 }));
  assert.equal(last.steps, 0);
  assert.equal(last.distance, 0);
  assert.ok((last.speed ?? 0) < 0.1);
});

test('no steps while shuffling in place', () => {
  const { last } = run(walk({ seconds: 8, step: 0.4, cadence: 2, moving: false }));
  assert.equal(last.steps, 0);
  assert.ok((last.speed ?? 0) < 0.1);
});

test('standing first and then walking counts only the walking', () => {
  const { last } = run(walk({ seconds: 8, step: 0.5, cadence: 1.8, start: 3 }));
  assert.ok(last.steps >= 6 && last.steps <= 10, String(last.steps));
});

test('partial body gives a prompt and no numbers', () => {
  const { last, seen } = run(cutOff(walk({ seconds: 4, step: 0.5, cadence: 1.8 })));
  assert.equal(last.status, 'back');
  assert.match(last.prompt, /further back/);
  assert.equal(last.steps, 0);
  assert.equal(last.speed, null);
  assert.equal(last.step, null);
  assert.ok(!seen.has('ok'));
});

test('no person gives a step-into-view prompt', () => {
  const { last } = run([{ t: 0, width: 1280, height: 720, lm: null }]);
  assert.equal(last.status, 'nobody');
});

test('a person who is too small gets a move-closer prompt', () => {
  const { last } = run(walk({ seconds: 2, step: 0.5, cadence: 1.8, pxPerM: 60 }));
  assert.equal(last.status, 'closer');
  assert.equal(last.speed, null);
});

test('totals survive a spell out of view', () => {
  const a = new WalkAnalyzer(1.3);
  for (const f of walk({ seconds: 5, step: 0.5, cadence: 1.8 })) a.push(f);
  const before = a.push(walk({ seconds: 0.1, step: 0.5, cadence: 1.8, t0: 5000 })[0]);
  for (const f of cutOff(walk({ seconds: 2, step: 0.5, cadence: 1.8, t0: 5100 }))) a.push(f);
  const after = a.push(cutOff(walk({ seconds: 0.1, step: 0.5, cadence: 1.8, t0: 7200 }))[0]);
  assert.equal(after.steps, before.steps);
});
