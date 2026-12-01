import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright';
import { cutOff, walk } from './synth.ts';

const SHOTS = '/private/tmp/claude-501/-Users-sujal-Mobile-Apps/5102d236-49d8-4b20-bc4c-0f6815aca7f0/scratchpad/kmwalk';
mkdirSync(SHOTS, { recursive: true });

const STUBS = `
  try { Object.defineProperty(window, 'speechSynthesis', { value: { speak() {}, cancel() {}, getVoices() { return []; }, addEventListener() {} }, configurable: true }); } catch {}
`;

function startServer(): Promise<{ proc: ChildProcess; url: string }> {
  const proc = spawn('perl', ['-e', 'alarm 280; exec @ARGV', 'node', 'server.mjs', '--production', '--port', '0'], { cwd: import.meta.dirname + '/..', stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise((ok, fail) => {
    proc.stdout!.on('data', (d) => { const m = /listening (http:\/\/localhost:\d+)/.exec(String(d)); if (m) ok({ proc, url: m[1] }); });
    proc.on('exit', () => fail(new Error('server exited')));
  });
}

const results: string[] = [];
let failures = 0;
async function step(name: string, fn: () => Promise<void>) {
  try { await fn(); results.push(`ok   ${name}`); } catch (e) { failures++; results.push(`FAIL ${name}\n     ${(e as Error).message}`); }
}
const num = (s: string | null) => Number(/[0-9]+(\.[0-9]+)?/.exec(String(s))![0]);
const near = (v: number, truth: number, tol = 0.1) => assert.ok(Math.abs(v - truth) / truth <= tol, `${v} not within ${tol * 100}% of ${truth}`);

const { proc, url } = await startServer();
const browser = await chromium.launch({ headless: true, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['camera'] });
await context.addInitScript(STUBS);
const errors: string[] = [];
const watch = (p: Page, who: string) => { p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`)); };

try {
  const host = await context.newPage();
  watch(host, 'host');
  await host.goto(url + '/');
  await host.waitForFunction(() => /^[A-Z2-9]{5}$/.test(document.getElementById('code')!.textContent!), null, { timeout: 15000 });
  const code = (await host.textContent('#code'))!;
  await host.waitForFunction(() => document.getElementById('conn')!.textContent === 'Live', null, { timeout: 15000 });

  const specs = [
    { name: 'Ada', cm: 130, step: 0.55, cadence: 1.9, height: 1.3 },
    { name: 'Ben', cm: 130, step: 0.25, cadence: 2.2, height: 1.3 },
    { name: 'Cleo', cm: 150, step: 0.8, cadence: 2.4, height: 1.5 },
  ];
  const players: Page[] = [];
  const join = async (name: string, cm: number, extra = '&nocam=1') => {
    const p = await context.newPage();
    watch(p, name);
    await p.setViewportSize({ width: 390, height: 844 });
    await p.goto(`${url}/join.html?code=${code}&test=1${extra}`);
    await p.fill('#name', name);
    await p.fill('#cm', String(cm));
    await p.click('#go');
    await p.waitForFunction(() => (window as any).__kmwalk.info.online, null, { timeout: 15000 });
    return p;
  };

  await step('the host shows a room code and a QR code', async () => {
    const drawn = await host.evaluate(() => { const c = document.getElementById('qr') as HTMLCanvasElement; return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 0 && v < 60); });
    assert.ok(drawn);
  });

  for (const s of specs) players.push(await join(s.name, s.cm));

  await step('three players join by room code and appear as cards', async () => {
    await host.waitForFunction(() => document.querySelectorAll('.card').length === 3, null, { timeout: 10000 });
    const names = await host.$$eval('.card .who span', (els) => els.map((e) => e.textContent));
    assert.deepEqual(names, ['Ada', 'Ben', 'Cleo']);
  });

  specs.forEach(() => {});
  for (let i = 0; i < 3; i++) {
    const s = specs[i];
    await players[i].evaluate((frames) => (window as any).__kmwalk.feed(frames), walk({ seconds: i === 2 ? 3.5 : 4.5, step: s.step, cadence: s.cadence, height: s.height, noiseMetres: 0.008, seed: 11 + i }) as any);
  }

  await step('each card shows step length, speed, steps and distance', async () => {
    await host.waitForFunction(() => [...document.querySelectorAll('.card [data-k=steps]')].every((e) => Number(e.textContent) >= 5), null, { timeout: 10000 });
    await host.waitForTimeout(600);
    const cards = await host.$$eval('.card', (els) => els.map((e) => ({ step: e.querySelector('[data-k=step]')!.textContent, speed: e.querySelector('.v')!.textContent, steps: e.querySelector('[data-k=steps]')!.textContent, dist: e.querySelector('[data-k=dist]')!.textContent, pace: e.querySelector('.pace')!.textContent })));
    cards.forEach((c, i) => {
      near(num(c.step), specs[i].step);
      near(num(c.speed), specs[i].step * specs[i].cadence, 0.12);
      assert.ok(num(c.steps) >= 5, JSON.stringify(c));
      assert.ok(num(c.dist) >= 2, JSON.stringify(c));
      assert.match(c.pace!, /At this pace 1 km takes/);
    });
    near(num(cards[0].pace!.replace(/.*takes/, '')), 1000 / (0.55 * 1.9) / 60, 0.15);
  });

  await step('the fastest badge sits on the fastest walker only', async () => {
    const badges = await host.$$eval('.card.fastest .who span', (els) => els.map((e) => e.textContent));
    assert.deepEqual(badges, ['Cleo']);
    assert.equal(await host.locator('.card.fastest .badge').textContent(), 'Fastest right now');
    assert.equal(await host.locator('.card .badge:not([hidden])').count(), 1);
  });

  await step('the class total bar adds everyone up and compares to familiar things', async () => {
    const dists = await host.$$eval('.card [data-k=dist]', (els) => els.map((e) => Number(e.textContent!.replace(/[^0-9.]/g, ''))));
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
    await host.click('button[data-mode=class]');
    assert.equal(await host.textContent('#total-label'), 'Class total');
  });

  await host.screenshot({ path: `${SHOTS}/host-1280x720.png` });
  await players[0].screenshot({ path: `${SHOTS}/player-390x844.png` });

  await step('a player leaving is handled and their distance still counts', async () => {
    const before = num(await host.textContent('#total-num'));
    await players[1].close();
    await host.waitForFunction(() => document.querySelectorAll('.card.gone').length === 1, null, { timeout: 10000 });
    assert.equal(await host.locator('.card.gone .who span').textContent(), 'Ben');
    assert.equal(await host.locator('.card.gone .badge').textContent(), 'Left');
    assert.equal(await host.locator('.card').count(), 3);
    near(num(await host.textContent('#total-num')), before, 0.02);
    assert.deepEqual(await host.$$eval('.card.fastest .who span', (els) => els.map((e) => e.textContent)), ['Cleo']);
  });

  await step('a partial body gives a prompt on the player and no new numbers', async () => {
    const before = await players[0].evaluate(() => (window as any).__kmwalk.reading.steps);
    await players[0].evaluate((frames) => (window as any).__kmwalk.feed(frames), cutOff(walk({ seconds: 1, step: 0.5, cadence: 1.8, t0: 20000 })) as any);
    assert.match((await players[0].textContent('#banner'))!, /further back/);
    assert.equal(await players[0].evaluate(() => (window as any).__kmwalk.reading.steps), before);
    await host.waitForFunction(() => /further back/.test(document.querySelector('.card .pace')!.textContent!), null, { timeout: 5000 });
  });

  await step('start again clears the numbers on the host and the players', async () => {
    await host.click('#reset');
    await players[2].waitForFunction(() => (window as any).__kmwalk.reading.steps === 0, null, { timeout: 5000 });
    assert.equal(num(await host.textContent('#total-num')), 0);
  });

  await step('the test hook is absent without the test flag', async () => {
    const p = await context.newPage();
    await p.goto(`${url}/join.html?code=${code}`);
    assert.equal(await p.evaluate(() => typeof (window as any).__kmwalk), 'undefined');
    await p.close();
  });

  let delegate = '';
  await step('the real camera path loads the model and runs on the fake camera', async () => {
    const p = await join('Dot', 130, '');
    await p.waitForFunction(() => (window as any).__kmwalk.info.frames > 3, null, { timeout: 120000 });
    const info = await p.evaluate(() => (window as any).__kmwalk.info);
    delegate = info.delegate;
    assert.ok(['GPU', 'CPU'].includes(info.delegate), JSON.stringify(info));
    assert.ok(info.frames > 3);
    assert.notEqual(info.status, 'ok');
    assert.ok(await p.evaluate(() => (document.getElementById('video') as HTMLVideoElement).videoWidth > 0));
    await p.close();
  });
  results.push(`     (model ran on the ${delegate} delegate)`);

  await step('no page errors', async () => { assert.deepEqual(errors, []); });
} finally {
  await browser.close();
  proc.kill('SIGTERM');
}
console.log(results.join('\n'));
console.log(failures ? `${failures} browser check(s) failed` : `${results.filter((r) => r.startsWith('ok')).length} browser checks passed`);
process.exit(failures ? 1 : 0);
