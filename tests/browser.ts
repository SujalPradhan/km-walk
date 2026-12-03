import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import WebSocket from 'ws';
import { cutOff, walk } from './synth.ts';

const SHOTS = process.env.SHOT_DIR || './test-output';
mkdirSync(SHOTS, { recursive: true });

const STUBS = `
  try { Object.defineProperty(window, 'speechSynthesis', { value: { speak() {}, cancel() {}, getVoices() { return []; }, addEventListener() {} }, configurable: true }); } catch {}
  try { window.Notification = class { static permission = 'denied'; static requestPermission() { return Promise.resolve('denied'); } }; } catch {}
  try { window.AudioContext = window.webkitAudioContext = class { constructor() { this.state = 'running'; this.destination = {}; this.currentTime = 0; } createOscillator() { return { connect() {}, start() {}, stop() {}, frequency: { value: 0, setValueAtTime() {} }, type: '' }; } createGain() { return { connect() {}, gain: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {}, linearRampToValueAtTime() {} } }; } resume() { return Promise.resolve(); } close() { return Promise.resolve(); } }; } catch {}
`;
const MOTION_STUB = `
  window.DeviceMotionEvent.requestPermission = async () => 'granted';
  window.__shake = (hz, seconds) => new Promise((done) => {
    const t0 = performance.now();
    const id = setInterval(() => {
      const t = (performance.now() - t0) / 1000;
      window.dispatchEvent(new DeviceMotionEvent('devicemotion', { accelerationIncludingGravity: { x: 0, y: 0, z: 9.81 + 3 * Math.sin(2 * Math.PI * hz * t) } }));
      if (t > seconds) { clearInterval(id); done(true); }
    }, 16);
  });
`;

function startServer(): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn('perl', ['-e', 'alarm 1500; exec @ARGV', 'node', 'server.mjs', '--production', '--port', '0'], { cwd: import.meta.dirname + '/..', stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((ok, fail) => {
    proc.stdout!.on('data', (d) => { const m = /listening (http:\/\/localhost:\d+)/.exec(String(d)); if (m) ok({ proc, url: m[1] }); });
    proc.on('exit', () => fail(new Error('server exited')));
  });
}

const results: string[] = [];
let failures = 0;
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); results.push(`ok   ${name}`); } catch (e) { failures++; results.push(`FAIL ${name}\n     ${(e as Error).message}`); }
  if (process.env.KM_PROGRESS) console.error(results[results.length - 1]);
}
const num = (s: string | null) => Number(/[0-9]+(\.[0-9]+)?/.exec(String(s))![0]);
const metres = (s: string | null) => num(s) * (/km/.test(String(s)) ? 1000 : 1);
const near = (v: number, truth: number, tol = 0.1) => assert.ok(Math.abs(v - truth) / truth <= tol, `${v} not within ${tol * 100}% of ${truth}`);
const shot = async (p: Page, o: { path: string; fullPage?: boolean }) => { await p.waitForTimeout(700); await p.screenshot(o); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CODE = /^[A-Z2-9]{5}$/;

const { proc, url } = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const errors: string[] = [];
const consoleErrors: string[] = [];
const extraProcs: ChildProcess[] = [];
const sockets: WebSocket[] = [];
const timers: ReturnType<typeof setInterval>[] = [];

const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
async function mkpage(vp: { width: number; height: number }, who: string, init = ''): Promise<Page> {
  const context = await browser.newContext({ viewport: vp, permissions: ['camera'] });
  await context.addInitScript(STUBS + init);
  const p = await context.newPage();
  p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(`${who}: ${m.text()}`); });
  return p;
}
const noHScroll = (p: Page) => p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.body.scrollWidth <= window.innerWidth + 1);
const noVScroll = (p: Page) => p.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight + 1);

async function startHost(vp = DESKTOP, kind: 'class' | 'team' = 'class', who = 'host', base = url) {
  const p = await mkpage(vp, who);
  await p.goto(base + '/');
  await p.click(kind === 'team' ? '#start-team' : '#start-class');
  await p.waitForFunction((re) => new RegExp(re).test(document.getElementById('code')!.textContent!), CODE.source, { timeout: 15000 });
  await p.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
  return { page: p, code: (await p.textContent('#code'))! };
}

interface JoinOpts { name?: string; team?: string; teamFromUrl?: boolean; cm?: number; extra?: string; vp?: { width: number; height: number }; mode?: 'camera' | 'motion'; base?: string; init?: string }
async function join(code: string, o: JoinOpts = {}) {
  const p = await mkpage(o.vp ?? PHONE, o.name ?? 'player', o.init ?? '');
  const team = o.team !== undefined && o.teamFromUrl ? `&team=${encodeURIComponent(o.team)}` : '';
  await p.goto(`${o.base ?? url}/join.html?code=${code}&test=1${o.extra ?? '&nocam=1'}${team}`);
  if (o.name !== undefined) await p.fill('#name', o.name);
  if (o.team !== undefined && !o.teamFromUrl) await p.fill('#team', o.team);
  await p.click('#name-next');
  if (o.mode) await p.click(`.opt[data-mode=${o.mode}]`);
  await p.fill('#cm', String(o.cm ?? 130));
  await p.click('#go');
  await p.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
  return p;
}
const feed = (p: Page, frames: unknown) => p.evaluate((f) => (window as any).__kmwalk.feed(f), frames as any);

async function rawPlayer(code: string, name: string | null, team?: string, base = url) {
  const q = new URLSearchParams({ role: 'player', ...(name ? { name } : {}), ...(team ? { team } : {}) });
  const ws = new WebSocket(`${base.replace('http', 'ws')}/rooms/${code}/stream?${q}`, { headers: { Origin: base } });
  sockets.push(ws);
  const msgs: any[] = [];
  ws.on('message', (d) => msgs.push(JSON.parse(String(d))));
  await new Promise((ok, no) => { ws.on('open', ok); ws.on('error', no); });
  for (let i = 0; i < 100 && !msgs.some((m) => m.type === 'welcome'); i++) await sleep(50);
  const state = { steps: 0, dist: 0, speed: 1, step: 0.5, status: 'ok' };
  const send = () => ws.readyState === 1 && ws.send(JSON.stringify({ v: 1, type: 'stats', mode: 'camera', ...state }));
  timers.push(setInterval(send, 400));
  return { ws, msgs, welcome: msgs.find((m) => m.type === 'welcome'), set(s: Partial<typeof state>) { Object.assign(state, s); send(); } };
}

const relayTraffic = (p: Page) => {
  const seen = { requests: [] as string[], sockets: 0 };
  p.on('request', (r) => { if (/\/rooms(\/|$)/.test(new URL(r.url()).pathname)) seen.requests.push(r.url()); });
  p.on('websocket', () => { seen.sockets++; });
  return seen;
};

const specs = [
  { name: 'Ada', cm: 130, step: 0.55, cadence: 1.9, height: 1.3 },
  { name: 'Ben', cm: 130, step: 0.25, cadence: 2.2, height: 1.3 },
  { name: 'Cleo', cm: 150, step: 0.8, cadence: 2.4, height: 1.5 },
];

try {
  // ---------- host start screen, room creation, resume ----------
  const host = await mkpage(DESKTOP, 'host');
  const posts: string[] = [];
  host.on('request', (r) => { if (r.method() === 'POST' && /\/rooms$/.test(new URL(r.url()).pathname)) posts.push(r.url()); });
  await host.goto(url + '/');
  await host.waitForSelector('#start-class', { state: 'visible', timeout: 15000 });
  await host.waitForTimeout(1500);
  let code = '';

  await step('the start screen creates no room until a button is clicked', async () => {
    assert.equal(posts.length, 0, 'no POST /rooms on load');
    assert.equal(await host.isVisible('#start-team'), true);
    assert.equal(CODE.test((await host.textContent('#code'))!), false);
    assert.equal(await host.isVisible('#qr'), false);
    await shot(host, { path: `${SHOTS}/host-start-1280x800.png` });
  });

  await step('one click creates the room and shows the QR and code', async () => {
    await host.click('#start-class');
    await host.waitForFunction((re) => new RegExp(re).test(document.getElementById('code')!.textContent!), CODE.source, { timeout: 15000 });
    await host.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
    code = (await host.textContent('#code'))!;
    assert.equal(posts.length, 1);
    assert.equal(await host.isVisible('#qr'), true);
    const drawn = await host.evaluate(() => { const c = document.getElementById('qr') as HTMLCanvasElement; return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 0 && v < 60); });
    assert.ok(drawn, 'QR canvas has dark modules');
    assert.ok((await host.textContent('#join-url'))!.includes(code), 'join link carries the code');
    assert.match((await host.getAttribute('#join-here', 'href'))!, new RegExp(`join\\.html\\?code=${code}$`));
    assert.match((await host.textContent('#waiting-title'))!, /Waiting for people/);
    await shot(host, { path: `${SHOTS}/host-lobby-1280x800.png` });
  });

  await step('reloading the host resumes the same room without creating another', async () => {
    await host.reload();
    await host.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
    assert.equal(await host.textContent('#code'), code);
    assert.equal(posts.length, 1, 'still one POST /rooms');
    assert.equal(await host.isVisible('#start-class'), false);
  });

  const players: Page[] = [];
  for (const s of specs) players.push(await join(code, { name: s.name, cm: s.cm }));

  await step('three players join by room code and show in the lobby and the leaderboard', async () => {
    await host.waitForFunction(() => document.querySelectorAll('#waiting-list .person').length === 3, null, { timeout: 10000 });
    assert.match((await host.textContent('#waiting-title'))!, /3 people have joined/);
    assert.equal(await host.isVisible('#lobby-go'), true);
    assert.deepEqual(await host.$$eval('#waiting-list .person b', (els) => els.map((e) => e.textContent)), ['Ada', 'Ben', 'Cleo']);
    assert.deepEqual(await host.$$eval('.lrow .name', (els) => els.map((e) => e.textContent)), ['Ada', 'Ben', 'Cleo']);
    await shot(host, { path: `${SHOTS}/host-lobby-3-1280x800.png` });
  });

  for (let i = 0; i < 3; i++) {
    const s = specs[i];
    await feed(players[i], walk({ seconds: i === 2 ? 3.5 : 4.5, step: s.step, cadence: s.cadence, height: s.height, noiseMetres: 0.008, seed: 11 + i }));
  }

  await step('the lobby turns into the live board once someone walks, with steps, distance and speed per player', async () => {
    await host.waitForFunction(() => [...document.querySelectorAll('.lrow [data-k=steps]')].every((e) => Number(e.textContent) >= 5), null, { timeout: 10000 });
    await host.waitForTimeout(600);
    assert.equal(await host.isVisible('#total-num'), true);
    assert.equal(await host.isVisible('#waiting-list'), false);
    const rows = await host.$$eval('.lrow', (els) => els.map((e) => ({ name: e.querySelector('.name')!.textContent!, steps: e.querySelector('[data-k=steps]')!.textContent!, dist: e.querySelector('[data-k=dist]')!.textContent!, speed: e.querySelector('[data-k=speed]')!.textContent!, rank: e.querySelector('.rank')!.textContent! })));
    assert.equal(rows.length, 3);
    for (const r of rows) {
      const s = specs.find((x) => x.name === r.name)!;
      near(num(r.speed), s.step * s.cadence, 0.12);
      assert.ok(num(r.steps) >= 5, JSON.stringify(r));
      assert.ok(metres(r.dist) >= 2, JSON.stringify(r));
    }
    assert.deepEqual(rows.map((r) => r.rank), ['1', '2', '3']);
    const d = rows.map((r) => metres(r.dist));
    assert.ok(d[0] >= d[1] && d[1] >= d[2], `ranked by distance: ${d}`);
    await shot(host, { path: `${SHOTS}/host-live-3-1280x800.png` });
  });

  await step('each player phone shows step length, speed and the 1 km pace', async () => {
    for (let i = 0; i < 3; i++) {
      const s = specs[i];
      const t = await players[i].evaluate(() => ({ step: document.getElementById('t-step')!.textContent, speed: document.getElementById('t-speed')!.textContent, pace: document.getElementById('pace')!.textContent }));
      near(num(t.step), s.step);
      near(num(t.speed), s.step * s.cadence, 0.12);
      assert.match(t.pace!, /At this pace 1 km takes/);
    }
    const pace = await players[0].textContent('#pace');
    near(num(pace!.replace(/.*takes/, '')), 1000 / (0.55 * 1.9) / 60, 0.15);
  });

  await step('the fastest badge sits on the fastest walker only', async () => {
    assert.deepEqual(await host.$$eval('.lrow.fastest .name', (els) => els.map((e) => e.textContent)), ['Cleo']);
    assert.match((await host.locator('.lrow.fastest .badge').textContent())!, /Fastest/);
    assert.equal(await host.locator('.lrow .badge:not([hidden])').count(), 1);
    assert.equal(await host.locator('.lrow.fastest .badge').isVisible(), true);
  });

  await step('the class total bar adds everyone up and compares to familiar things', async () => {
    const dists = await host.$$eval('.lrow [data-k=dist]', (els) => els.map((e) => Number(e.textContent!.replace(/[^0-9.]/g, ''))));
    const total = num(await host.textContent('#total-num'));
    assert.ok(Math.abs(total - dists.reduce((a, b) => a + b, 0)) <= 2, `${total} vs ${dists}`);
    const width = await host.$eval('#fill', (e) => (e as HTMLElement).style.width);
    near(parseFloat(width), total / 10, 0.1);
    assert.match((await host.textContent('#compare'))!, /about [\d.]+ [a-z ]+ in a row/);
  });

  await step('teacher prompts step through and reach the players', async () => {
    assert.match((await host.textContent('#say'))!, /Walk five steps/);
    await host.click('#next');
    assert.match((await host.textContent('#say'))!, /0\.25 m/);
    await host.click('#reveal');
    assert.match((await host.textContent('#answer'))!, /4000 steps/);
    await players[0].waitForFunction(() => /0\.25 m/.test(document.getElementById('teach')!.textContent!), null, { timeout: 5000 });
    await host.click('#next');
    await host.click('#next');
    assert.match((await host.textContent('#say'))!, /How long would 1 km take/);
    assert.equal(await host.locator('#next').isDisabled(), true);
    await host.click('#steps button[data-i="0"]');
  });

  await step('team mode shows a team goal in kilometres', async () => {
    await host.click('button[data-mode=team]');
    assert.equal(await host.textContent('#total-label'), 'Team total');
    assert.match((await host.textContent('#total-num'))!, /of 5 km/);
    assert.equal(await host.isVisible('#goal-km'), true);
    await host.fill('#goal-km', '2');
    assert.match((await host.textContent('#total-num'))!, /of 2 km/);
    await host.fill('#goal-km', '5');
    await host.click('button[data-mode=class]');
    assert.equal(await host.textContent('#total-label'), 'Class total');
  });

  await step('a real class report lists the players and has no sample weeks', async () => {
    await host.click('#report-open');
    assert.equal(await host.isVisible('#report'), true);
    assert.equal(await host.locator('#report-table tr').count(), 4);
    assert.equal(await host.isVisible('#report-weeks'), false);
    await host.click('#report-close');
    assert.equal(await host.isVisible('#report'), false);
  });

  await players[0].screenshot({ path: `${SHOTS}/player-390x844.png` });

  await step('a player leaving is handled and their distance still counts', async () => {
    const before = num(await host.textContent('#total-num'));
    await players[1].close();
    await host.waitForFunction(() => document.querySelectorAll('.lrow.gone').length === 1, null, { timeout: 10000 });
    assert.equal(await host.locator('.lrow.gone .name').textContent(), 'Ben');
    assert.equal(await host.locator('.lrow.gone .hint').textContent(), 'Offline');
    assert.equal(await host.locator('.lrow').count(), 3);
    near(num(await host.textContent('#total-num')), before, 0.02);
    assert.deepEqual(await host.$$eval('.lrow.fastest .name', (els) => els.map((e) => e.textContent)), ['Cleo']);
  });

  await step('a partial body gives a prompt and adds no numbers', async () => {
    const before = await players[0].evaluate(() => (window as any).__kmwalk.reading.steps);
    await feed(players[0], cutOff(walk({ seconds: 1, step: 0.5, cadence: 1.8, t0: 20000 })));
    assert.match((await players[0].textContent('#hint'))!, /further back/);
    assert.equal(await players[0].isVisible('#hint'), true);
    assert.equal(await players[0].evaluate(() => (window as any).__kmwalk.reading.steps), before);
    await host.waitForFunction(() => [...document.querySelectorAll('.lrow')].some((r) => r.querySelector('.name')!.textContent === 'Ada' && /Step back/.test(r.querySelector('.hint')!.textContent!)), null, { timeout: 5000 });
  });

  await step('start again asks first, keeps numbers on No, and clears host and players on Yes', async () => {
    await host.click('#reset');
    assert.equal(await host.isVisible('#confirm'), true);
    await host.click('#confirm-no');
    assert.equal(await host.isVisible('#confirm'), false);
    assert.ok(num(await host.textContent('#total-num')) > 0);
    await host.click('#reset');
    await host.click('#confirm-yes');
    await players[2].waitForFunction(() => (window as any).__kmwalk.reading.steps === 0, null, { timeout: 5000 });
    assert.equal(num(await host.textContent('#total-num')), 0);
    assert.ok((await host.$$eval('.lrow [data-k=steps]', (els) => els.map((e) => e.textContent))).every((t) => t === '0'));
  });

  await step('someone joining after Start again appears with zero and the others stay', async () => {
    const late = await join(code, { name: 'Late Lou' });
    await host.waitForFunction(() => document.querySelectorAll('.lrow').length === 4, null, { timeout: 8000 });
    await host.waitForFunction(() => /Late Lou joined/.test(document.getElementById('toast')!.textContent!), null, { timeout: 5000 });
    const row = await host.$$eval('.lrow', (els) => els.find((e) => e.querySelector('.name')!.textContent === 'Late Lou')!.querySelector('[data-k=steps]')!.textContent);
    assert.equal(row, '0');
    await late.close();
  });

  await step('the test hook is absent without the test flag', async () => {
    const p = await mkpage(PHONE, 'plain');
    await p.goto(`${url}/join.html?code=${code}`);
    assert.equal(await p.evaluate(() => typeof (window as any).__kmwalk), 'undefined');
    await p.close();
  });

  let delegate = '';
  await step('the real camera path loads the model and runs on the fake camera (phone)', async () => {
    const p = await join(code, { name: 'Dot', extra: '' });
    await p.waitForFunction(() => (window as any).__kmwalk.info.frames > 3, null, { timeout: 120000 });
    const info = await p.evaluate(() => (window as any).__kmwalk.info);
    delegate = info.delegate;
    assert.ok(['GPU', 'CPU'].includes(info.delegate), JSON.stringify(info));
    assert.notEqual(info.status, 'ok');
    assert.ok(await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).videoWidth > 0));
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing');
    assert.equal(await noHScroll(p), true);
    await p.close();
  });
  results.push(`     (model ran on the ${delegate} delegate)`);

  await step('desktop join with a webcam reaches the framing step with video playing', async () => {
    const p = await join(code, { name: 'Desk Dee', vp: DESKTOP, extra: '' });
    await p.waitForFunction(() => (window as any).__kmwalk.info.frames > 3, null, { timeout: 120000 });
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing');
    const v = await p.evaluate(() => { const e = document.getElementById('video') as HTMLVideoElement; return { w: e.videoWidth, paused: e.paused, t: e.currentTime }; });
    assert.ok(v.w > 0 && !v.paused && v.t > 0, JSON.stringify(v));
    assert.equal(await p.isVisible('#video'), true);
    assert.equal(await p.isVisible('#frame-msg'), true);
    assert.equal(await noHScroll(p), true);
    assert.equal(await noVScroll(p), true, 'framing fits one desktop screen');
    await shot(p, { path: `${SHOTS}/player-desktop-webcam-1280x800.png` });
    await p.close();
  });

  // ---------- player flow: name, framing guide, live ----------
  await step('player steps fit a phone with no sideways scroll, and a fun name is suggested', async () => {
    const p = await mkpage(PHONE, 'steps');
    await p.goto(`${url}/join.html?test=1&nocam=1`);
    assert.equal(await p.isVisible('#code-in'), true);
    assert.equal(await noHScroll(p), true);
    await p.fill('#code-in', code);
    await p.keyboard.press('Enter');
    await p.waitForSelector('#name', { state: 'visible', timeout: 8000 });
    assert.match((await p.getAttribute('#name', 'placeholder'))!, /^[A-Z][a-z]+ [A-Z][a-z]+$/);
    assert.equal(await noHScroll(p), true);
    await shot(p, { path: `${SHOTS}/player-name-390x844.png` });
    await p.click('#name-next');
    assert.equal(await p.isVisible('.opt[data-mode=camera]'), true);
    assert.equal(await p.isVisible('.opt[data-mode=motion]'), true);
    assert.equal(await noHScroll(p), true);
    await shot(p, { path: `${SHOTS}/player-mode-390x844.png` });
    await p.close();
  });

  await step('joining without typing a name uses the shown suggestion, and a typed name wins', async () => {
    const p = await mkpage(PHONE, 'fun');
    await p.goto(`${url}/join.html?code=${code}&test=1&nocam=1`);
    const suggestion = (await p.getAttribute('#name', 'placeholder'))!;
    assert.ok(suggestion.length > 3);
    await p.click('#name-next');
    await p.click('#go');
    await p.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
    assert.equal(await p.textContent('.who-text small'), 'You');
    assert.equal(await p.textContent('#who'), suggestion);
    await host.waitForFunction((n) => [...document.querySelectorAll('.lrow .name')].some((e) => e.textContent === n), suggestion, { timeout: 8000 });
    await p.close();

    const q = await mkpage(PHONE, 'fun2');
    await q.goto(`${url}/join.html?code=${code}&test=1&nocam=1`);
    await q.click('#fun-name');
    const picked = await q.inputValue('#name');
    assert.ok(picked.length > 3);
    await q.click('#name-next');
    await q.click('#go');
    await q.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
    assert.equal(await q.textContent('#who'), picked);
    await q.close();

    const r = await join(code, { name: 'Tara T' });
    assert.equal(await r.textContent('.who-text small'), 'You');
    assert.equal(await r.textContent('#who'), 'Tara T');
    assert.equal(await r.textContent('#avatar'), 'TT');
    await host.waitForFunction(() => [...document.querySelectorAll('.lrow .name')].some((e) => e.textContent === 'Tara T'), null, { timeout: 8000 });
    await r.close();
  });

  await step('the framing guide stays amber for a cut-off body, then turns green and counts accurately', async () => {
    const h = await startHost(DESKTOP, 'class', 'framing host');
    const p = await join(h.code, { name: 'Framer', cm: 130 });
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing');
    await feed(p, cutOff(walk({ seconds: 1.5, step: 0.55, cadence: 1.9, pxPerM: 150, x0: 20 })));
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing');
    assert.equal(await p.getAttribute('#frame-panel', 'data-state'), 'warn');
    assert.equal(await p.locator('#chk-head.ok').count(), 1);
    assert.equal(await p.locator('#chk-hips.ok').count(), 1);
    assert.equal(await p.locator('#chk-feet.ok').count(), 0, 'feet stay unchecked');
    assert.match((await p.textContent('#frame-msg'))!, /feet/);
    const info = await p.evaluate(() => (window as any).__kmwalk.info);
    assert.equal(info.framed, false);
    assert.equal(await p.evaluate(() => (window as any).__kmwalk.reading.steps), 0);
    await h.page.waitForFunction(() => /Step back/.test(document.querySelector('.lrow .hint')?.textContent ?? ''), null, { timeout: 6000 });
    assert.equal(await h.page.locator('.lrow [data-k=steps]').textContent(), '0');
    await shot(p, { path: `${SHOTS}/player-framing-amber-390x844.png` });

    const seconds = 10, st = 0.55, cad = 1.9;
    const full = walk({ seconds, step: st, cadence: cad, pxPerM: 150, x0: 20, noiseMetres: 0.008, seed: 11, t0: 5000 });
    await feed(p, full.slice(0, 12));
    assert.equal(await p.getAttribute('#frame-panel', 'data-state'), 'good');
    assert.equal(await p.locator('#chk-feet.ok').count(), 1);
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing', 'still holding');
    await shot(p, { path: `${SHOTS}/player-framing-green-390x844.png` });
    await feed(p, full.slice(12));
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'live');
    const r = await p.evaluate(() => ({ ...(window as any).__kmwalk.reading }));
    near(r.steps, seconds * cad, 0.1);
    near(r.distance, seconds * cad * st, 0.12);
    near(r.step, st, 0.1);
    await p.waitForFunction(() => Number(document.getElementById('t-steps')!.textContent) >= 10, null, { timeout: 3000 });
    await h.page.waitForFunction((n) => Number(document.querySelector('.lrow [data-k=steps]')!.textContent) >= n, Math.floor(seconds * cad * 0.9), { timeout: 6000 });
    await p.waitForTimeout(500);
    await shot(p, { path: `${SHOTS}/player-live-390x844.png` });
    await p.setViewportSize(DESKTOP);
    await p.waitForTimeout(400);
    assert.equal(await noHScroll(p), true);
    await shot(p, { path: `${SHOTS}/player-live-1280x800.png` });
    await p.setViewportSize(PHONE);
    assert.equal(await noHScroll(p), true);
    await feed(p, cutOff(walk({ seconds: 1, step: 0.5, cadence: 1.8, w: 640, h: 480, t0: 30000 })));
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'live');
    assert.equal(await p.isVisible('#hint'), true);
    await p.close();
    await h.page.close();
  });

  await step('motion mode can be chosen and reaches live with counted steps', async () => {
    const h = await startHost(DESKTOP, 'class', 'motion host');
    const p = await join(h.code, { name: 'Mo', mode: 'motion', extra: '&nocam=1', init: MOTION_STUB });
    assert.equal(await p.getAttribute('#play', 'data-stage'), 'live');
    assert.equal(await p.isVisible('#cam-col'), false, 'no camera panel in motion mode');
    assert.equal(await p.isVisible('#motion-note'), true);
    await p.evaluate(() => (window as any).__shake(1.9, 6));
    await p.waitForFunction(() => Number(document.getElementById('t-steps')!.textContent) >= 5, null, { timeout: 5000 });
    await h.page.waitForFunction(() => Number(document.querySelector('.lrow [data-k=steps]')!.textContent) >= 5, null, { timeout: 6000 });
    assert.equal(await noHScroll(p), true);
    await shot(p, { path: `${SHOTS}/player-motion-390x844.png` });
    await p.close();
    await h.page.close();
  });

  // ---------- teams ----------
  await step('teams merge case-insensitively, count members and sum distances; no team is not a team', async () => {
    const h = await startHost(DESKTOP, 'team', 'team host');
    assert.equal(await h.page.isVisible('#teams'), false, 'hidden before anyone has a team');
    const walkOf = (seed: number, sec = 4) => walk({ seconds: sec, step: 0.5, cadence: 2, noiseMetres: 0.008, seed });
    const a = await join(h.code, { name: 'Priya', team: 'Manila' });
    const b = await join(h.code, { name: 'Ana', team: 'manila ' });
    const c = await join(h.code, { name: 'Ben', team: 'Cebu' });
    const d = await join(h.code, { name: 'Solo' });
    assert.equal(await a.isVisible('#team-chip'), true);
    assert.equal(await a.textContent('#team-chip'), 'Manila');
    assert.equal(await d.isVisible('#team-chip'), false);
    await feed(a, walkOf(1, 6)); await feed(b, walkOf(2, 5)); await feed(c, walkOf(3, 4)); await feed(d, walkOf(4, 4));
    await h.page.waitForFunction(() => [...document.querySelectorAll('.lrow [data-k=steps]')].every((e) => Number(e.textContent) >= 4), null, { timeout: 10000 });
    await h.page.waitForTimeout(500);
    assert.equal(await h.page.isVisible('#teams'), true);
    assert.equal(await h.page.locator('#team-rows .trow').count(), 2);
    const rows = await h.page.$$eval('#team-rows .trow', (els) => els.map((e) => ({ name: e.querySelector('.tname span')!.textContent!, members: e.querySelector('small')!.textContent!, dist: e.querySelector('.tdist')!.textContent! })));
    const byName = Object.fromEntries(rows.map((r) => [r.name, r]));
    assert.deepEqual(Object.keys(byName).sort(), ['Cebu', 'Manila']);
    assert.equal(byName.Manila.members, '2 people');
    assert.equal(byName.Cebu.members, '1 person');
    const dist = Object.fromEntries(await h.page.$$eval('.lrow', (els) => els.map((e) => [e.querySelector('.name')!.textContent!, e.querySelector('[data-k=dist]')!.textContent!])));
    assert.ok(Math.abs(metres(byName.Manila.dist) - (metres(dist.Priya) + metres(dist.Ana))) <= 2, `${byName.Manila.dist} vs ${dist.Priya} + ${dist.Ana}`);
    assert.ok(Math.abs(metres(byName.Cebu.dist) - metres(dist.Ben)) <= 1);
    assert.equal(rows[0].name, 'Manila', 'ranked by distance');
    const chips = Object.fromEntries(await h.page.$$eval('.lrow', (els) => els.map((e) => [e.querySelector('.name')!.textContent!, e.querySelector<HTMLElement>('.chip')!.hidden ? '' : e.querySelector('.chip')!.textContent!])));
    assert.deepEqual(chips, { Priya: 'Manila', Ana: 'Manila', Ben: 'Cebu', Solo: '' });
    assert.equal(await h.page.textContent('#total-label'), 'Team total');
    await shot(h.page, { path: `${SHOTS}/host-teams-1280x800.png` });
    for (const p of [a, b, c, d]) await p.close();
    await h.page.close();
  });

  await step('the team link prefill puts the team in the field and on the host', async () => {
    const h = await startHost(DESKTOP, 'team', 'prefill host');
    const p = await mkpage(PHONE, 'prefill');
    await p.goto(`${url}/join.html?code=${h.code}&test=1&nocam=1&team=Zed%20Crew`);
    assert.equal(await p.inputValue('#team'), 'Zed Crew');
    await p.fill('#name', 'Zoe');
    await p.click('#name-next');
    await p.click('#go');
    await p.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
    assert.equal(await p.textContent('#team-chip'), 'Zed Crew');
    await h.page.waitForFunction(() => [...document.querySelectorAll('.lrow .chip')].some((e) => e.textContent === 'Zed Crew'), null, { timeout: 8000 });
    await p.close();
    await h.page.close();
  });

  await step('an old client with no team param works, and a host with no teams hides the teams panel', async () => {
    const h = await startHost(DESKTOP, 'class', 'old client host');
    const old = await rawPlayer(h.code, 'Old Otter');
    assert.equal(old.welcome.team, null);
    old.set({ steps: 12, dist: 6.5, speed: 1.1 });
    await h.page.waitForFunction(() => [...document.querySelectorAll('.lrow')].some((e) => e.querySelector('.name')!.textContent === 'Old Otter' && e.querySelector('[data-k=steps]')!.textContent === '12'), null, { timeout: 8000 });
    assert.equal(await h.page.isVisible('#teams'), false);
    assert.equal(await h.page.locator('.lrow .chip:not([hidden])').count(), 0);
    await h.page.close();
  });

  await step('a roster with no team field at all (older relay) does not break the host', async () => {
    const p = await mkpage(DESKTOP, 'no team field');
    await p.routeWebSocket(/\/stream\?role=host/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((m) => server.send(m));
      server.onMessage((m) => {
        try { const j = JSON.parse(String(m)); if (j.type === 'roster') for (const r of j.players) delete r.team; ws.send(JSON.stringify(j)); } catch { ws.send(m); }
      });
    });
    await p.goto(url + '/');
    await p.click('#start-team');
    await p.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
    const c = (await p.textContent('#code'))!;
    const w = await join(c, { name: 'Wren', team: 'Manila' });
    await feed(w, walk({ seconds: 3, step: 0.5, cadence: 2, seed: 5 }));
    await p.waitForFunction(() => document.querySelectorAll('.lrow').length === 1 && Number(document.querySelector('.lrow [data-k=steps]')!.textContent) >= 3, null, { timeout: 8000 });
    assert.equal(await p.isVisible('#teams'), false);
    await w.close();
    await p.close();
  });

  // ---------- ten players ----------
  await step('ten players (real pages and raw sockets, three teams) fit the host at 1280x800 and 390x844', async () => {
    const h = await startHost(DESKTOP, 'team', 'ten host');
    const names = ['Priya Nair', 'Ana Cruz', 'Ben Ortiz', 'Chen Wei', 'Dev Patel', 'Eli Santos', 'Fay Reyes', 'Gita Rao', 'Hugo Lim', 'Isha Das'];
    const teams = ['Manila', 'manila', 'Cebu', 'Cebu', 'Pune', 'Pune', 'Manila', '', 'Cebu', 'Manila'];
    const pages: Page[] = [];
    for (let i = 0; i < 5; i++) pages.push(await join(h.code, { name: names[i], team: teams[i] || undefined }));
    const raws = [];
    for (let i = 5; i < 10; i++) raws.push(await rawPlayer(h.code, names[i], teams[i] || undefined));
    for (let i = 0; i < 5; i++) await feed(pages[i], walk({ seconds: 3 + i, step: 0.5, cadence: 2, noiseMetres: 0.008, seed: 20 + i }));
    raws.forEach((r, i) => r.set({ steps: 100 + i * 150, dist: 60 + i * 130, speed: 0.8 + i * 0.3 }));
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow').length === 10 && [...document.querySelectorAll('.lrow [data-k=steps]')].every((e) => Number(e.textContent) > 0), null, { timeout: 12000 });
    await h.page.waitForTimeout(800);
    const check = async (tag: string, vp: { width: number; height: number }, fitsHeight: boolean) => {
      await h.page.setViewportSize(vp);
      await h.page.waitForTimeout(500);
      assert.equal(await noHScroll(h.page), true, `${tag}: no horizontal overflow`);
      if (fitsHeight) assert.equal(await noVScroll(h.page), true, `${tag}: no page scroll`);
      const boxes = await h.page.$$eval('.lrow', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, h: r.height }; }));
      assert.equal(boxes.length, 10);
      for (const b of boxes) {
        assert.ok(b.right <= vp.width + 1 && b.left >= -1, `${tag}: row inside width ${JSON.stringify(b)}`);
        if (fitsHeight) assert.ok(b.bottom <= vp.height + 1, `${tag}: row inside height ${JSON.stringify(b)}`);
      }
      const visible = await h.page.$$eval('.lrow', (els) => els.map((e) => (e as HTMLElement).offsetParent !== null && e.getBoundingClientRect().height > 20));
      assert.ok(visible.every(Boolean), `${tag}: every row visible`);
    };
    await check('1280x800', DESKTOP, true);
    const rows = await h.page.$$eval('.lrow', (els) => els.map((e) => ({ rank: e.querySelector('.rank')!.textContent!, dist: e.querySelector('[data-k=dist]')!.textContent! })));
    assert.deepEqual(rows.map((r) => r.rank), Array.from({ length: 10 }, (_, i) => String(i + 1)));
    const ds = rows.map((r) => metres(r.dist));
    for (let i = 1; i < ds.length; i++) assert.ok(ds[i - 1] >= ds[i], `ranked by distance: ${ds}`);
    assert.equal(await h.page.locator('#team-rows .trow').count(), 3);
    const trows = await h.page.$$eval('#team-rows .trow', (els) => els.map((e) => ({ name: e.querySelector('.tname span')!.textContent!, members: e.querySelector('small')!.textContent! })));
    const counts = Object.fromEntries(trows.map((t) => [t.name, t.members]));
    assert.deepEqual(counts, { Manila: '4 people', Cebu: '3 people', Pune: '2 people' });
    await shot(h.page, { path: `${SHOTS}/host-live-10-1280x800.png` });
    await check('390x844', PHONE, false);
    await shot(h.page, { path: `${SHOTS}/host-live-10-390x844.png` });
    await shot(h.page, { path: `${SHOTS}/host-live-10-390x844-full.png`, fullPage: true });
    await h.page.setViewportSize(DESKTOP);
    for (const p of pages) await p.close();
    await h.page.close();
  });

  await step('the host start screen, lobby and live view fit a phone with no sideways scroll', async () => {
    const p = await mkpage(PHONE, 'phone host');
    await p.goto(url + '/');
    await p.waitForSelector('#start-class', { state: 'visible' });
    assert.equal(await noHScroll(p), true, 'start');
    await shot(p, { path: `${SHOTS}/host-start-390x844.png` });
    await p.click('#start-class');
    await p.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
    const c = (await p.textContent('#code'))!;
    assert.equal(await noHScroll(p), true, 'lobby');
    await shot(p, { path: `${SHOTS}/host-lobby-390x844.png` });
    const raw = await rawPlayer(c, 'Phone Pat', 'Manila');
    raw.set({ steps: 30, dist: 15, speed: 1 });
    await p.waitForFunction(() => document.querySelectorAll('.lrow').length === 1 && document.body.dataset.view === 'live', null, { timeout: 8000 });
    assert.equal(await noHScroll(p), true, 'live');
    await p.close();
  });

  // ---------- samples ----------
  const sampleSum = (h: Page) => h.$$eval('.lrow [data-k=steps]', (els) => els.reduce((a, e) => a + Number(e.textContent), 0));

  await step('a sample class runs on the host, ends in a report, and exits cleanly', async () => {
    const h = await mkpage(DESKTOP, 'sample host');
    const traffic = relayTraffic(h);
    const frames: string[] = [];
    h.on('websocket', (ws) => ws.on('framesent', (f) => frames.push(String(f.payload))));
    await h.goto(url + '/?samplespeed=10');
    await h.waitForSelector('#sample-start', { state: 'visible' });
    await h.click('#sample-start');
    assert.equal(await h.isVisible('#sample-banner'), true);
    assert.match((await h.textContent('#sample-banner'))!, /Sample class/);
    await h.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
    assert.equal(await h.isVisible('#joinbox'), false);
    await h.waitForFunction(() => [...document.querySelectorAll('.lrow [data-k=steps]')].every((e) => Number(e.textContent) > 5), null, { timeout: 8000 });
    const a = await sampleSum(h);
    const w1 = await h.$eval('#fill', (e) => parseFloat((e as HTMLElement).style.width));
    await h.waitForTimeout(1200);
    assert.ok((await sampleSum(h)) > a);
    assert.ok((await h.$eval('#fill', (e) => parseFloat((e as HTMLElement).style.width))) > w1);
    const speeds = await h.$$eval('.lrow [data-k=speed]', (els) => new Set(els.map((e) => e.textContent)).size);
    assert.ok(speeds >= 4, `speeds should differ, got ${speeds}`);
    await h.waitForFunction(() => /0\.25 m/.test(document.getElementById('say')!.textContent!), null, { timeout: 8000 });
    await h.waitForFunction(() => !document.getElementById('said')!.hidden && /4000/.test(document.getElementById('said')!.textContent!), null, { timeout: 8000 });
    await shot(h, { path: `${SHOTS}/host-sample-mid-1280x800.png` });
    await h.waitForFunction(() => !document.getElementById('report')!.hidden, null, { timeout: 20000 });
    assert.match((await h.textContent('#report-headline'))!, /whole kilometre in/);
    assert.equal(await h.locator('#report-table tr').count(), 9);
    assert.match((await h.textContent('#report-facts'))!, /lengths of this 12 m room/);
    assert.match((await h.textContent('#say'))!, /How long would 1 km take/);
    assert.ok(num(await h.textContent('#total-num')) >= 1000);
    await shot(h, { path: `${SHOTS}/host-sample-report-1280x800.png` });
    assert.deepEqual(traffic, { requests: [], sockets: 0 }, 'no relay traffic at all in sample mode');
    assert.ok(frames.every((f) => /"type":"ping"/.test(f)));
    await h.click('#report-close');
    await h.click('#sample-exit');
    assert.equal(await h.isVisible('#sample-banner'), false);
    assert.equal(await h.locator('.lrow').count(), 0);
    assert.equal(await h.isVisible('#start-class'), true);
    assert.equal(await h.isVisible('#sample-start'), true);
    assert.match((await h.textContent('#say'))!, /Walk five steps/);
    await h.close();
  });

  await step('a sample class never mixes with a real room', async () => {
    const h = await startHost(DESKTOP, 'class', 'mixed host');
    const p = await join(h.code, { name: 'Real Rae' });
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow').length === 1, null, { timeout: 10000 });
    await h.page.click('#sample-start');
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
    assert.equal(await h.page.locator('.lrow .name', { hasText: 'Real Rae' }).count(), 0);
    await h.page.click('#sample-exit');
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow').length === 1, null, { timeout: 5000 });
    assert.equal(await h.page.locator('.lrow .name').textContent(), 'Real Rae');
    assert.equal(await h.page.textContent('#conn'), 'Live');
    await p.close();
    await h.page.close();
  });

  await step('the sample link runs a whole class with no relay traffic at all', async () => {
    const h = await mkpage(DESKTOP, 'deep link host');
    const traffic = relayTraffic(h);
    await h.goto(url + '/?sample=1&samplespeed=30');
    await h.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
    await h.waitForFunction(() => !document.getElementById('report')!.hidden, null, { timeout: 15000 });
    assert.deepEqual(traffic, { requests: [], sockets: 0 });
    await h.close();
  });

  await step('the sample walk feeds the real measuring code with no network', async () => {
    const p = await mkpage(PHONE, 'sample walker');
    const traffic = relayTraffic(p);
    await p.goto(`${url}/join.html`);
    assert.equal(await p.isVisible('#sample-walk'), true);
    await p.click('#sample-walk');
    await p.waitForFunction(() => Number(document.getElementById('t-steps')!.textContent) >= 8, null, { timeout: 20000 });
    await p.waitForFunction(() => { const c = document.getElementById('overlay') as HTMLCanvasElement; return c.width > 0 && c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 3 && v > 0); }, null, { timeout: 10000 });
    await shot(p, { path: `${SHOTS}/sample-walk-390x844.png` });
    const read = () => p.evaluate(() => ({ steps: Number(document.getElementById('t-steps')!.textContent), step: parseFloat(document.getElementById('t-step')!.textContent!), dist: parseFloat(document.getElementById('t-dist')!.textContent!) }));
    const a = await read();
    near(a.step, 0.546, 0.15);
    await p.waitForTimeout(2500);
    const b = await read();
    assert.ok(b.steps > a.steps && b.dist >= a.dist, JSON.stringify({ a, b }));
    assert.equal(await p.isVisible('#video'), false);
    assert.match((await p.textContent('#sample-tag'))!, /Sample walk/);
    assert.equal(await noHScroll(p), true);
    assert.deepEqual(traffic, { requests: [], sockets: 0 });
    await p.close();
  });

  await step('sample student profile leads into the class and then the report, with no relay traffic', async () => {
    const h = await mkpage(DESKTOP, 'profile host');
    const traffic = relayTraffic(h);
    const frames: string[] = [];
    h.on('websocket', (ws) => ws.on('framesent', (f) => frames.push(String(f.payload))));
    await h.goto(url + '/?samplespeed=30');
    await h.waitForSelector('#sample-student', { state: 'visible' });
    await h.click('#sample-student');
    assert.equal(await h.isVisible('#profile'), true);
    assert.equal(await h.textContent('#profile-name'), 'Pebble');
    assert.match((await h.textContent('#profile-joined'))!, /^Joined \d+ [A-Z][a-z]{2}$/);
    assert.equal(await h.textContent('#profile-note'), "Pebble's pace improved by 2 min per km in 3 weeks.");
    assert.match((await h.textContent('#profile-totals'))!, /km\s*walked.*6\s*sessions.*steps/);
    assert.match((await h.textContent('#profile-records'))!, /longest walk.*best time for 1 km.*longest step/);
    assert.match((await h.textContent('#profile-spk'))!, /steps per km now, \d+ fewer/);
    assert.equal(await h.locator('#profile-chart .bar-col').count(), 6);
    assert.equal(await h.locator('#profile-milestones li').count(), 3);
    assert.equal(await h.locator('#profile-milestones li.yes').count(), 3);
    assert.ok(await h.locator('#profile-answers .bad').count() >= 1 && await h.locator('#profile-answers .good').count() >= 1);
    assert.match((await h.textContent('#profile-banner'))!, /Sample student/);
    assert.equal(await h.isVisible('#profile-exit'), true);
    await shot(h, { path: `${SHOTS}/profile-1280x800.png` });

    await h.click('#profile-class');
    assert.equal(await h.isVisible('#profile'), false);
    assert.equal(await h.isVisible('#sample-banner'), true);
    await h.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
    await h.waitForFunction(() => !document.getElementById('report')!.hidden, null, { timeout: 15000 });
    assert.match((await h.textContent('#report-weeks'))!, /Class over 3 weeks/);
    assert.equal(await h.locator('#report-weeks .bar-col').count(), 6);
    assert.match((await h.textContent('#weeks-text'))!, /Pebble improved most, 2 min faster per km/);
    await shot(h, { path: `${SHOTS}/class-report-sample-1280x800.png` });
    await h.click('#report-table tr[data-name="Mango"]');
    assert.equal(await h.textContent('#profile-name'), 'Mango');
    assert.equal(await h.isVisible('#profile-class'), false);
    assert.match((await h.textContent('#profile-banner'))!, /Sample class/);
    await h.click('#profile-close');
    assert.equal(await h.isVisible('#report'), true);
    assert.deepEqual(traffic.requests, [], 'no relay requests in sample mode');
    assert.equal(traffic.sockets, 0);
    assert.ok(frames.every((f) => /"type":"ping"/.test(f)));
    await h.click('#report-close');
    await h.click('#sample-exit');
    assert.equal(await h.isVisible('#sample-banner'), false);
    await h.close();
  });

  await step('a student row opens that student\'s profile and closes again', async () => {
    const h = await mkpage(DESKTOP, 'row host');
    const traffic = relayTraffic(h);
    await h.goto(url + '/?sample=1&samplespeed=3');
    await h.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
    await h.click('.lrow[data-id="sample-3"]');
    assert.equal(await h.textContent('#profile-name'), 'Biscuit');
    assert.match(await h.textContent('#profile-note') ?? '', /^Biscuit's pace improved by 0\.6 min per km in 3 weeks\.$/);
    assert.equal(await h.locator('#profile-milestones li.no').count(), 1);
    assert.match((await h.textContent('#profile-milestones li.no'))!, /First full kilometre.*not yet/);
    await h.click('#profile-close');
    assert.equal(await h.isVisible('#profile'), false);
    await h.focus('.lrow[data-id="sample-1"]');
    await h.keyboard.press('Enter');
    assert.equal(await h.textContent('#profile-name'), 'Pip');
    await h.click('#profile-exit');
    assert.equal(await h.isVisible('#sample-banner'), false);
    assert.equal(traffic.sockets, 0);
    await h.close();
  });

  await step('the profile link and the team sample employee make no relay traffic', async () => {
    const h = await mkpage(DESKTOP, 'profile link host');
    const traffic = relayTraffic(h);
    await h.goto(url + '/?profile=1');
    assert.equal(await h.textContent('#profile-name'), 'Pebble');
    await h.close();
    assert.deepEqual(traffic, { requests: [], sockets: 0 });

    const t = await startHost(DESKTOP, 'team', 'team host 2');
    assert.equal(await t.page.isVisible('#sample-teammate'), true);
    const seen = relayTraffic(t.page);
    await t.page.click('#sample-teammate');
    assert.equal(await t.page.textContent('#profile-name'), 'Asha');
    assert.equal(await t.page.textContent('#profile-streak'), '5');
    assert.equal(await t.page.locator('#profile-weeks .bar-col').count(), 6);
    assert.match((await t.page.textContent('#profile-note'))!, /^Asha has walked 5 weeks in a row/);
    assert.equal(await t.page.isVisible('#profile-class'), false);
    await shot(t.page, { path: `${SHOTS}/teammate-1280x800.png` });
    await t.page.click('#profile-close');
    assert.deepEqual(seen.requests, []);
    await t.page.close();

    const c = await startHost(DESKTOP, 'class', 'class host 2');
    assert.equal(await c.page.isVisible('#sample-teammate'), false, 'teammate sample is team mode only');
    await c.page.close();
  });

  await step('the profile fits a phone width', async () => {
    const h = await mkpage(PHONE, 'phone profile');
    await h.goto(url + '/?profile=1');
    assert.equal(await h.textContent('#profile-name'), 'Pebble');
    assert.ok(await h.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1 && document.querySelector('#profile .report-card')!.scrollWidth <= document.querySelector('#profile .report-card')!.clientWidth + 1), 'no sideways scroll');
    await shot(h, { path: `${SHOTS}/profile-390x844.png` });
    await h.close();
  });

  // ---------- edge inputs and recovery ----------
  await step('room codes are forgiven (lowercase, spaces, dashes) and bad codes are refused kindly', async () => {
    const h = await startHost(DESKTOP, 'class', 'code host');
    const messy = h.code.slice(0, 2).toLowerCase() + ' - ' + h.code.slice(2).toLowerCase();
    const p = await mkpage(PHONE, 'messy code');
    await p.goto(`${url}/join.html?test=1&nocam=1`);
    await p.locator('#code-in').pressSequentially(messy);
    assert.equal(await p.inputValue('#code-in'), h.code);
    await p.keyboard.press('Enter');
    await p.waitForSelector('#name', { state: 'visible', timeout: 8000 });
    assert.match((await p.textContent('#code-line'))!, new RegExp(h.code));
    await p.close();

    const q = await mkpage(PHONE, 'bad code');
    await q.goto(`${url}/join.html?test=1&nocam=1`);
    for (const bad of ['', 'AB', 'O0I1L']) {
      await q.fill('#code-in', bad);
      await q.keyboard.press('Enter');
      assert.equal(await q.isVisible('#name'), false, `"${bad}" must not pass`);
      assert.match((await q.textContent('#code-err'))!, /does not look right/);
    }
    await q.close();

    const pa = await mkpage(PHONE, 'pasted code');
    await pa.goto(`${url}/join.html?test=1&nocam=1`);
    await pa.fill('#code-in', ' ' + h.code.slice(0, 2).toLowerCase() + ' - ' + h.code.slice(2).toLowerCase() + ' ');
    assert.equal(await pa.inputValue('#code-in'), h.code, 'pasted messy code is normalised');
    await pa.keyboard.press('Enter');
    await pa.waitForSelector('#name', { state: 'visible', timeout: 8000 });
    await pa.close();

    const nf = await mkpage(PHONE, 'not found');
    await nf.goto(`${url}/join.html?test=1&nocam=1`);
    await nf.fill('#code-in', 'ABCDE');
    await nf.keyboard.press('Enter');
    await nf.waitForFunction(() => /No walk found with code ABCDE/.test(document.getElementById('code-err')!.textContent!), null, { timeout: 8000 });
    assert.equal(await nf.isVisible('#name'), false);
    assert.equal(await nf.isVisible('#code-in'), true, 'code field stays editable');
    assert.equal(await nf.isVisible('#over'), false, 'not the ended screen');
    await nf.fill('#code-in', h.code);
    assert.equal(await nf.textContent('#code-err'), '', 'error clears on edit');
    await nf.keyboard.press('Enter');
    await nf.waitForSelector('#name', { state: 'visible', timeout: 8000 });
    await nf.close();

    const nl = await mkpage(PHONE, 'not found link');
    await nl.goto(`${url}/join.html?code=ABCDE&test=1&nocam=1`);
    await nl.waitForFunction(() => /No walk found with code ABCDE/.test(document.getElementById('code-err')!.textContent!), null, { timeout: 8000 });
    assert.equal(await nl.isVisible('#code-in'), true);
    assert.equal(await nl.inputValue('#code-in'), 'ABCDE');
    assert.equal(await nl.isVisible('#over'), false);
    await nl.close();

    const u = await mkpage(PHONE, 'url code');
    await u.goto(`${url}/join.html?code=${h.code.toLowerCase()}&test=1&nocam=1`);
    assert.equal(await u.isVisible('#name'), true, 'lowercase code in the link skips the code step');
    await u.close();
    await h.page.close();
  });

  await step('long, emoji and HTML names are cut, escaped and shown safely on both screens', async () => {
    const h = await startHost(DESKTOP, 'team', 'names host');
    const long = 'Bartholomew Montgomery Fitzgerald';
    const longTeam = 'The Extremely Long Team Name';
    const a = await join(h.code, { name: long, team: longTeam });
    const b = await join(h.code, { name: '<b>x</b>', team: '<i>t</i>' });
    const c = await join(h.code, { name: '\u{1F98A} Fox' });
    assert.equal((await a.textContent('#who'))!.length <= 18, true);
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow').length === 3, null, { timeout: 8000 });
    const rows = await h.page.$$eval('.lrow', (els) => els.map((e) => ({ name: e.querySelector('.name')!.textContent!, html: e.querySelector('.name')!.innerHTML, av: e.querySelector('.av')!.textContent!, chip: e.querySelector('.chip')!.textContent! })));
    assert.ok(rows[0].name.length <= 18 && rows[0].name.startsWith('Bartholomew'), rows[0].name);
    assert.ok(rows[0].chip.length <= 18 && rows[0].chip.length > 0);
    assert.ok(!/<b>/.test(rows[1].html) && !rows[1].name.includes('<'), rows[1].html);
    assert.ok(!(await h.page.$('.lrow .name b, .lrow .chip i')), 'no injected elements');
    assert.ok(!/[\ud800-\udfff]/.test(rows[2].av.replace(/[\ud800-\udbff][\udc00-\udfff]/g, '')), `avatar must not hold a broken emoji half: ${JSON.stringify(rows[2].av)}`);
    assert.ok(!/[\ud800-\udfff]/.test((await c.textContent('#avatar'))!.replace(/[\ud800-\udbff][\udc00-\udfff]/g, '')), 'player avatar not a broken emoji half');
    await shot(h.page, { path: `${SHOTS}/host-odd-names-1280x800.png` });
    for (const p of [a, b, c]) await p.close();
    await h.page.close();
  });

  await step('a player reload resumes the same person with the same name and team', async () => {
    const h = await startHost(DESKTOP, 'team', 'resume host');
    const p = await join(h.code, { name: 'Remy', team: 'Cebu' });
    await feed(p, walk({ seconds: 3, step: 0.5, cadence: 2, seed: 9 }));
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow').length === 1, null, { timeout: 8000 });
    await p.reload();
    await p.waitForSelector('#go', { state: 'visible', timeout: 8000 });
    assert.match((await p.textContent('#rejoin'))!, /Tap Start to rejoin/);
    await p.click('#go');
    await p.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
    await h.page.waitForTimeout(800);
    assert.equal(await h.page.locator('.lrow').count(), 1, 'same person, no duplicate row');
    assert.equal(await p.textContent('#who'), 'Remy');
    assert.equal(await p.textContent('#team-chip'), 'Cebu');
    await p.close();
    await h.page.close();
  });

  await step('a host reload mid-walk keeps the room and the players come back with their numbers', async () => {
    const h = await startHost(DESKTOP, 'class', 'reload host');
    const p = await join(h.code, { name: 'Rhea' });
    await feed(p, walk({ seconds: 4, step: 0.5, cadence: 2, seed: 4 }));
    await h.page.waitForFunction(() => Number(document.querySelector('.lrow [data-k=steps]')?.textContent) >= 4, null, { timeout: 8000 });
    await h.page.reload();
    await h.page.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
    assert.equal(await h.page.textContent('#code'), h.code);
    await h.page.waitForFunction(() => Number(document.querySelector('.lrow [data-k=steps]')?.textContent) >= 4, null, { timeout: 8000 });
    assert.equal(await h.page.locator('.lrow').count(), 1);
    assert.equal(await h.page.isVisible('#total-num'), true, 'goes straight back to the live board');
    await p.close();
    await h.page.close();
  });

  await step('when the relay goes away the host and player say reconnecting, not a crash', async () => {
    const second = await startServer();
    extraProcs.push(second.proc);
    const h = await startHost(DESKTOP, 'class', 'relay host', second.url);
    const p = await join(h.code, { name: 'Ren', base: second.url });
    second.proc.kill('SIGTERM');
    await h.page.waitForFunction(() => /Reconnecting|ended/i.test(document.getElementById('conn')!.textContent!), null, { timeout: 15000 });
    await p.waitForFunction(() => /Reconnecting/.test(document.getElementById('link-text')!.textContent!), null, { timeout: 15000 });
    await h.page.close();
    await p.close();
  });

  await step('an ended room shows the player an ended screen with a way back', async () => {
    const eh = await startHost(DESKTOP, 'class', 'ended host');
    const p = await mkpage(PHONE, 'ended', `window.WebSocket = class { constructor(){ setTimeout(()=>{ this.readyState=1; this.onopen&&this.onopen(); this.onmessage&&this.onmessage({data:JSON.stringify({v:1,type:'welcome',id:'1',name:'Ana',team:null,color:'#ff4d6d',resume:'k',host:true})}); setTimeout(()=>{ this.readyState=3; this.onclose&&this.onclose({code:4001}); }, 300); }, 50); } send(){} close(){} };`);
    await p.goto(`${url}/join.html?code=${eh.code}&test=1&nocam=1`);
    await p.fill('#name', 'Ana'); await p.click('#name-next'); await p.click('#go');
    await p.waitForFunction(() => !document.getElementById('over')!.hidden, null, { timeout: 5000 });
    assert.equal(await p.isVisible('#again'), true);
    assert.equal(await p.isVisible('#play'), false);
    assert.equal(await noHScroll(p), true);
    await p.close();
    await eh.page.close();
  });

  // ---------- back navigation ----------
  const NAV = process.env.NAV_SHOT_DIR || `${SHOTS}/nav`;
  mkdirSync(NAV, { recursive: true });
  const navRows: string[] = [];
  const nshot = async (p: Page, name: string) => { await p.waitForTimeout(500); await p.screenshot({ path: `${NAV}/${name}.png` }); };
  const settle = (p: Page, ms = 300) => p.waitForTimeout(ms);
  const goBack = async (p: Page) => { await p.goBack(); await settle(p); };
  const goForward = async (p: Page) => { await p.goForward(); await settle(p); };
  const histLen = (p: Page) => p.evaluate(() => history.length);
  const inView = (p: Page, sel: string) => p.evaluate((s) => {
    const e = document.querySelector(s) as HTMLElement | null;
    if (!e) return false;
    const r = e.getBoundingClientRect();
    if (r.width < 8 || r.height < 8 || r.left < -1 || r.top < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1) return false;
    const t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!t && (e === t || e.contains(t) || t.contains(e));
  }, sel);
  const pstep = (p: Page) => p.evaluate(() => {
    for (const id of ['code', 'name', 'mode']) if (!(document.getElementById('s-' + id) as HTMLElement).hidden) return id;
    if (!document.getElementById('over')!.hidden) return 'over';
    return !document.getElementById('play')!.hidden ? 'play' : 'none';
  });
  const hostScreen = (p: Page) => p.evaluate(() => document.body.dataset.view);
  const navStep = async (vpTag: string, screen: string, how: { control: string; back: string; reload: string }, fn: () => Promise<void>) => {
    const before = failures;
    await step(`[${vpTag}] nav: ${screen}`, fn);
    navRows.push(`| ${vpTag} | ${screen} | ${how.control} | ${how.back} | ${how.reload} | ${failures === before ? 'PASS' : 'FAIL'} |`);
  };
  const fullWalk = (t0 = 0) => walk({ seconds: 10, step: 0.55, cadence: 1.9, pxPerM: 150, x0: 20, noiseMetres: 0.008, seed: 11, t0 });
  const hist = (p: Page) => p.evaluate(() => ({ km: history.state?.km, ov: history.state?.ov, d: history.state?.d }));
  const REC = `(() => { const g = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices); window.__streams = []; navigator.mediaDevices.getUserMedia = async (c) => { const s = await g(c); window.__streams.push(s); return s; }; })();`;
  const WS_ENDED = `window.WebSocket = class { constructor(){ setTimeout(()=>{ this.readyState=1; this.onopen&&this.onopen(); this.onmessage&&this.onmessage({data:JSON.stringify({v:1,type:'welcome',id:'1',name:'Ana',team:null,color:'#ff4d6d',resume:'k',host:true})}); setTimeout(()=>{ this.readyState=3; this.onclose&&this.onclose({code:4001}); }, 300); }, 50); } send(){} close(){} };`;

  for (const [vp, tag] of [[PHONE, '390'], [DESKTOP, '1280']] as const) {
    // ----- player steps -----
    await navStep(tag, 'player code, name, mode steps', { control: '#back (name, mode)', back: 'one step back, forward harmless', reload: 'stays on the same step' }, async () => {
      const h = await startHost(DESKTOP, 'class', 'nav host');
      const p = await mkpage(vp, 'nav steps');
      await p.goto(`${url}/join.html?test=1&nocam=1`);
      assert.equal(await pstep(p), 'code');
      assert.equal(await p.isVisible('#back'), false, 'no back on the very first screen');
      await p.fill('#code-in', h.code);
      await p.keyboard.press('Enter');
      await p.waitForSelector('#name', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(p), 'name');
      assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'H1', 'focus moves to the heading');
      assert.equal(await inView(p, '#back'), true, 'name back visible');
      await nshot(p, `player-name-back-${tag}`);
      await p.click('#name-next');
      assert.equal(await pstep(p), 'mode');
      assert.equal(await inView(p, '#back'), true, 'mode back visible');
      assert.equal(await inView(p, '#go'), true);
      await nshot(p, `player-mode-back-${tag}`);
      const L = await histLen(p);
      await p.click('#back');
      await settle(p);
      assert.equal(await pstep(p), 'name');
      assert.equal(await histLen(p), L, 'history length unchanged by Back');
      await p.click('#name-next');
      await goBack(p); assert.equal(await pstep(p), 'name');
      await goBack(p); assert.equal(await pstep(p), 'code');
      await goForward(p); assert.equal(await pstep(p), 'name');
      await goForward(p); assert.equal(await pstep(p), 'mode');
      await goBack(p); assert.equal(await pstep(p), 'name');
      await p.reload();
      await p.waitForSelector('#name', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(p), 'name');
      if (!(await inView(p, '#back'))) results.push(`     (note [${tag}]: after a reload on the name step reached by typing a code, the name step is first and has no Back to the code step)`);
      await p.click('#name-next');
      await p.reload();
      await p.waitForSelector('#go', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(p), 'mode');
      for (let i = 0; i < 12; i++) { await p.goBack().catch(() => null); await p.goForward().catch(() => null); }
      await settle(p, 500);
      assert.notEqual(await pstep(p), 'none', 'rapid back and forward leaves a real screen');
      await p.close(); await h.page.close();
    });

    await navStep(tag, 'player link with code (name first) and not-found code', { control: 'none on first screen; code field editable on error', back: 'leaves app from first screen (not tested)', reload: 'name stays; not found stays on code' }, async () => {
      const h = await startHost(DESKTOP, 'class', 'nav host 2');
      const p = await mkpage(vp, 'nav link');
      await p.goto(`${url}/join.html?code=${h.code}&test=1&nocam=1`);
      assert.equal(await pstep(p), 'name');
      assert.equal(await p.isVisible('#back'), false);
      await p.click('#name-next');
      assert.equal(await inView(p, '#back'), true);
      await p.click('#back');
      await settle(p);
      assert.equal(await pstep(p), 'name');
      await p.reload();
      await p.waitForSelector('#name', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(p), 'name');
      await p.close();
      const n = await mkpage(vp, 'nav not found');
      await n.goto(`${url}/join.html?code=ABCDE&test=1&nocam=1`);
      await n.waitForFunction(() => /No walk found/.test(document.getElementById('code-err')!.textContent!), null, { timeout: 8000 });
      assert.equal(await pstep(n), 'code');
      assert.equal(await inView(n, '#code-go'), true, 'a way onward is visible');
      await nshot(n, `player-notfound-${tag}`);
      await n.reload();
      await n.waitForSelector('#code-in', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(n), 'code', 'reload after not found stays on a usable code step');
      await n.fill('#code-in', h.code);
      await n.keyboard.press('Enter');
      await n.waitForSelector('#name', { state: 'visible', timeout: 8000 });
      await n.close(); await h.page.close();
    });

    await navStep(tag, 'player framing and live (leave guard)', { control: '#leave + #leave-dialog (#leave-yes/#leave-no), Esc = keep', back: 'Back re-pushes and asks; No keeps counting; Yes goes to mode step', reload: 'mode step prefilled with Tap Start to rejoin' }, async () => {
      const h = await startHost(DESKTOP, 'class', 'guard host');
      const p = await join(h.code, { name: 'Guard', vp });
      assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing');
      assert.equal(await inView(p, '#leave'), true, 'leave visible in framing');
      const L = await histLen(p);
      await goBack(p);
      assert.equal(await p.isVisible('#leave-dialog'), true, 'Back at framing asks');
      assert.match((await p.textContent('#leave-title'))!, /Leave the walk\?/);
      assert.equal(await p.evaluate(() => (window as any).__kmwalk.info.screen), 'play');
      assert.equal(await inView(p, '#leave-yes'), true);
      assert.equal(await inView(p, '#leave-no'), true);
      await nshot(p, `player-leave-dialog-${tag}`);
      await p.keyboard.press('Escape');
      assert.equal(await p.isVisible('#leave-dialog'), false, 'Esc means keep walking');
      assert.equal(await p.getAttribute('#play', 'data-stage'), 'framing');
      await p.click('#leave');
      assert.equal(await p.isVisible('#leave-dialog'), true, 'Leave button asks too');
      await p.click('#leave-no');
      assert.equal(await p.isVisible('#leave-dialog'), false);
      const full = fullWalk();
      await feed(p, full.slice(0, 30));
      assert.equal(await p.getAttribute('#play', 'data-stage'), 'live');
      assert.equal(await inView(p, '#leave'), true, 'leave visible in live');
      await nshot(p, `player-live-leave-${tag}`);
      let prev = await p.evaluate(() => (window as any).__kmwalk.reading.steps);
      for (let i = 1; i < 10; i++) {
        await feed(p, full.slice(i * 30, i * 30 + 30));
        await p.waitForTimeout(1000);
        if (i === 3) {
          await goBack(p);
          assert.equal(await p.isVisible('#leave-dialog'), true, 'Back in live asks');
          assert.equal(await p.evaluate(() => location.hash), '#play', 'still on the live entry');
          await p.click('#leave-no');
          const s = await p.evaluate(() => (window as any).__kmwalk.reading.steps);
          assert.ok(s >= prev);
          prev = s;
        }
      }
      const after = await p.evaluate(() => (window as any).__kmwalk.reading.steps);
      assert.ok(after > prev, `steps keep increasing after No: ${prev} -> ${after}`);
      assert.equal(await histLen(p), L, 'history did not grow while the walk re-rendered for 10 s');
      assert.equal(await p.evaluate(() => (window as any).__kmwalk.info.screen), 'play');
      await goBack(p);
      await p.click('#leave-yes');
      await settle(p, 500);
      assert.equal(await pstep(p), 'mode', 'Yes goes to the mode step');
      await h.page.waitForFunction(() => document.querySelectorAll('.lrow.gone').length === 1, null, { timeout: 8000 });
      await goForward(p);
      assert.notEqual(await pstep(p), 'play', 'forward does not resume a walk');
      assert.notEqual(await pstep(p), 'none');
      await p.close(); await h.page.close();
    });

    await navStep(tag, 'player reload mid-walk and rejoin', { control: '#rejoin note + #go', back: 'n/a', reload: 'mode step prefilled, Start resumes same person' }, async () => {
      const h = await startHost(DESKTOP, 'class', 'rejoin host');
      const p = await join(h.code, { name: 'Rel', team: 'Cebu', cm: 130, vp });
      await feed(p, fullWalk().slice(0, 120));
      await h.page.waitForFunction(() => Number(document.querySelector('.lrow [data-k=steps]')?.textContent) >= 3, null, { timeout: 8000 });
      const before = await h.page.textContent('.lrow [data-k=steps]');
      await p.reload();
      await p.waitForSelector('#go', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(p), 'mode');
      assert.match((await p.textContent('#rejoin'))!, /Tap Start to rejoin/);
      assert.equal(await p.isVisible('#rejoin'), true);
      assert.equal(await p.inputValue('#cm'), '130');
      assert.equal(await p.evaluate(() => (document.getElementById('mode') as HTMLInputElement).value), 'camera');
      assert.equal(await inView(p, '#go'), true);
      await nshot(p, `player-rejoin-${tag}`);
      await p.click('#back');
      await settle(p);
      assert.equal(await p.inputValue('#name'), 'Rel');
      assert.equal(await p.inputValue('#team'), 'Cebu');
      await p.click('#name-next');
      await p.click('#go');
      await p.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
      await h.page.waitForTimeout(800);
      assert.equal(await h.page.locator('.lrow').count(), 1, 'same person, one row');
      assert.equal(await p.textContent('#who'), 'Rel');
      assert.equal(await p.textContent('#team-chip'), 'Cebu');
      assert.ok(Number(before) >= 3);
      await p.close(); await h.page.close();
    });

    await navStep(tag, 'player error states (camera blocked, motion unavailable, ended)', { control: '#leave, #err-actions, #again', back: 'Back from error goes to mode step, no dialog', reload: 'mode step with rejoin note' }, async () => {
      const h = await startHost(DESKTOP, 'class', 'err host');
      const cam = await mkpage(vp, 'cam blocked', `navigator.mediaDevices.getUserMedia = () => Promise.reject(new Error('no'));`);
      await cam.goto(`${url}/join.html?code=${h.code}&test=1`);
      await cam.fill('#name', 'Blocked'); await cam.click('#name-next'); await cam.click('#go');
      await cam.waitForFunction(() => document.getElementById('play')!.dataset.stage === 'error', null, { timeout: 8000 });
      assert.equal(await inView(cam, '#err-panel'), true);
      assert.equal(await inView(cam, '#err-actions button'), true, 'a way onward in the error');
      assert.equal(await inView(cam, '#leave'), true);
      await nshot(cam, `player-camera-blocked-${tag}`);
      await cam.click('#leave');
      await settle(cam);
      assert.equal(await cam.isVisible('#leave-dialog'), false, 'no dialog in the error state');
      assert.equal(await pstep(cam), 'mode');
      await cam.click('#go');
      await cam.waitForFunction(() => document.getElementById('play')!.dataset.stage === 'error', null, { timeout: 8000 });
      await goBack(cam);
      assert.equal(await cam.isVisible('#leave-dialog'), false);
      assert.equal(await pstep(cam), 'mode');
      await cam.click('#go');
      await cam.waitForFunction(() => document.getElementById('play')!.dataset.stage === 'error', null, { timeout: 8000 });
      await cam.reload();
      await cam.waitForSelector('#go', { state: 'visible', timeout: 8000 });
      assert.equal(await pstep(cam), 'mode');
      await cam.close();

      const mo = await mkpage(vp, 'motion off', `window.DeviceMotionEvent = { requestPermission: async () => 'denied' };`);
      await mo.goto(`${url}/join.html?code=${h.code}&test=1`);
      await mo.fill('#name', 'NoMotion'); await mo.click('#name-next'); await mo.click('.opt[data-mode=motion]'); await mo.click('#go');
      await mo.waitForFunction(() => document.getElementById('play')!.dataset.stage === 'error', null, { timeout: 8000 });
      assert.equal(await inView(mo, '#err-actions button'), true);
      assert.match((await mo.textContent('#err-actions'))!, /Use camera instead/);
      assert.equal(await inView(mo, '#leave'), true);
      await nshot(mo, `player-motion-error-${tag}`);
      await mo.click('#leave');
      await settle(mo);
      assert.equal(await pstep(mo), 'mode');
      await mo.close();

      const end = await mkpage(vp, 'ended nav', WS_ENDED);
      await end.goto(`${url}/join.html?code=${h.code}&test=1&nocam=1`);
      await end.fill('#name', 'Ana'); await end.click('#name-next'); await end.click('#go');
      await end.waitForFunction(() => !document.getElementById('over')!.hidden, null, { timeout: 5000 });
      assert.equal(await inView(end, '#again'), true);
      await nshot(end, `player-ended-${tag}`);
      await end.click('#again');
      await settle(end);
      assert.equal(await pstep(end), 'code');
      assert.equal(await inView(end, '#code-in'), true);
      await end.close();
      const end2 = await mkpage(vp, 'ended nav 2', WS_ENDED);
      await end2.goto(`${url}/join.html?code=${h.code}&test=1&nocam=1`);
      await end2.fill('#name', 'Ana'); await end2.click('#name-next'); await end2.click('#go');
      await end2.waitForFunction(() => !document.getElementById('over')!.hidden, null, { timeout: 5000 });
      await goBack(end2);
      assert.notEqual(await pstep(end2), 'none', 'Back from the ended screen lands on a screen');
      assert.notEqual(await pstep(end2), 'over');
      await end2.reload();
      await settle(end2, 500);
      assert.notEqual(await pstep(end2), 'none');
      await end2.close(); await h.page.close();
    });

    await navStep(tag, 'player sample walk (from a step and direct link)', { control: '#sample-stop, #leave', back: 'back to the step it started from, direct link goes to first step', reload: 'origin step' }, async () => {
      const p = await mkpage(vp, 'sample nav');
      await p.goto(`${url}/join.html`);
      await p.click('#sample-walk');
      await p.waitForFunction(() => !document.getElementById('play')!.hidden, null, { timeout: 5000 });
      assert.equal(await inView(p, '#sample-stop'), true);
      assert.equal(await inView(p, '#leave'), true);
      await nshot(p, `player-sample-stop-${tag}`);
      await goBack(p);
      assert.equal(await pstep(p), 'code', 'Back goes to the origin step');
      assert.equal(await p.isVisible('#leave-dialog'), false);
      await p.click('#sample-walk');
      await p.waitForFunction(() => !document.getElementById('play')!.hidden, null, { timeout: 5000 });
      await p.click('#sample-stop');
      await settle(p);
      assert.equal(await pstep(p), 'code');
      await p.click('#sample-walk');
      await p.waitForFunction(() => !document.getElementById('play')!.hidden, null, { timeout: 5000 });
      await p.click('#leave');
      await settle(p);
      assert.equal(await pstep(p), 'code');
      await p.click('#sample-walk');
      await p.waitForFunction(() => !document.getElementById('play')!.hidden, null, { timeout: 5000 });
      await p.reload();
      await settle(p, 600);
      assert.equal(await pstep(p), 'code', 'reload mid sample lands on the origin step');
      await p.close();

      const d = await mkpage(vp, 'sample direct');
      await d.goto(`${url}/join.html?sample=1`);
      await d.waitForFunction(() => !document.getElementById('play')!.hidden, null, { timeout: 5000 });
      assert.equal(await inView(d, '#sample-stop'), true);
      await goBack(d);
      assert.ok(/join\.html/.test(d.url()), `still in the app: ${d.url()}`);
      assert.equal(await pstep(d), 'code', 'Back goes to the first real step');
      await d.close();
      const d2 = await mkpage(vp, 'sample direct 2');
      await d2.goto(`${url}/join.html?sample=1`);
      await d2.waitForFunction(() => !document.getElementById('play')!.hidden, null, { timeout: 5000 });
      await d2.click('#sample-stop');
      await settle(d2);
      assert.equal(await pstep(d2), 'code');
      await d2.reload();
      await settle(d2, 500);
      assert.equal(await pstep(d2), 'code', 'no sample restart after stopping');
      await d2.close();
    });

    // ----- host -----
    await navStep(tag, 'host lobby and live (leave guard, return to walk)', { control: '#nav-back -> #leave (#leave-yes/#leave-no), Esc = stay', back: 'Back asks; Stay keeps; Leave goes to start with Return to walk CODE', reload: 'resumes room (lobby or live)' }, async () => {
      const p = await mkpage(vp, 'host nav');
      const posts: string[] = [];
      p.on('request', (r) => { if (r.method() === 'POST' && /\/rooms$/.test(new URL(r.url()).pathname)) posts.push(r.url()); });
      await p.goto(url + '/');
      await p.waitForSelector('#start-class', { state: 'visible' });
      assert.equal(await p.isVisible('#nav-back'), false, 'no back on start');
      assert.equal(await p.isVisible('#return-walk'), false);
      await p.click('#start-class');
      await p.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
      const code = (await p.textContent('#code'))!;
      assert.equal(await p.evaluate(() => document.activeElement?.id), 'lobby-title');
      assert.equal(await inView(p, '#nav-back'), true, 'lobby back visible');
      await nshot(p, `host-lobby-back-${tag}`);
      const L = await histLen(p);
      await p.click('#nav-back');
      assert.equal(await p.isVisible('#leave'), true);
      assert.equal(await inView(p, '#leave-yes'), true);
      assert.equal(await inView(p, '#leave-no'), true);
      await nshot(p, `host-leave-dialog-${tag}`);
      await p.keyboard.press('Escape');
      assert.equal(await p.isVisible('#leave'), false, 'Esc means stay');
      assert.equal(await hostScreen(p), 'lobby');
      await goBack(p);
      assert.equal(await p.isVisible('#leave'), true, 'browser Back asks');
      assert.equal(await hostScreen(p), 'lobby');
      await p.click('#leave-no');
      assert.equal(await p.isVisible('#leave'), false);
      assert.equal((await hist(p)).km, 'room', 'room entry re-pushed');
      assert.equal(await histLen(p), L, 'history bounded');
      await goBack(p);
      await p.click('#leave-yes');
      await settle(p);
      assert.equal(await hostScreen(p), 'start');
      assert.equal(await p.isVisible('#start-class'), true);
      assert.equal(await inView(p, '#return-walk'), true);
      assert.equal((await p.textContent('#return-walk'))!.trim(), `Return to walk ${code}`);
      await nshot(p, `host-return-walk-${tag}`);
      await p.reload();
      await p.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 }).catch(() => {});
      assert.ok(['start', 'lobby'].includes((await hostScreen(p))!), 'reload after leaving is a usable screen');
      if ((await hostScreen(p)) === 'start') {
        assert.equal(await inView(p, '#return-walk'), true);
        await p.click('#return-walk');
      }
      await p.waitForFunction(() => document.body.dataset.view === 'lobby', null, { timeout: 5000 });
      assert.equal(await p.textContent('#code'), code, 'same room');
      assert.equal(posts.length, 1, 'no new room created');
      const raw = await rawPlayer(code, 'Hostnav Hal');
      raw.set({ steps: 40, dist: 20, speed: 1 });
      await p.waitForFunction(() => document.body.dataset.view === 'live', null, { timeout: 8000 });
      await p.click('#nav-back');
      await p.click('#leave-yes');
      await settle(p);
      assert.equal(await hostScreen(p), 'start');
      await p.click('#return-walk');
      await p.waitForFunction(() => document.body.dataset.view === 'live', null, { timeout: 5000 });
      assert.equal(await inView(p, '#nav-back'), true, 'live back visible');
      await nshot(p, `host-live-back-${tag}`);
      await p.reload();
      await p.waitForFunction(() => document.body.dataset.view === 'live', null, { timeout: 15000 });
      assert.equal(posts.length, 1);
      const L2 = await histLen(p);
      for (let i = 0; i < 10; i++) { raw.set({ steps: 40 + i * 5, dist: 20 + i * 3 }); await p.waitForTimeout(1000); }
      assert.equal(await histLen(p), L2, 'history does not grow while the board re-renders');
      for (let i = 0; i < 10; i++) { await p.goBack().catch(() => null); await p.goForward().catch(() => null); }
      await settle(p, 500);
      assert.ok(['start', 'lobby', 'live'].includes((await hostScreen(p))!));
      await p.close();
    });

    await navStep(tag, 'host overlays (report, start again confirm)', { control: '#report-x, #report-close, #confirm-no; Esc', back: 'Back closes the overlay, Forward reopens harmlessly', reload: 'base screen without overlay' }, async () => {
      const h = await startHost(vp, 'class', 'overlay host');
      const raw = await rawPlayer(h.code, 'Over Ollie');
      raw.set({ steps: 30, dist: 15, speed: 1 });
      await h.page.waitForFunction(() => document.body.dataset.view === 'live', null, { timeout: 8000 });
      const p = h.page;
      await p.click('#report-open');
      assert.equal(await p.isVisible('#report'), true);
      assert.equal(await inView(p, '#report-x'), true, 'report close visible');
      const closeSeen = await inView(p, '#report-close');
      await nshot(p, `host-report-close-${tag}`);
      await goBack(p);
      assert.equal(await p.isVisible('#report'), false, 'Back closes the report');
      assert.equal(await hostScreen(p), 'live');
      await goForward(p);
      assert.equal(await hostScreen(p), 'live');
      if (await p.isVisible('#report')) await goBack(p);
      await p.click('#report-open');
      await p.keyboard.press('Escape');
      assert.equal(await p.isVisible('#report'), false, 'Esc closes the report');
      await p.click('#report-open');
      await p.click('#report-x');
      assert.equal(await p.isVisible('#report'), false);
      await p.click('#report-open');
      if (closeSeen) { await p.click('#report-close'); assert.equal(await p.isVisible('#report'), false); }
      await p.click('#report-open');
      await p.reload();
      await p.waitForFunction(() => document.body.dataset.view === 'live', null, { timeout: 15000 });
      assert.equal(await p.isVisible('#report'), false, 'reload does not strand a modal');
      const before = num(await p.textContent('#total-num'));
      await p.click('#reset');
      assert.equal(await p.isVisible('#confirm'), true);
      assert.equal(await inView(p, '#confirm-no'), true);
      assert.equal(await inView(p, '#confirm-yes'), true);
      await nshot(p, `host-confirm-${tag}`);
      await p.keyboard.press('Escape');
      assert.equal(await p.isVisible('#confirm'), false, 'Esc in a confirm means No');
      assert.equal(num(await p.textContent('#total-num')), before, 'numbers kept');
      await p.click('#reset');
      await goBack(p);
      assert.equal(await p.isVisible('#confirm'), false, 'Back closes the confirm');
      assert.equal(num(await p.textContent('#total-num')), before);
      await p.click('#reset');
      await p.click('#confirm-no');
      assert.equal(await p.isVisible('#confirm'), false);
      assert.equal(num(await p.textContent('#total-num')), before);
      if (closeSeen === false) results.push(`     (note [${tag}]: #report-close is not in the viewport until the report is scrolled; #report-x is)`);
      await p.close();
    });

    await navStep(tag, 'host sample class, report and profiles', { control: '#nav-back, #sample-exit, #report-x, #profile-x, #profile-exit', back: 'one screen per Back: profile, report, sample, start', reload: 'sample restarts (state sample)' }, async () => {
      const p = await mkpage(vp, 'sample host nav');
      await p.goto(url + '/?samplespeed=30');
      await p.waitForSelector('#sample-start', { state: 'visible' });
      const L = await histLen(p);
      await p.click('#sample-start');
      await p.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
      assert.equal(await inView(p, '#nav-back'), true);
      assert.equal(await histLen(p), L + 1, 'one entry for the sample');
      await nshot(p, `host-sample-back-${tag}`);
      await goBack(p);
      assert.equal(await hostScreen(p), 'start');
      assert.equal(await p.isVisible('#sample-banner'), false);
      await goForward(p);
      assert.equal(await hostScreen(p), 'live');
      await p.click('#nav-back');
      await settle(p, 400);
      assert.equal(await hostScreen(p), 'start');
      await p.click('#sample-start');
      await p.waitForFunction(() => !document.getElementById('report')!.hidden, null, { timeout: 15000 });
      assert.equal(await inView(p, '#report-x'), true);
      await p.click('#report-table tr[data-name="Mango"]');
      assert.equal(await p.isVisible('#profile'), true);
      assert.equal(await inView(p, '#profile-x'), true);
      assert.equal(await inView(p, '#profile-exit'), true);
      await nshot(p, `host-profile-close-${tag}`);
      await goBack(p);
      assert.equal(await p.isVisible('#profile'), false, 'Back closes the profile');
      assert.equal(await p.isVisible('#report'), true, 'and lands on the report');
      await p.click('#report-table tr[data-name="Nova"]');
      await p.keyboard.press('Escape');
      assert.equal(await p.isVisible('#profile'), false, 'Esc closes the profile');
      await goBack(p);
      assert.equal(await p.isVisible('#report'), false, 'Back closes the report');
      assert.equal(await p.isVisible('#sample-banner'), true, 'still in the sample');
      await goBack(p);
      assert.equal(await hostScreen(p), 'start', 'Back leaves the sample');
      await p.close();

      const q = await mkpage(vp, 'student host nav');
      await q.goto(url + '/?samplespeed=30');
      await q.click('#sample-student');
      assert.equal(await q.isVisible('#profile'), true);
      assert.equal(await inView(q, '#profile-x'), true);
      await goBack(q);
      assert.equal(await q.isVisible('#profile'), false);
      assert.equal(await hostScreen(q), 'start');
      await q.click('#sample-student');
      await q.keyboard.press('Escape');
      assert.equal(await q.isVisible('#profile'), false, 'Esc closes the sample student');
      await q.click('#sample-student');
      await q.click('#profile-class');
      await q.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
      assert.equal(await inView(q, '#nav-back'), true);
      await q.click('#nav-back');
      await settle(q, 400);
      assert.equal(await q.isVisible('#profile'), true, 'Back from their class returns to the profile');
      await goBack(q);
      assert.equal(await hostScreen(q), 'start');
      assert.equal(await q.isVisible('#profile'), false);
      await q.reload();
      await settle(q, 500);
      assert.equal(await hostScreen(q), 'start');
      assert.equal(await q.isVisible('#start-class'), true);
      await q.close();
    });

    await navStep(tag, 'host deep links (?sample=1, ?profile=1) and create error', { control: '#nav-back, #profile-x, #start-error', back: 'goes to start, not out of the app', reload: 'sample restarts, profile goes to start' }, async () => {
      const s = await mkpage(vp, 'deep sample');
      await s.goto(url + '/?sample=1&samplespeed=30');
      await s.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
      assert.equal(await inView(s, '#nav-back'), true);
      await goBack(s);
      assert.ok(s.url().startsWith(url), `still in the app: ${s.url()}`);
      assert.equal(await hostScreen(s), 'start');
      assert.equal(await s.isVisible('#start-class'), true);
      await s.goto(url + '/?sample=1&samplespeed=30');
      await s.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
      await s.reload();
      await s.waitForFunction(() => document.querySelectorAll('.lrow').length === 8, null, { timeout: 5000 });
      await s.click('#nav-back');
      await settle(s, 400);
      assert.equal(await hostScreen(s), 'start');
      await s.close();

      const d = await mkpage(vp, 'deep profile');
      await d.goto(url + '/?profile=1');
      assert.equal(await d.textContent('#profile-name'), 'Pebble');
      assert.equal(await inView(d, '#profile-x'), true);
      await goBack(d);
      assert.ok(d.url().startsWith(url));
      assert.equal(await d.isVisible('#profile'), false);
      assert.equal(await hostScreen(d), 'start');
      await d.goto(url + '/?profile=1');
      await d.click('#profile-x');
      await settle(d, 400);
      assert.equal(await d.isVisible('#profile'), false);
      assert.equal(await hostScreen(d), 'start');
      await d.close();

      const e = await mkpage(vp, 'create error');
      let fail = true;
      await e.route(/\/rooms$/, (route) => (fail && route.request().method() === 'POST' ? route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"Server is busy"}' }) : route.continue()));
      await e.goto(url + '/');
      await e.click('#start-class');
      await e.waitForSelector('#start-error', { state: 'visible', timeout: 5000 });
      assert.equal(await inView(e, '#start-error'), true);
      assert.equal(await e.isDisabled('#start-class'), false, 'can retry');
      await nshot(e, `host-create-error-${tag}`);
      fail = false;
      await e.click('#start-class');
      await e.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });
      await e.close();
    });

    await navStep(tag, 'host room ended', { control: '#ended-new, #nav-back', back: 'Back asks, then start', reload: 'saved room cleared, start screen' }, async () => {
      const p = await mkpage(vp, 'host ended', `(() => { const W = window.WebSocket; window.WebSocket = class { constructor(u){ if (!/role=host/.test(u)) return new W(u); setTimeout(()=>{ this.readyState=1; this.onopen&&this.onopen(); setTimeout(()=>{ this.readyState=3; this.onclose&&this.onclose({code:4001}); }, 400); }, 50); } send(){} close(){} }; })();`);
      await p.goto(url + '/');
      await p.click('#start-class');
      await p.waitForSelector('#ended', { state: 'visible', timeout: 8000 });
      assert.equal(await inView(p, '#ended-new'), true);
      assert.equal(await inView(p, '#nav-back'), true);
      await nshot(p, `host-ended-${tag}`);
      await p.reload();
      await settle(p, 600);
      assert.equal(await hostScreen(p), 'start', 'reload after the room ended shows start');
      assert.equal(await p.isVisible('#return-walk'), false);
      await p.click('#start-class');
      await p.waitForSelector('#ended', { state: 'visible', timeout: 8000 });
      await p.click('#ended-new');
      await settle(p, 400);
      assert.equal(await hostScreen(p), 'start');
      assert.equal(await p.isVisible('#start-class'), true);
      assert.equal(await p.isVisible('#ended'), false);
      await p.close();
    });
  }

  await step('leaving a live camera walk stops the camera tracks and the socket, and the host shows offline', async () => {
    const h = await startHost(DESKTOP, 'class', 'tracks host');
    const p = await join(h.code, { name: 'Tracker', extra: '', vp: PHONE, init: REC });
    await p.waitForFunction(() => (window as any).__kmwalk.info.frames > 3, null, { timeout: 120000 });
    const live = await p.evaluate(() => (window as any).__streams.flatMap((s: MediaStream) => s.getTracks().map((t) => t.readyState)));
    assert.ok(live.length > 0 && live.includes('live'), JSON.stringify(live));
    await goBack(p);
    assert.equal(await p.isVisible('#leave-dialog'), true);
    await p.click('#leave-yes');
    await settle(p, 600);
    const ended = await p.evaluate(() => (window as any).__streams.flatMap((s: MediaStream) => s.getTracks().map((t) => t.readyState)));
    assert.ok(ended.every((s: string) => s === 'ended'), JSON.stringify(ended));
    assert.equal(await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).srcObject), null);
    await h.page.waitForFunction(() => document.querySelectorAll('.lrow.gone').length === 1, null, { timeout: 8000 });
    await p.close(); await h.page.close();
  });

  results.push('NAV TABLE (screen -> visible way back -> browser Back -> reload -> automated result)');
  results.push('| viewport | screen | visible control | browser Back | reload | result |');
  results.push(...navRows);

  await step('no page errors', async () => { assert.deepEqual(errors, []); });
  if (consoleErrors.length) results.push(`     (console errors seen: ${[...new Set(consoleErrors)].slice(0, 6).join(' | ')})`);
} finally {
  timers.forEach(clearInterval);
  sockets.forEach((s) => { try { s.terminate(); } catch { /* done */ } });
  await browser.close();
  extraProcs.forEach((p) => p.kill('SIGTERM'));
  proc.kill('SIGTERM');
}
console.log(results.join('\n'));
console.log(failures ? `${failures} browser check(s) failed` : `${results.filter((r) => r.startsWith('ok')).length} browser checks passed`);
process.exit(failures ? 1 : 0);
