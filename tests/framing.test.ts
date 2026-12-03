import test from 'node:test';
import assert from 'node:assert/strict';
import { WalkAnalyzer } from '../src/core/analyzer.ts';
import { checkFrame, FramingGate, FRAME_MESSAGES } from '../src/framing.ts';
import { cutOff, walk } from './synth.ts';

const gateAll = (frames: ReturnType<typeof walk>) => {
  const gate = new FramingGate();
  let at = -1, replay: typeof frames = [];
  frames.forEach((f, i) => { const g = gate.push(f); if (g.framed && at < 0) { at = i; replay = g.replay; } });
  return { at, replay, gate };
};

test('a full body walk is framed after about 0.6 s and the hold window is replayed', () => {
  const frames = walk({ seconds: 4, step: 0.55, cadence: 1.9 });
  const { at, replay } = gateAll(frames);
  assert.ok(at >= 17 && at <= 20, `framed at frame ${at}`);
  assert.equal(replay.length, at + 1);
  assert.equal(replay[0], frames[0]);
});

test('replaying the hold window then the rest counts the same steps as feeding everything', () => {
  const frames = walk({ seconds: 6, step: 0.55, cadence: 1.9, noiseMetres: 0.008, seed: 11 });
  const direct = new WalkAnalyzer(1.3);
  let want = 0;
  for (const f of frames) want = direct.push(f).steps;
  const { at, replay } = gateAll(frames);
  const gated = new WalkAnalyzer(1.3);
  let got = 0;
  for (const f of replay) got = gated.push(f).steps;
  for (const f of frames.slice(at + 1)) got = gated.push(f).steps;
  assert.equal(got, want);
  assert.ok(got >= 8);
});

test('a body cut off by the bottom of the view never frames and asks to step back', () => {
  const frames = cutOff(walk({ seconds: 4, step: 0.55, cadence: 1.9 }));
  assert.equal(gateAll(frames).at, -1);
  assert.equal(checkFrame(frames[0]).hint, 'feet');
  assert.equal(FRAME_MESSAGES[checkFrame(frames[0]).hint], 'Step back until your feet show');
});

test('losing the body resets the hold', () => {
  const frames = walk({ seconds: 3, step: 0.55, cadence: 1.9 });
  const gate = new FramingGate();
  for (const f of frames.slice(0, 12)) assert.equal(gate.push(f).framed, false);
  assert.equal(gate.push({ ...frames[12], lm: null }).check.hint, 'nobody');
  let at = -1;
  frames.slice(13).forEach((f, i) => { if (gate.push(f).framed && at < 0) at = i; });
  assert.ok(at >= 17, `framed ${at} frames after the gap`);
});

test('a body at the edge asks to move to the middle', () => {
  const f = walk({ seconds: 0.1, step: 0.5, cadence: 1.9, x0: 10 })[0];
  assert.equal(checkFrame(f).hint, 'middle');
});
