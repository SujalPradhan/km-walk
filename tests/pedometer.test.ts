import test from 'node:test';
import assert from 'node:assert/strict';
import { Pedometer } from '../src/core/pedometer.ts';
import { rng } from './synth.ts';

const HZ = 60;
type Gen = (t: number) => [number, number, number];
function feed(p: Pedometer, seconds: number, gen: Gen, t0 = 0) {
  for (let i = 0; i < seconds * HZ; i++) { const t = t0 + i / HZ, [x, y, z] = gen(t); p.push({ t: t * 1000, x, y, z }); }
  return t0 + seconds;
}
// Phone tilted 35 degrees; gravity plus a step bounce along the body axis.
const tilt = (ax: number, az: number): [number, number, number] => [az * Math.sin(0.61) + ax * Math.cos(0.61), 0, az * Math.cos(0.61) - ax * Math.sin(0.61)];
const walking = (f: number, amp = 3, seed = 3): Gen => { const r = rng(seed); return (t) => tilt(0.5 * Math.sin(Math.PI * f * t), 9.81 + amp * Math.sin(2 * Math.PI * f * t) + (r() - 0.5) * 0.6); };

test('walking is counted', () => {
  const p = new Pedometer(1.3);
  feed(p, 10, walking(1.9));
  assert.ok(Math.abs(p.steps - 19) <= 3, String(p.steps));
  assert.ok(p.walking);
});

test('step length is 0.415 of height and distance follows', () => {
  const p = new Pedometer(1.3);
  feed(p, 10, walking(1.8));
  assert.ok(Math.abs(p.stepLength - 0.5395) < 1e-9);
  assert.ok(Math.abs(p.distance - p.steps * 0.5395) < 1e-9);
  assert.ok(Math.abs(p.speed - 1.8 * 0.5395) / (1.8 * 0.5395) < 0.15, String(p.speed));
});

test('a phone lying still counts nothing', () => {
  const p = new Pedometer(1.3);
  const r = rng(1);
  feed(p, 10, () => [0.1, 0.2, 9.81 + (r() - 0.5) * 0.1]);
  assert.equal(p.steps, 0);
});

test('picking the phone up and turning it over counts nothing', () => {
  const p = new Pedometer(1.3);
  let t = feed(p, 2, () => [0, 0, 9.81]);
  t = feed(p, 1, (s) => [0, 0, 9.81 + 3 * Math.sin(Math.PI * (s - 2))], t);
  t = feed(p, 3, (s) => { const a = (s - 3) * 1.2; return [9.81 * Math.sin(a), 0, 9.81 * Math.cos(a)]; }, t);
  feed(p, 2, () => [9.81 * Math.sin(3.6), 0, 9.81 * Math.cos(3.6)], t);
  assert.equal(p.steps, 0);
});

test('shaking and tapping the phone counts nothing', () => {
  const p = new Pedometer(1.3);
  feed(p, 6, (t) => [0, 0, 9.81 + 12 * Math.sin(2 * Math.PI * 5 * t)]);
  const taps = [0.3, 1.0, 1.4, 2.3, 2.6, 3.7];
  feed(p, 5, (t) => [0, 0, 9.81 + taps.reduce((s, k) => s + 4 * Math.exp(-(((t - k) * 25) ** 2)), 0)], 6);
  assert.equal(p.steps, 0);
});

test('walking while handling the phone afterwards stops counting', () => {
  const p = new Pedometer(1.3);
  let t = feed(p, 6, walking(1.8));
  t = feed(p, 1, () => [0, 0, 9.81], t);
  const n = p.steps;
  feed(p, 4, () => [0, 0, 9.81], t);
  assert.equal(p.steps, n);
  assert.equal(p.speed, 0);
});
