import { WalkAnalyzer } from './core/analyzer.ts';
import { ADULT_HEIGHT, clampHeight, DEFAULT_HEIGHT, HEIGHT_BY_AGE } from './core/height.ts';
import { formatDuration, minutesPerKm } from './core/kilometre.ts';
import { Pedometer } from './core/pedometer.ts';
import { ScriptedWalker } from './core/samplewalk.ts';
import { PROMPTS } from './core/prompts.ts';
import type { PoseFrame, Reading } from './core/types.ts';
import { FRAME_MESSAGES, FramingGate, type GateResult } from './framing.ts';
import { RoomSocket, streamUrl, type Wire } from './net.ts';
import { startMotion } from './motion.ts';
import { Tracker } from './vision.ts';

type Mode = 'camera' | 'motion';
type Stage = 'framing' | 'live' | 'error';
const CODE_RE = /^[A-HJ-NP-Z2-9]{5}$/;
const cleanCode = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, '');
const params = new URLSearchParams(location.search);
let code = cleanCode(params.get('code') || '');
const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const testMode = local && params.has('test');
const noCamera = testMode && params.has('nocam');
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* optional */ } },
};
const ADJ = ['Sunny', 'Zippy', 'Bouncy', 'Jolly', 'Speedy', 'Sparky', 'Peppy', 'Mighty', 'Cosmic', 'Funky'];
const ANI = ['Otter', 'Panda', 'Gecko', 'Llama', 'Koala', 'Falcon', 'Tiger', 'Fox', 'Lemur', 'Moose'];
const pick = <T,>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];
const funName = () => `${pick(ADJ)} ${pick(ANI)}`;
const cleanLabel = (v: string) => v.replace(/[\u0000-\u001f\u007f<>&"']/g, '').replace(/\s+/g, ' ').trim().slice(0, 18).trim();
const initials = (name: string) => (name.split(' ').filter(Boolean).slice(0, 2).map((w) => Array.from(w)[0]).join('') || '?').toUpperCase();
const inkOn = (colour: string) => {
  const m = /^#([0-9a-f]{6})$/i.exec(colour);
  if (!m) return '#1d2433';
  const n = parseInt(m[1], 16), lum = 0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255);
  return lum > 150 ? '#1d2433' : '#ffffff';
};
const ages = Object.entries(HEIGHT_BY_AGE).map(([age, h]) => `<option value="${h}">${age === '9' ? 'Age 9 (grade 4)' : `Age ${age}`} - ${h.toFixed(2)} m</option>`).join('');

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
<main class="shell" id="shell">
  <header class="bar" id="bar">
    <button class="back" id="back" type="button" hidden>&lsaquo; Back</button>
    <span class="room" id="code-line" hidden></span>
    <div class="prog" id="prog"><span class="dots" id="dots" aria-hidden="true"></span><span id="prog-text"></span></div>
  </header>

  <form class="card step" id="s-code" autocomplete="off" novalidate hidden>
    <p class="eyebrow step-eyebrow"></p>
    <h1 class="display" tabindex="-1">Join the <em>walk</em></h1>
    <p class="sub">Find the code on the shared screen. It has 5 letters or numbers.</p>
    <label class="sr" for="code-in">Room code</label>
    <input id="code-in" class="code-input" maxlength="12" autocomplete="off" autocapitalize="characters" spellcheck="false" inputmode="text" placeholder="ABCDE">
    <p class="err" id="code-err" role="alert"></p>
    <button class="primary big" id="code-go" type="submit">Join</button>
  </form>

  <form class="card step" id="s-name" autocomplete="off" novalidate hidden>
    <p class="eyebrow step-eyebrow"></p>
    <h1 class="display" tabindex="-1">Who's <em>walking</em>?</h1>
    <p class="sub">Your name shows on the big screen.</p>
    <label for="name"><span>Your name</span></label>
    <div class="inline"><input id="name" maxlength="18" autocomplete="off" autocapitalize="words" spellcheck="false"><button class="ghost" id="fun-name" type="button">Use a fun name</button></div>
    <label for="team"><span>Team <em>(optional)</em></span></label>
    <div class="inline"><input id="team" maxlength="18" autocomplete="off" autocapitalize="words" spellcheck="false" placeholder="No team"><button class="ghost" id="team-clear" type="button" hidden>Clear</button></div>
    <p class="help">Walk for a team? Type its name. Same name = same team.</p>
    <button class="primary big" id="name-next" type="submit">Continue</button>
    <button class="link" id="change-code" type="button" hidden>Change code</button>
  </form>

  <form class="card step" id="s-mode" autocomplete="off" novalidate hidden>
    <p class="eyebrow step-eyebrow"></p>
    <h1 class="display" tabindex="-1">How should we <em>count</em>?</h1>
    <p class="sub">Pick how your steps are measured.</p>
    <p class="rejoin" id="rejoin" hidden>Tap Start to rejoin.</p>
    <input type="hidden" id="mode" value="camera">
    <div class="opts" role="radiogroup" aria-label="How to count your steps">
      <button class="opt" type="button" role="radio" data-mode="camera" aria-checked="true"><span class="ico"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8.5A1.5 1.5 0 0 1 5.5 7h2l1.2-2h6.6l1.2 2h2A1.5 1.5 0 0 1 20 8.5v9A1.5 1.5 0 0 1 18.5 19h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.4"/></svg></span><b>Camera</b><span>Prop your phone or laptop 2 to 4 m away and walk across the view.</span></button>
      <button class="opt" type="button" role="radio" data-mode="motion" aria-checked="false"><span class="ico"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2.5"/><path d="M11 18h2"/><path d="M3.5 9.5v5M20.5 9.5v5"/></svg></span><b>Motion</b><span>Carry your phone. Phone only.</span></button>
    </div>
    <h2 class="eyebrow">Your height</h2>
    <div class="row">
      <label><span>Height (cm)</span><input id="cm" type="number" inputmode="numeric" min="80" max="220" value="${Math.round(DEFAULT_HEIGHT * 100)}"></label>
      <label><span>Age <em>(school use)</em></span><select id="age"><option value="">Pick</option>${ages}<option value="${ADULT_HEIGHT}">Adult - ${ADULT_HEIGHT.toFixed(2)} m</option></select></label>
    </div>
    <p class="help">Your height turns steps into metres. Nothing is recorded.</p>
    <button class="primary big" id="go" type="button">Start</button>
  </form>

  <p class="sample" id="sample-row" hidden><button class="link" id="sample-walk" type="button">Try a sample walk</button></p>

  <section class="play" id="play" data-stage="framing" hidden>
    <h1 class="sr" id="play-title" tabindex="-1">Your walk</h1>
    <div class="who">
      <span class="avatar" id="avatar" aria-hidden="true">?</span>
      <div class="who-text"><small>You</small><b id="who">Joining...</b></div>
      <span class="chip" id="team-chip" hidden></span>
      <span class="pill" id="link"><i></i><span id="link-text">Connecting</span></span>
      <button class="ghost leave" id="leave" type="button">Leave</button>
    </div>
    <div class="grid">
      <div class="cam-col" id="cam-col">
        <div class="cam" id="cam">
          <video id="video" playsinline muted autoplay></video>
          <canvas id="overlay"></canvas>
          <svg class="outline" id="outline" viewBox="0 0 100 133" preserveAspectRatio="xMidYMid meet" aria-hidden="true"><circle cx="50" cy="17" r="9"/><path d="M33 36 Q50 29 67 36 L71 80 L61 80 L59 127 L51.5 127 L50 86 L48.5 127 L41 127 L39 80 L29 80 Z"/></svg>
          <div class="hint" id="hint" hidden></div>
          <div class="allin" id="allin" hidden>You're all in. Start walking!</div>
          <p class="off" id="off" hidden></p>
        </div>
        <div class="sample-tag" id="sample-tag" hidden><span>Sample walk: a made-up walker stands in for the camera. Nothing is sent.</span><button id="sample-stop" type="button" hidden>Stop sample</button></div>
      </div>
      <div class="panel-col">
        <div class="card frame-panel" id="frame-panel">
          <p class="eyebrow">Get in position</p>
          <h2 class="display fh">Find your <em>frame</em></h2>
          <p class="frame-msg" id="frame-msg" role="status" aria-live="polite">Getting ready...</p>
          <ul class="check" aria-label="Body check"><li id="chk-head"><i></i>Head</li><li id="chk-hips"><i></i>Hips</li><li id="chk-feet"><i></i>Feet</li></ul>
          <div class="hold" aria-hidden="true"><i id="hold-bar"></i></div>
          <p class="help">Prop the device 2 to 4 m away, with a clear floor. Walk across the view when it turns green.</p>
        </div>
        <div class="card err-panel" id="err-panel" role="alert">
          <h2 class="display" id="err-title" tabindex="-1"></h2><p id="err-text"></p>
          <div class="actions" id="err-actions"></div>
        </div>
        <div class="live-panel" id="live-panel">
          <div class="banner" id="banner" role="status" aria-live="polite">Getting ready...</div>
          <div class="card hero"><b id="t-steps">0</b><span>steps</span><div class="burst" id="burst" aria-hidden="true"></div></div>
          <div class="tiles">
            <div class="tile"><b id="t-dist">0 <small>m</small></b><span>walked</span></div>
            <div class="tile"><b id="t-speed">0.0 <small>m/s</small></b><span>speed</span></div>
            <div class="tile"><b id="t-step">--</b><span>step length</span></div>
          </div>
          <div class="km"><i id="km-bar"></i></div>
          <div class="pace" id="pace"></div>
          <p class="note" id="motion-note" hidden>Keep the phone with you. Carry it in your hand or pocket and walk.</p>
          <div class="teach" id="teach" hidden></div>
          <div class="actions"><button id="flip" type="button">Switch camera</button></div>
        </div>
      </div>
    </div>
  </section>

  <section class="card over" id="over" hidden>
    <p class="eyebrow">All done</p>
    <h1 class="display" id="over-title" tabindex="-1">The walk has <em>ended</em></h1>
    <p class="sub" id="over-sum">Thanks for walking.</p>
    <p class="sub">Scan the shared screen to join the next one.</p>
    <button class="primary big" id="again" type="button">Join another walk</button>
  </section>
</main>
<div class="dlg" id="leave-dialog" hidden><div class="card" role="dialog" aria-modal="true" aria-labelledby="leave-title" aria-describedby="leave-text"><h2 class="display" id="leave-title">Leave the walk?</h2><p class="sub" id="leave-text">Your steps stop counting. You can rejoin from the start.</p><div class="actions"><button class="primary" id="leave-no" type="button">Keep walking</button><button id="leave-yes" type="button">Leave</button></div></div></div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const input = (id: string) => $<HTMLInputElement>(id);

let height = DEFAULT_HEIGHT, mode: Mode = 'camera', analyzer = new WalkAnalyzer(height), pedometer = new Pedometer(height);
let reading: Reading = { status: 'idle', prompt: 'Getting ready...', step: null, speed: null, steps: 0, distance: 0, newSteps: 0 };
let socket: RoomSocket | null = null, online = false, hostOn = false, sentKey = '', facing: 'user' | 'environment' = 'user';
let stream: MediaStream | null = null, tracker: Tracker | null = null, stopMotion: (() => void) | null = null, motionTimer = 0, running = false, lastAt = 0;
let info = { delegate: '', frames: 0 };
let sampling = false, sampleTimer = 0, gate = new FramingGate(), framed = false, ended = false;
let myName = '', myTeam = '', suggestion = funName(), celebration = '', celebrationUntil = 0, celebrationTimer = 0;
const reached = new Set<string>();
let lastLine = 'Getting ready...';
let active: null | 'walk' | 'sample' = null, session = 0, sendTimer = 0, joined = false, quiet = false, confirmOpen = false, pendingRejoin = false, lastFocus: HTMLElement | null = null;

interface Nav { km: string; d: number; sample?: boolean; from?: string; dup?: boolean }
const hs = (): Nav | null => (history.state && typeof history.state.km === 'string' ? (history.state as Nav) : null);
let cur: Nav = hs() ?? { km: '', d: 0 };
const navUrl = (km: string) => `${location.pathname}${location.search}#${km}`;
function pushNav(km: string, extra: Partial<Nav> = {}) {
  const n: Nav = { km, d: (hs()?.d ?? 0) + 1, ...extra };
  try { history.pushState(n, '', navUrl(km)); } catch { /* optional */ }
  cur = n;
}
function replaceNav(km: string, extra: Partial<Nav> = {}) {
  const n: Nav = { km, d: hs()?.d ?? 0, ...extra };
  try { history.replaceState(n, '', navUrl(km)); } catch { /* optional */ }
  cur = n;
}
const focusHeading = (el: HTMLElement | null) => { el?.setAttribute('tabindex', '-1'); el?.focus({ preventScroll: true }); };

let STEPS: readonly string[] = CODE_RE.test(code) ? ['name', 'mode'] : ['code', 'name', 'mode'];
const relayOrigin = (import.meta.env.VITE_RELAY_ORIGIN as string | undefined) || location.origin;
async function roomMissing(c: string) {
  try {
    const res = await fetch(`${relayOrigin}/rooms/${c}/status`, { signal: AbortSignal.timeout(6000) });
    return res.status === 404;
  } catch { return false; }
}
const notFound = (c: string) => `No walk found with code ${c}. Check the shared screen.`;
const ALL_STEPS = ['code', 'name', 'mode'] as const;
let at = 0;
function renderStep(i: number, focus = true) {
  at = Math.max(0, Math.min(STEPS.length - 1, i));
  const id = STEPS[at];
  $('play').hidden = true; $('over').hidden = true; $('bar').hidden = false;
  $('shell').classList.remove('wide');
  $('rejoin').hidden = !(pendingRejoin && id === 'mode');
  for (const s of ['code', 'name', 'mode']) $('s-' + s).hidden = s !== id;
  $('back').hidden = at === 0;
  $('change-code').hidden = !(id === 'name' && at === 0);
  $('sample-row').hidden = id === 'mode';
  $('dots').innerHTML = STEPS.map((_, n) => `<i class="${n < at ? 'done' : n === at ? 'now' : ''}"></i>`).join('');
  $('prog-text').textContent = `Step ${at + 1} of ${STEPS.length}`;
  document.querySelectorAll('.step-eyebrow').forEach((e) => { e.textContent = `Step ${at + 1} of ${STEPS.length}`; });
  $('prog').setAttribute('aria-label', `Step ${at + 1} of ${STEPS.length}`);
  $('code-line').hidden = !CODE_RE.test(code) || id === 'code';
  $('code-line').textContent = `Room ${code}`;
  if (focus) focusHeading($(`s-${id}`).querySelector<HTMLElement>('h1'));
}
function goStep(i: number) {
  renderStep(i);
  pushNav(STEPS[at]);
}
function showByKm(km: string) {
  if (!(ALL_STEPS as readonly string[]).includes(km)) km = STEPS[0];
  if (!STEPS.includes(km)) STEPS = [...ALL_STEPS];
  renderStep(STEPS.indexOf(km));
}
function stepBack() {
  if (at === 0) return;
  if ((hs()?.d ?? 0) > 0) history.back();
  else { renderStep(at - 1); replaceNav(STEPS[at]); }
}

input('name').value = store.get('km-name');
input('name').placeholder = suggestion;
input('team').value = cleanLabel(params.get('team') ?? store.get('km-team'));
if (store.get('km-cm')) input('cm').value = store.get('km-cm');
const syncTeam = () => { $('team-clear').hidden = !input('team').value; };
syncTeam();
input('team').addEventListener('input', syncTeam);
$('team-clear').addEventListener('click', () => { input('team').value = ''; syncTeam(); input('team').focus(); });
$('fun-name').addEventListener('click', () => { suggestion = funName(); input('name').value = suggestion; input('name').placeholder = suggestion; input('name').focus(); });
$('age').addEventListener('change', () => { const v = Number(($('age') as HTMLSelectElement).value); if (v) input('cm').value = String(Math.round(v * 100)); });

function setMode(m: Mode) {
  mode = m;
  input('mode').value = m;
  document.querySelectorAll<HTMLElement>('.opt').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === m)));
}
document.querySelectorAll<HTMLElement>('.opt').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode as Mode)));
setMode(store.get('km-mode') === 'motion' ? 'motion' : 'camera');

input('code-in').addEventListener('input', () => { const el = input('code-in'); el.value = cleanCode(el.value).slice(0, 5); $('code-err').textContent = ''; });
$('s-code').addEventListener('submit', async (e) => {
  e.preventDefault();
  const entered = cleanCode(input('code-in').value).slice(0, 5);
  if (!CODE_RE.test(entered)) { $('code-err').textContent = 'That code does not look right. It has 5 letters or numbers.'; input('code-in').focus(); return; }
  $('code-go').toggleAttribute('disabled', true);
  const missing = await roomMissing(entered);
  $('code-go').toggleAttribute('disabled', false);
  if (missing) { $('code-err').textContent = notFound(entered); input('code-in').focus(); return; }
  code = entered;
  try { history.replaceState(history.state, '', `${location.pathname}?${new URLSearchParams({ ...Object.fromEntries(params), code })}#${cur.km}`); } catch { /* optional */ }
  goStep(at + 1);
});
$('s-name').addEventListener('submit', (e) => {
  e.preventDefault();
  const typed = cleanLabel(input('name').value);
  input('name').value = typed || suggestion;
  goStep(at + 1);
});
$('s-mode').addEventListener('submit', (e) => e.preventDefault());
$('back').addEventListener('click', stepBack);
$('change-code').addEventListener('click', () => {
  STEPS = [...ALL_STEPS];
  input('code-in').value = code;
  $('code-err').textContent = '';
  renderStep(0);
  pushNav('code');
  input('code-in').focus({ preventScroll: true });
});
{
  const st = hs();
  const sampleParam = params.has('sample');
  if (st && (st.km === 'play' || st.km === 'over') && !sampleParam) {
    if (st.sample) { showByKm(st.from ?? STEPS[0]); replaceNav(STEPS[at]); }
    else if (CODE_RE.test(code)) { pendingRejoin = st.km === 'play'; showByKm('mode'); replaceNav('mode', { dup: true }); }
    else { showByKm('code'); replaceNav('code'); }
  } else if (st && (ALL_STEPS as readonly string[]).includes(st.km) && !sampleParam) {
    showByKm(st.km === 'code' && CODE_RE.test(code) ? STEPS[0] : st.km);
    cur = st;
  } else {
    renderStep(0, false);
    if (!sampleParam) { replaceNav(STEPS[0]); input(STEPS[0] === 'code' ? 'code-in' : 'name').focus({ preventScroll: true }); }
  }
}
if (CODE_RE.test(code) && !params.has('sample')) {
  const checked = code;
  void roomMissing(checked).then((missing) => {
    if (!missing || code !== checked || active || at !== 0) return;
    codeGone(checked);
  });
}

function setLink() {
  const text = sampling ? 'Sample (offline)' : !online ? 'Reconnecting' : hostOn ? 'Live' : 'Waiting for the big screen';
  $('link-text').textContent = text;
  $('link').dataset.state = sampling ? 'sample' : !online ? 'off' : hostOn ? 'live' : 'wait';
}
function setWho(name: string, colour?: string, team?: string) {
  $('who').textContent = name;
  $('avatar').textContent = initials(name);
  if (colour) { $('avatar').style.background = colour; $('avatar').style.color = inkOn(colour); }
  $('team-chip').hidden = !team;
  $('team-chip').textContent = team ?? '';
}
function setStage(s: Stage) { $('play').dataset.stage = s; }

const BAD = ['back', 'closer', 'nobody', 'frame'];
const MILESTONES: { key: string; test: (r: Reading) => boolean; say: string }[] = [
  { key: 's1', test: (r) => r.steps >= 1, say: 'First step! You are on your way.' },
  { key: 's10', test: (r) => r.steps >= 10, say: 'Nice! 10 steps' },
  { key: 's50', test: (r) => r.steps >= 50, say: '50 steps. Keep it up!' },
  { key: 's100', test: (r) => r.steps >= 100, say: '100 steps! Great walking.' },
  { key: 'd100', test: (r) => r.distance >= 100, say: '100 m done!' },
  { key: 'd500', test: (r) => r.distance >= 500, say: '500 m. Halfway to 1 km!' },
  { key: 'd1000', test: (r) => r.distance >= 1000, say: '1 km! You did it!' },
];
function celebrate(text: string) {
  celebration = text;
  celebrationUntil = Date.now() + 3500;
  clearTimeout(celebrationTimer);
  celebrationTimer = window.setTimeout(() => show(reading), 3600);
  const burst = $('burst');
  burst.innerHTML = Array.from({ length: 14 }, (_, i) => `<i style="--a:${i * 25.7}deg;--d:${50 + (i % 3) * 16}px;--h:${(i * 47) % 360}"></i>`).join('');
  burst.classList.remove('go');
  void burst.offsetWidth;
  burst.classList.add('go');
}

function codeGone(checked: string) {
  STEPS = [...ALL_STEPS];
  code = '';
  try { history.replaceState({ km: 'code', d: hs()?.d ?? 0 }, '', `${location.pathname}#code`); } catch { /* optional */ }
  cur = { km: 'code', d: hs()?.d ?? 0 };
  input('code-in').value = checked;
  renderStep(0);
  $('code-err').textContent = notFound(checked);
}

function show(r: Reading) {
  reading = r;
  const fresh = MILESTONES.filter((m) => !reached.has(m.key) && m.test(r));
  for (const m of fresh) reached.add(m.key);
  if (fresh.length) celebrate(fresh[fresh.length - 1].say);
  const banner = $('banner');
  const bad = framed && BAD.includes(r.status) && !(sampling && r.status === 'nobody');
  const celebrating = Date.now() < celebrationUntil && !bad;
  const hinted = bad && mode === 'camera';
  if (!hinted) lastLine = r.prompt;
  banner.textContent = celebrating ? celebration : hinted ? lastLine : r.prompt;
  banner.className = 'banner' + (celebrating ? ' cele' : r.status === 'ok' ? ' ok' : bad && !hinted ? ' warn' : '');
  const hint = $('hint');
  hint.hidden = !(bad && mode === 'camera');
  if (!hint.hidden) { hint.textContent = r.prompt; $('allin').hidden = true; }
  const steps = $('t-steps');
  if (steps.textContent !== String(r.steps)) { steps.textContent = String(r.steps); steps.classList.remove('pop'); void steps.offsetWidth; steps.classList.add('pop'); }
  $('t-step').innerHTML = r.step ? `${r.step.toFixed(2)} <small>m</small>` : '--';
  $('t-speed').innerHTML = `${(r.speed ?? 0).toFixed(1)} <small>m/s</small>`;
  $('t-dist').innerHTML = `${Math.round(r.distance)} <small>m</small>`;
  $('km-bar').style.width = `${Math.min(100, r.distance / 10)}%`;
  const mins = minutesPerKm(r.speed);
  $('pace').innerHTML = mins === null ? 'Walk to see your 1 km time' : `At this pace 1 km takes <b>${formatDuration(mins)}</b>`;
}

function send() {
  if (!socket || !online) return;
  const r = reading;
  const msg = { type: 'stats', mode, status: r.status, step: Math.round((r.step ?? 0) * 1000) / 1000, speed: Math.round((r.speed ?? 0) * 100) / 100, steps: r.steps, dist: Math.round(r.distance * 10) / 10 };
  const key = JSON.stringify(msg);
  if (key === sentKey && Date.now() - lastAt < 2000) return;
  if (socket.send(msg)) { sentKey = key; lastAt = Date.now(); }
}

function renderFraming(g: GateResult) {
  const c = g.check;
  for (const [id, ok] of [['head', c.head], ['hips', c.hips], ['feet', c.feet]] as const) $('chk-' + id).classList.toggle('ok', ok);
  const msg = FRAME_MESSAGES[c.hint];
  const panel = $('frame-panel');
  panel.dataset.state = c.ready ? 'good' : c.hint === 'nobody' ? 'idle' : 'warn';
  if ($('frame-msg').textContent !== msg) $('frame-msg').textContent = msg;
  $('hold-bar').style.width = `${Math.round(g.progress * 100)}%`;
  $('cam').classList.toggle('ready', c.ready);
  const status = c.ready ? 'walk' : c.hint === 'nobody' ? 'nobody' : 'back';
  if (reading.status !== status) reading = { ...reading, status, prompt: msg };
}

function onFrame(f: PoseFrame) {
  if (mode === 'camera' && !framed) {
    const g = gate.push(f);
    renderFraming(g);
    drawSkeleton(f, g.check.ready);
    if (!g.framed) return;
    framed = true;
    let r = reading;
    for (const fr of g.replay) r = analyzer.push(fr);
    $('cam').classList.remove('ready');
    $('cam').classList.add('framed');
    setStage('live');
    if ($('hint').hidden) $('allin').hidden = false;
    setTimeout(() => { $('allin').hidden = true; }, 2200);
    show(r);
    return;
  }
  show(analyzer.push(f));
  drawSkeleton(f, reading.status === 'ok');
}

const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [11, 13], [13, 15], [12, 14], [14, 16]];
function drawSkeleton(f: PoseFrame, good: boolean) {
  const c = $<HTMLCanvasElement>('overlay');
  if (c.width !== f.width || c.height !== f.height) {
    c.width = f.width; c.height = f.height;
    $('cam').style.setProperty('--ar', String(f.width / f.height));
  }
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, c.width, c.height);
  if (!f.lm) return;
  if (sampling) {
    g.fillStyle = '#ffffff22';
    g.fillRect(0, f.height * 0.95, f.width, 3);
  }
  g.lineWidth = Math.max(3, f.width / 160);
  g.strokeStyle = good ? '#2ee6a6' : '#ffb703';
  g.lineCap = 'round';
  for (const [a, b] of BONES) {
    const p = f.lm[a], q = f.lm[b];
    if (p.visibility < 0.5 || q.visibility < 0.5) continue;
    g.beginPath(); g.moveTo(p.x * f.width, p.y * f.height); g.lineTo(q.x * f.width, q.y * f.height); g.stroke();
  }
  if (sampling && f.lm[0].visibility > 0.5) {
    const n = f.lm[0], r = f.width / 40;
    g.beginPath(); g.arc(n.x * f.width, n.y * f.height, r, 0, Math.PI * 2); g.stroke();
  }
}

function showError(kind: 'camera' | 'tracker' | 'motion', text: string) {
  setStage('error');
  focusHeading($('err-title'));
  $('err-title').textContent = kind === 'camera' ? 'We cannot see the camera' : kind === 'tracker' ? 'The body tracker did not start' : 'Motion is not available';
  $('err-text').textContent = text;
  const actions = $('err-actions');
  actions.innerHTML = '';
  const add = (label: string, fn: () => void, primary = false) => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.className = primary ? 'primary' : '';
    b.addEventListener('click', fn);
    actions.append(b);
  };
  if (kind === 'motion') {
    add('Use camera instead', () => switchMode('camera'), true);
    add('Try again', () => switchMode('motion'));
  } else {
    add('Use Motion instead', () => switchMode('motion'), true);
    add('Try again', () => switchMode('camera'));
  }
}

function stopCamera() {
  running = false;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}
function switchMode(m: Mode) {
  store.set('km-mode', m);
  setMode(m);
  $('play').classList.toggle('nocam', m === 'motion');
  $('cam-col').hidden = m === 'motion';
  $('flip').hidden = m === 'motion';
  $('motion-note').hidden = m !== 'motion';
  $('err-actions').innerHTML = '';
  if (m === 'motion') {
    stopCamera();
    setStage('live');
    void startMotionMode();
  } else {
    stopMotion?.(); stopMotion = null;
    clearInterval(motionTimer);
    framed = false;
    gate = new FramingGate();
    analyzer = new WalkAnalyzer(height);
    setStage('framing');
    $('cam').classList.remove('framed');
    void startCamera();
  }
}

async function startCamera() {
  const sid = session;
  stream?.getTracks().forEach((t) => t.stop());
  $('off').hidden = true;
  if (!framed) $('frame-msg').textContent = 'Starting the camera...';
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  } catch {
    if (sid !== session) return;
    showError('camera', 'Allow camera access in your browser, then try again. Or count your steps with the movement of your phone instead.');
    return;
  }
  $('cam').classList.toggle('flip', facing === 'user');
  if (sid !== session) { stopCamera(); return; }
  const video = $<HTMLVideoElement>('video');
  video.srcObject = stream;
  await video.play().catch(() => {});
  tracker ??= new Tracker();
  if (!framed) $('frame-msg').textContent = 'Loading the body tracker...';
  try { await tracker.load(); } catch {
    if (sid !== session) return;
    showError('tracker', 'This browser could not load the body tracker. You can count your steps with the movement of your phone instead.');
    return;
  }
  if (sid !== session) return;
  info.delegate = tracker.delegate;
  if (running) return;
  running = true;
  if (!framed) $('frame-msg').textContent = FRAME_MESSAGES.nobody;
  let lastTime = -1;
  const loop = async () => {
    if (!running || sid !== session) return;
    if (video.readyState >= 2 && video.videoWidth && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      try { onFrame(await tracker!.detect(video, performance.now())); info.frames = tracker!.frames; } catch { /* skip a bad frame */ }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

async function startMotionMode() {
  const sid = session;
  show({ ...reading, status: 'idle', prompt: 'Carry the phone and walk.' });
  try {
    const stop = await startMotion(pedometer, () => {
      show({ status: pedometer.walking ? 'ok' : 'walk', prompt: pedometer.walking ? 'Nice walking!' : 'Walk with the phone in your hand or pocket.', step: pedometer.stepLength, speed: pedometer.speed, steps: pedometer.steps, distance: pedometer.distance, newSteps: 1 });
    });
    if (sid !== session) { stop(); return; }
    stopMotion = stop;
    clearInterval(motionTimer);
    motionTimer = window.setInterval(() => {
      if (pedometer.steps === 0 && !pedometer.walking) return;
      show({ ...reading, status: pedometer.walking ? 'ok' : 'walk', prompt: pedometer.walking ? 'Nice walking!' : 'Keep walking.', speed: pedometer.speed, step: pedometer.stepLength, steps: pedometer.steps, distance: pedometer.distance });
    }, 500);
  } catch (e) {
    if (sid !== session) return;
    showError('motion', (e as Error).message || 'The motion sensors are not available here. Try the camera instead.');
  }
}

function onMessage(m: Wire) {
  if (m.type === 'welcome') {
    joined = true;
    myName = String(m.name);
    setWho(myName, String(m.color), typeof m.team === 'string' ? m.team : m.team === null ? undefined : myTeam || undefined);
    hostOn = m.host === true;
    try { sessionStorage.setItem('km-resume:' + code, String(m.resume)); } catch { /* optional */ }
    setLink();
  } else if (m.type === 'host') { hostOn = m.on === true; setLink(); }
  else if (m.type === 'state') {
    const p = PROMPTS[Number((m.state as { prompt: number }).prompt)];
    if (p) { $('teach').hidden = false; $('teach').innerHTML = `<span>Teacher:</span> ${p.say.replace(/[<>&]/g, '')}`; }
  } else if (m.type === 'reset') {
    analyzer.reset(); pedometer.reset(); sentKey = ''; reached.clear(); celebrationUntil = 0;
    show({ ...reading, steps: 0, distance: 0, speed: null, step: null });
  }
}

function enterPlay(name: string) {
  $('s-code').hidden = true; $('s-name').hidden = true; $('s-mode').hidden = true;
  $('bar').hidden = true; $('sample-row').hidden = true;
  $('play').hidden = false;
  $('shell').classList.add('wide');
  setWho(name, undefined, myTeam);
  setLink();
}

function begin() {
  pendingRejoin = false;
  $('rejoin').hidden = true;
  height = clampHeight(Number(input('cm').value) / 100);
  const name = cleanLabel(input('name').value) || suggestion;
  myName = name;
  myTeam = cleanLabel(input('team').value);
  store.set('km-name', name);
  store.set('km-team', myTeam);
  store.set('km-cm', String(Math.round(height * 100)));
  store.set('km-mode', input('mode').value);
  mode = input('mode').value as Mode;
  analyzer = new WalkAnalyzer(height);
  pedometer = new Pedometer(height);
  active = 'walk';
  joined = false;
  ended = false;
  session++;
  pushNav('play');
  enterPlay(name);
  focusHeading($('play-title'));
  $('play').classList.toggle('nocam', mode === 'motion');
  $('cam-col').hidden = mode === 'motion';
  $('flip').hidden = mode === 'motion';
  $('motion-note').hidden = mode !== 'motion';
  setStage(mode === 'motion' ? 'live' : 'framing');
  socket = new RoomSocket(() => {
    let key = '';
    try { key = sessionStorage.getItem('km-resume:' + code) || ''; } catch { /* optional */ }
    return streamUrl(code, { role: 'player', name, ...(myTeam ? { team: myTeam } : {}), ...(key ? { resume: key } : {}) });
  }, onMessage, (on, final) => {
    online = on;
    if (final) { endWalk(); return; }
    setLink();
  });
  clearInterval(sendTimer);
  sendTimer = window.setInterval(send, 250);
  try { (navigator as unknown as { wakeLock?: { request(t: string): Promise<unknown> } }).wakeLock?.request('screen').catch(() => {}); } catch { /* optional */ }
  show({ ...reading, prompt: 'Getting ready...' });
  if (mode === 'motion') void startMotionMode();
  else if (noCamera) { $('frame-msg').textContent = FRAME_MESSAGES.nobody; }
  else void startCamera();
}

function endWalk() {
  if (!joined && active === 'walk') { stopPlay(); codeGone(code); return; }
  const sum = reading.steps ? `You walked ${reading.steps} steps and ${Math.round(reading.distance)} m.` : 'Thanks for joining.';
  stopPlay();
  ended = true;
  $('play').hidden = true;
  $('over').hidden = false;
  $('bar').hidden = true;
  $('over-sum').textContent = sum;
  replaceNav('over');
  focusHeading($('over-title'));
}

function resetPlayUI() {
  reading = { status: 'idle', prompt: 'Getting ready...', step: null, speed: null, steps: 0, distance: 0, newSteps: 0 };
  framed = false; gate = new FramingGate(); sampling = false; sentKey = ''; lastLine = reading.prompt;
  reached.clear(); celebrationUntil = 0; clearTimeout(celebrationTimer);
  $('cam').className = 'cam';
  $('video').hidden = false;
  $<HTMLVideoElement>('video').srcObject = null;
  for (const id of ['sample-tag', 'sample-stop', 'hint', 'allin', 'off', 'teach']) $(id).hidden = true;
  $('flip').hidden = false;
  $('play').classList.remove('nocam');
  $('cam-col').hidden = false;
  $('motion-note').hidden = true;
  $('err-actions').innerHTML = '';
  $('avatar').style.background = '';
  $('avatar').style.color = '';
  ['head', 'hips', 'feet'].forEach((k) => $('chk-' + k).classList.remove('ok'));
  $('hold-bar').style.width = '0';
  $('frame-panel').dataset.state = 'idle';
  $('frame-msg').textContent = 'Getting ready...';
  $('team-chip').hidden = true;
  setStage('framing');
  show(reading);
}

function stopPlay() {
  session++;
  active = null;
  clearInterval(sendTimer); clearInterval(sampleTimer); clearInterval(motionTimer);
  socket?.close(); socket = null; online = false; hostOn = false;
  stopCamera();
  stopMotion?.(); stopMotion = null;
  resetPlayUI();
}

function openConfirm() {
  if (confirmOpen) return;
  confirmOpen = true;
  lastFocus = document.activeElement as HTMLElement | null;
  $('leave-dialog').hidden = false;
  $('leave-no').focus();
}
function closeConfirm() {
  if (!confirmOpen) return;
  confirmOpen = false;
  $('leave-dialog').hidden = true;
  lastFocus?.focus({ preventScroll: true });
}
function leave() {
  closeConfirm();
  quiet = true;
  if ((hs()?.d ?? 0) > 0) { history.back(); return; }
  quiet = false;
  const from = cur.from;
  stopPlay();
  try { history.replaceState(history.state, '', `${location.pathname}${location.search.replace(/([?&])sample=1&?/, '$1').replace(/[?&]$/, '')}`); } catch { /* optional */ }
  params.delete('sample');
  showByKm(from ?? STEPS[0]);
  replaceNav(STEPS[at]);
}
window.addEventListener('popstate', (e) => {
  const prev = cur;
  const n: Nav = e.state && typeof e.state.km === 'string' ? (e.state as Nav) : { km: STEPS[0], d: 0 };
  cur = n;
  if (active === 'walk' && !quiet && $('play').dataset.stage !== 'error') {
    pushNav('play');
    if (confirmOpen) closeConfirm(); else openConfirm();
    return;
  }
  quiet = false;
  closeConfirm();
  if (active) stopPlay();
  if (n.km === 'play' || n.km === 'over') {
    showByKm(n.from ?? 'mode');
    replaceNav(STEPS[at]);
    return;
  }
  if (prev.dup && n.km === prev.km) { history.back(); return; }
  showByKm(n.km);
});
document.addEventListener('keydown', (e) => {
  if (!confirmOpen) return;
  if (e.key === 'Escape') { e.preventDefault(); closeConfirm(); }
  else if (e.key === 'Tab') {
    const a = $('leave-no'), b = $('leave-yes');
    if (e.shiftKey && document.activeElement === a) { e.preventDefault(); b.focus(); }
    else if (!e.shiftKey && document.activeElement === b) { e.preventDefault(); a.focus(); }
  }
});
$('leave').addEventListener('click', () => { if (active === 'walk' && $('play').dataset.stage !== 'error') openConfirm(); else leave(); });
$('leave-no').addEventListener('click', closeConfirm);
$('leave-yes').addEventListener('click', leave);

function beginSample() {
  const direct = params.has('sample');
  const from = STEPS[at];
  height = clampHeight(Number(input('cm').value) / 100);
  analyzer = new WalkAnalyzer(height);
  sampling = true;
  active = 'sample';
  session++;
  if (direct && !hs()) {
    const clean = new URLSearchParams(location.search);
    clean.delete('sample');
    const q = clean.toString();
    const n: Nav = { km: STEPS[0], d: 0 };
    try { history.replaceState(n, '', `${location.pathname}${q ? `?${q}` : ''}#${n.km}`); } catch { /* optional */ }
    cur = n;
    pushNav('play', { sample: true, from: STEPS[0] });
  } else pushNav('play', { sample: true, from });
  mode = 'camera';
  const walker = new ScriptedWalker(height, height * 0.42, 2);
  enterPlay('Sample walker');
  focusHeading($('play-title'));
  $('avatar').style.background = 'var(--brand)';
  $('avatar').style.color = '#fff';
  setStage('framing');
  $('video').hidden = true;
  $('off').hidden = true;
  $('cam').classList.remove('flip');
  $('cam').classList.add('sampled');
  $('flip').hidden = true;
  $('sample-tag').hidden = false;
  $('sample-stop').hidden = false;
  $('frame-msg').textContent = FRAME_MESSAGES.nobody;
  show({ ...reading, status: 'walk', prompt: 'Walk sideways across the view, at least 5 steps.' });
  let last = performance.now();
  sampleTimer = window.setInterval(() => {
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const f = walker.next(dt);
    if (f) onFrame(f);
    else onFrame({ t: walker.time, width: 640, height: 480, lm: null });
  }, 33);
}
$('go').addEventListener('click', begin);
$('sample-walk').addEventListener('click', beginSample);
$('sample-stop').addEventListener('click', leave);
$('again').addEventListener('click', () => {
  STEPS = [...ALL_STEPS];
  code = '';
  input('code-in').value = '';
  $('code-err').textContent = '';
  try { history.replaceState(history.state, '', `${location.pathname}#code`); } catch { /* optional */ }
  renderStep(0);
  replaceNav('code');
});
if (params.has('sample')) beginSample();
$('flip').addEventListener('click', () => { facing = facing === 'user' ? 'environment' : 'user'; void startCamera(); });
window.addEventListener('pagehide', () => { running = false; clearInterval(sampleTimer); socket?.close(); stream?.getTracks().forEach((t) => t.stop()); stopMotion?.(); });

if (testMode) {
  (window as unknown as Record<string, unknown>).__kmwalk = {
    feed(frames: PoseFrame[]) { for (const f of frames) onFrame(f); return reading; },
    get info() { return { ...info, status: reading.status, online: online && hostOn, framed, ended, screen: cur.km }; },
    get reading() { return reading; },
  };
}
