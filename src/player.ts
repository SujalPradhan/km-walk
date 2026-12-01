import { WalkAnalyzer } from './core/analyzer.ts';
import { ADULT_HEIGHT, clampHeight, DEFAULT_HEIGHT, HEIGHT_BY_AGE } from './core/height.ts';
import { formatDuration, minutesPerKm } from './core/kilometre.ts';
import { Pedometer } from './core/pedometer.ts';
import { ScriptedWalker } from './core/samplewalk.ts';
import { PROMPTS } from './core/prompts.ts';
import type { PoseFrame, Reading, Status } from './core/types.ts';
import { RoomSocket, streamUrl, type Wire } from './net.ts';
import { startMotion } from './motion.ts';
import { Tracker } from './vision.ts';

type Mode = 'camera' | 'motion';
const params = new URLSearchParams(location.search);
const code = (params.get('code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const local = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const testMode = local && params.has('test');
const noCamera = testMode && params.has('nocam');
const store = {
  get: (k: string) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* optional */ } },
};
const ages = Object.entries(HEIGHT_BY_AGE).map(([age, h]) => `<option value="${h}">${age === '9' ? 'Age 9 (grade 4)' : `Age ${age}`} - ${h.toFixed(2)} m</option>`).join('');

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
<section class="form" id="form">
  <h1>Join the walk</h1>
  <p class="lead-line" id="lead-form">Type your name and height, then press Start. Your phone will watch you walk.</p>
  <p id="code-line"></p>
  <label id="code-wrap" hidden>Room code<input id="code-in" maxlength="5" autocomplete="off" autocapitalize="characters" spellcheck="false"></label>
  <label>Your name<input id="name" maxlength="18" autocomplete="off" placeholder="Pick a name or leave blank"></label>
  <div class="row">
    <label>Age<select id="age"><option value="">Pick</option>${ages}<option value="${ADULT_HEIGHT}">Adult - ${ADULT_HEIGHT.toFixed(2)} m</option></select></label>
    <label>Height (cm)<input id="cm" type="number" inputmode="numeric" min="80" max="220" value="${Math.round(DEFAULT_HEIGHT * 100)}"></label>
  </div>
  <label>How should I measure you?<select id="mode"><option value="camera">Camera: put the phone far away</option><option value="motion">Motion: carry the phone</option></select></label>
  <button class="primary go" id="go">Start</button>
  <button class="try" id="sample-walk">Try a sample walk</button>
  <details><summary>Details: what is measured</summary><p>Camera mode finds your ankles and hips and measures your step length from the gap between your ankles, scaled by your height. Motion mode counts steps from the phone's movement. No video leaves your phone.</p></details>
</section>
<section id="live" hidden>
  <div class="p-top"><span><i id="dot"></i><b id="who">Joining...</b></span><span class="link" id="link">Connecting</span></div>
  <p class="lead-line" id="lead">Prop your phone 3 to 5 m away, then walk across the view.</p>
  <div class="cam" id="cam"><video id="video" playsinline muted autoplay></video><canvas id="overlay"></canvas><p class="off" id="off" hidden></p></div>
  <div class="sample-tag" id="sample-tag" hidden>Sample walk: a made-up walker stands in for the camera. Nothing is sent.</div>
  <div class="banner" id="banner">Getting ready...</div>
  <div class="tiles">
    <div class="tile"><b id="t-steps">0</b><span>steps</span></div>
    <div class="tile"><b id="t-step">--</b><span>step length</span></div>
    <div class="tile"><b id="t-speed">0.0 <small>m/s</small></b><span>speed</span></div>
    <div class="tile"><b id="t-dist">0 <small>m</small></b><span>walked</span></div>
  </div>
  <div class="pace2" id="pace"></div>
  <div class="teach" id="teach" hidden></div>
  <div class="p-actions"><button id="flip">Switch camera</button><button id="sample-stop" hidden>Stop sample</button></div>
</section>
<div class="over" id="over" hidden>The walk has ended. Scan the shared screen to join the next one.</div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const input = (id: string) => $<HTMLInputElement>(id);
let height = DEFAULT_HEIGHT, mode: Mode = 'camera', analyzer = new WalkAnalyzer(height), pedometer = new Pedometer(height);
let reading: Reading = { status: 'idle', prompt: 'Getting ready...', step: null, speed: null, steps: 0, distance: 0, newSteps: 0 };
let socket: RoomSocket | null = null, online = false, hostOn = false, sentKey = '', facing: 'user' | 'environment' = 'user';
let stream: MediaStream | null = null, tracker: Tracker | null = null, stopMotion: (() => void) | null = null, running = false, lastAt = 0;
let info = { delegate: '', frames: 0 };
let sampling = false;

input('name').value = store.get('km-name');
if (store.get('km-cm')) input('cm').value = store.get('km-cm');
$('age').addEventListener('change', () => { const v = Number(($('age') as HTMLSelectElement).value); if (v) input('cm').value = String(Math.round(v * 100)); });

if (!/^[A-HJ-NP-Z2-9]{5}$/.test(code)) {
  $('code-wrap').hidden = false;
  $('code-line').textContent = 'Type the code from the shared screen, or scan its QR code.';
} else {
  $('code-line').textContent = `Room ${code}`;
}

function show(r: Reading) {
  reading = r;
  const banner = $('banner');
  banner.textContent = r.prompt;
  banner.className = 'banner' + (r.status === 'ok' ? ' ok' : ['back', 'closer', 'nobody', 'frame'].includes(r.status) ? ' warn' : '');
  $('t-steps').textContent = String(r.steps);
  $('t-step').innerHTML = r.step ? `${r.step.toFixed(2)} <small>m</small>` : '--';
  $('t-speed').innerHTML = `${(r.speed ?? 0).toFixed(1)} <small>m/s</small>`;
  $('t-dist').innerHTML = `${Math.round(r.distance)} <small>m</small>`;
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

function onFrame(frame: PoseFrame) {
  show(analyzer.push(frame));
  drawSkeleton(frame);
}

const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [23, 25], [25, 27], [24, 26], [26, 28], [11, 13], [13, 15], [12, 14], [14, 16]];
function drawSkeleton(f: PoseFrame) {
  const c = $<HTMLCanvasElement>('overlay');
  if (c.width !== f.width || c.height !== f.height) { c.width = f.width; c.height = f.height; }
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, c.width, c.height);
  if (!f.lm) return;
  if (sampling) {
    g.fillStyle = '#ffffff22';
    g.fillRect(0, f.height * 0.95, f.width, 3);
  }
  g.lineWidth = Math.max(3, f.width / 160);
  g.strokeStyle = reading.status === 'ok' ? '#2ee6a6' : '#ffb703';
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

async function startCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 } }, audio: false });
  } catch {
    $('off').hidden = false;
    $('off').textContent = 'Allow the camera to measure your steps, or choose Motion instead.';
    return;
  }
  $('off').hidden = true;
  $('cam').classList.toggle('flip', facing === 'user');
  const video = $<HTMLVideoElement>('video');
  video.srcObject = stream;
  await video.play().catch(() => {});
  tracker ??= new Tracker();
  show({ ...reading, status: 'idle', prompt: 'Loading the body tracker...' });
  try { await tracker.load(); } catch {
    $('off').hidden = false;
    $('off').textContent = 'The body tracker could not load. Choose Motion instead.';
    return;
  }
  info.delegate = tracker.delegate;
  if (running) return;
  running = true;
  let lastTime = -1;
  const loop = async () => {
    if (!running) return;
    if (video.readyState >= 2 && video.videoWidth && video.currentTime !== lastTime) {
      lastTime = video.currentTime;
      try { onFrame(await tracker!.detect(video, performance.now())); info.frames = tracker!.frames; } catch { /* skip a bad frame */ }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

async function startMotionMode() {
  $('cam').hidden = true;
  $('flip').hidden = true;
  show({ ...reading, status: 'idle', prompt: 'Carry the phone and walk.' });
  try {
    stopMotion = await startMotion(pedometer, () => {
      show({ status: pedometer.walking ? 'ok' : 'walk', prompt: pedometer.walking ? 'Nice walking!' : 'Walk with the phone in your hand or pocket.', step: pedometer.stepLength, speed: pedometer.speed, steps: pedometer.steps, distance: pedometer.distance, newSteps: 1 });
    });
    setInterval(() => {
      if (pedometer.steps === 0 && !pedometer.walking) return;
      show({ ...reading, status: pedometer.walking ? 'ok' : 'walk', prompt: pedometer.walking ? 'Nice walking!' : 'Keep walking.', speed: pedometer.speed, step: pedometer.stepLength, steps: pedometer.steps, distance: pedometer.distance });
    }, 500);
  } catch (e) {
    show({ ...reading, status: 'idle', prompt: (e as Error).message || 'Motion sensors are not available here.' });
  }
}

function onMessage(m: Wire) {
  if (m.type === 'welcome') {
    $('who').textContent = String(m.name);
    $('dot').style.background = String(m.color);
    hostOn = m.host === true;
    try { sessionStorage.setItem('km-resume:' + code, String(m.resume)); } catch { /* optional */ }
    link();
  } else if (m.type === 'host') { hostOn = m.on === true; link(); }
  else if (m.type === 'state') {
    const p = PROMPTS[Number((m.state as { prompt: number }).prompt)];
    if (p) { $('teach').hidden = false; $('teach').innerHTML = `<span>Teacher:</span> ${p.say.replace(/[<>&]/g, '')}`; }
  } else if (m.type === 'reset') {
    analyzer.reset(); pedometer.reset(); sentKey = '';
    show({ ...reading, steps: 0, distance: 0, speed: null, step: null });
  }
}
function link() {
  const el = $('link');
  el.textContent = !online ? 'Reconnecting' : hostOn ? 'Live' : 'Waiting for the big screen';
  el.classList.toggle('live', online && hostOn);
}

function begin() {
  const entered = (input('code-in').value || code).toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!/^[A-HJ-NP-Z2-9]{5}$/.test(entered)) { $('code-line').textContent = 'That code does not look right. It has 5 letters or numbers.'; return; }
  if (entered !== code) { location.search = `?code=${entered}`; return; }
  height = clampHeight(Number(input('cm').value) / 100);
  const name = input('name').value.trim();
  store.set('km-name', name);
  store.set('km-cm', String(Math.round(height * 100)));
  mode = ($('mode') as unknown as HTMLSelectElement).value as Mode;
  analyzer = new WalkAnalyzer(height);
  pedometer = new Pedometer(height);
  $('form').hidden = true;
  $('live').hidden = false;
  $('who').textContent = name || 'Joining...';
  socket = new RoomSocket(() => {
    let key = '';
    try { key = sessionStorage.getItem('km-resume:' + code) || ''; } catch { /* optional */ }
    return streamUrl(code, { role: 'player', ...(name ? { name } : {}), ...(key ? { resume: key } : {}) });
  }, onMessage, (on, final) => {
    online = on;
    if (final) { $('live').hidden = true; $('over').hidden = false; socket?.close(); return; }
    link();
  });
  setInterval(send, 250);
  try { (navigator as unknown as { wakeLock?: { request(t: string): Promise<unknown> } }).wakeLock?.request('screen').catch(() => {}); } catch { /* optional */ }
  show({ ...reading, prompt: 'Getting ready...' });
  if (mode === 'motion') void startMotionMode();
  else if (noCamera) show({ ...reading, status: 'walk', prompt: PROMPTS[0].sub });
  else void startCamera();
}
function beginSample() {
  height = clampHeight(Number(input('cm').value) / 100);
  analyzer = new WalkAnalyzer(height);
  sampling = true;
  const walker = new ScriptedWalker(height, height * 0.42, 2);
  $('form').hidden = true;
  $('live').hidden = false;
  $('who').textContent = 'Sample walker';
  $('link').textContent = 'Sample (offline)';
  $('lead').textContent = 'This is what the camera would see. Watch the steps, stride and metres grow.';
  $('video').hidden = true;
  $('off').hidden = true;
  $('cam').classList.remove('flip');
  $('cam').classList.add('sampled');
  $('flip').hidden = true;
  $('sample-tag').hidden = false;
  $('sample-stop').hidden = false;
  show({ ...reading, status: 'walk', prompt: 'Walk sideways across the view, at least 5 steps.' });
  let last = performance.now();
  setInterval(() => {
    const now = performance.now(), dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    const f = walker.next(dt);
    if (f) onFrame(f);
    else { show(analyzer.push({ t: walker.time, width: 640, height: 480, lm: null })); $<HTMLCanvasElement>('overlay').getContext('2d')!.clearRect(0, 0, 640, 480); }
  }, 33);
}
$('go').addEventListener('click', begin);
$('sample-walk').addEventListener('click', beginSample);
$('sample-stop').addEventListener('click', () => { location.href = location.pathname + location.search.replace(/[?&]sample=1/, ''); });
if (params.has('sample')) beginSample();
$('flip').addEventListener('click', () => { facing = facing === 'user' ? 'environment' : 'user'; void startCamera(); });
window.addEventListener('pagehide', () => { running = false; socket?.close(); stream?.getTracks().forEach((t) => t.stop()); stopMotion?.(); });

if (testMode) {
  (window as unknown as Record<string, unknown>).__kmwalk = {
    feed(frames: PoseFrame[]) { for (const f of frames) onFrame(f); return reading; },
    get info() { return { ...info, status: reading.status, online: online && hostOn }; },
    get reading() { return reading; },
  };
}
