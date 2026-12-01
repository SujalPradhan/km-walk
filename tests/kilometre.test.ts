import test from 'node:test';
import assert from 'node:assert/strict';
import { compare, fastest, formatDuration, minutesPerKm, progress, stepsForKm, totalDistance } from '../src/core/kilometre.ts';
import { clampHeight, DEFAULT_HEIGHT, HEIGHT_BY_AGE } from '../src/core/height.ts';

test('time to 1 km', () => {
  assert.equal(Math.round(minutesPerKm(1.2)!), 14);
  assert.equal(Math.round(minutesPerKm(3)!), 6);
  assert.equal(minutesPerKm(0.05), null);
  assert.equal(minutesPerKm(null), null);
  assert.ok(minutesPerKm(2.5)! < minutesPerKm(1.2)!);
});

test('duration formatting', () => {
  assert.equal(formatDuration(null), '--');
  assert.equal(formatDuration(13.9), '14 min');
  assert.equal(formatDuration(72), '1 h 12 min');
  assert.equal(formatDuration(120), '2 h');
});

test('steps for 1 km at 0.25 m is 4000', () => {
  assert.equal(stepsForKm(0.25), 4000);
  assert.equal(stepsForKm(0.3), 3334);
  assert.equal(stepsForKm(0), null);
});

test('class total adds everyone, including people who left', () => {
  const t = totalDistance([{ distance: 120.5 }, { distance: 300 }, { distance: 79.5 }, { distance: NaN }, { distance: -5 }]);
  assert.equal(t, 500);
  assert.deepEqual(progress(500), { fraction: 0.5, done: false, remaining: 500 });
  assert.equal(progress(1500).fraction, 1);
  assert.equal(progress(1500).done, true);
  assert.equal(progress(2500, 5000).fraction, 0.5);
});

test('comparisons', () => {
  assert.equal(compare(0), null);
  assert.equal(compare(2), null);
  assert.match(compare(36)!.text, /1\.5 tennis courts/);
  assert.match(compare(20)!.text, /1\.7 school buses/);
  assert.match(compare(210)!.text, /2 football pitches/);
  assert.match(compare(1000)!.text, /2\.5 running track laps/);
  assert.match(compare(105)!.text, /1 football pitch /);
});

test('fastest right now', () => {
  const w = [
    { id: 'a', distance: 0, speed: 1.1, live: true },
    { id: 'b', distance: 0, speed: 2.4, live: true },
    { id: 'c', distance: 0, speed: 3.5, live: false },
    { id: 'd', distance: 0, speed: null, live: true },
  ];
  assert.equal(fastest(w), 'b');
  assert.equal(fastest([{ id: 'x', distance: 0, speed: 0.1, live: true }]), null);
  assert.equal(fastest([]), null);
});

test('default heights', () => {
  assert.equal(DEFAULT_HEIGHT, 1.3);
  assert.equal(HEIGHT_BY_AGE[9], 1.3);
  assert.equal(clampHeight(0), 0.8);
  assert.equal(clampHeight(NaN), 1.3);
});
