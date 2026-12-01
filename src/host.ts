import QRCode from 'qrcode';
import { compare, fastest, formatDistance, formatDuration, KM, minutesPerKm, progress, totalDistance } from './core/kilometre.ts';
import { PROMPTS } from './core/prompts.ts';
import { createRoom, joinLink, RoomSocket, streamUrl, type RoomInfo, type Wire } from './net.ts';

interface Person { id: string; name: string; color: string; on: boolean; mode: string; status: string; step: number; speed: number; steps: number; dist: number; at: number }

const LIVE_MS = 4000, MAX_SPEED = 3;

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
<header class="top">
  <h1>Kilometre <span>Walk</span></h1>
  <span class="seg" id="mode"><button data-mode="class" class="on">Class</button><button data-mode="team">Team</button></span>
  <label class="goal" id="goal" hidden>Goal <input id="goal-km" type="number" min="0.1" max="1000" step="0.5" value="5"> km</label>
  <span class="grow"></span>
  <span class="conn" id="conn">Connecting...</span>
  <button id="reset">Start again</button>
</header>
<section class="stage">
  <div class="total" id="total">
    <div class="total-head"><b id="total-label">Class total</b><span class="big" id="total-num">0 <small>m</small></span></div>
    <div class="bar" id="bar"><div class="fill" id="fill"></div><span class="end" id="bar-end">1 km</span></div>
    <div class="compare" id="compare">Everyone walks together to fill the kilometre.</div>
  </div>
  <div class="cards" id="cards"><div class="empty" id="empty">Scan the code to join the walk</div></div>
</section>
<aside class="side">
  <div class="join"><canvas id="qr" width="260" height="260"></canvas><div><div class="code" id="code">-----</div><small id="join-url">Scan, or open the link and type the code</small></div></div>
  <div class="prompts">
    <h2>Teacher</h2>
    <div class="steps" id="steps"></div>
    <div class="say" id="say"></div>
    <div class="sub" id="sub"></div>
    <div class="answer" id="answer" hidden></div>
    <button id="reveal" hidden>Show the answer</button>
    <div class="nav"><button id="prev">Back</button><button id="next" class="primary">Next</button></div>
  </div>
</aside>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const people = new Map<string, Person>();
const cards = new Map<string, HTMLElement>();
let prompt = 0, teamMode = false, goalKm = 5, socket: RoomSocket | null = null, room: RoomInfo | null = null, revealed = false, queued = false;

const GAUGE = Math.PI * 80;
const cardHtml = (p: Person) => `
  <div class="who"><i></i><span></span><em class="badge" hidden></em></div>
  <svg class="gauge" viewBox="0 0 200 112" aria-hidden="true"><path class="track" d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke-width="16" stroke-linecap="round"/><path class="arc" d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke-width="16" stroke-linecap="round" stroke-dasharray="${GAUGE}" stroke-dashoffset="${GAUGE}"/><text class="v" x="100" y="86" text-anchor="middle">0.0</text><text class="u" x="100" y="106" text-anchor="middle">metres per second</text></svg>
  <div class="nums"><div><b data-k="step">--</b><span>step (m)</span></div><div><b data-k="steps">0</b><span>steps</span></div><div><b data-k="dist">0</b><span>walked</span></div></div>
  <div class="pace"></div>`;

function live(p: Person) { return p.on && performance.now() - p.at < LIVE_MS; }

function renderCards() {
  const walkers = [...people.values()].map((p) => ({ id: p.id, distance: p.dist, speed: live(p) ? p.speed : null, live: live(p) }));
  const best = fastest(walkers);
  $('empty').hidden = people.size > 0;
  for (const p of people.values()) {
    let el = cards.get(p.id);
    if (!el) {
      el = document.createElement('article');
      el.className = 'card';
      el.dataset.id = p.id;
      el.innerHTML = cardHtml(p);
      el.querySelector('.who span')!.textContent = p.name;
      $('cards').appendChild(el);
      cards.set(p.id, el);
    }
    const on = live(p), speed = on ? p.speed : 0, gone = !p.on;
    el.style.setProperty('--c', p.color);
    el.classList.toggle('gone', gone);
    el.classList.toggle('fastest', best === p.id);
    const badge = el.querySelector<HTMLElement>('.badge')!;
    badge.hidden = !gone && best !== p.id;
    badge.textContent = gone ? 'Left' : 'Fastest right now';
    badge.classList.toggle('left', gone);
    el.querySelector('.arc')!.setAttribute('stroke-dashoffset', String(GAUGE * (1 - Math.min(speed / MAX_SPEED, 1))));
    el.querySelector('.v')!.textContent = speed.toFixed(1);
    el.querySelector('[data-k=step]')!.textContent = p.step > 0 ? p.step.toFixed(2) : '--';
    el.querySelector('[data-k=steps]')!.textContent = String(p.steps);
    el.querySelector('[data-k=dist]')!.textContent = p.dist >= 1000 ? `${(p.dist / 1000).toFixed(2)} km` : `${Math.round(p.dist)} m`;
    const mins = minutesPerKm(speed);
    el.querySelector('.pace')!.innerHTML = gone ? 'Walked ' + formatDistance(p.dist) : mins === null ? `<span class="hint">${hint(p)}</span>` : `At this pace 1 km takes<b>${formatDuration(mins)}</b>`;
  }
}

function hint(p: Person) {
  if (!live(p)) return 'Waiting for numbers';
  return ({ back: 'Needs to move further back', closer: 'Needs to move closer', nobody: 'Not in the camera yet', frame: 'Stay in the view', walk: 'Walk five steps across', ok: 'Standing still' } as Record<string, string>)[p.status] ?? 'Start walking';
}

function renderTotal() {
  const total = totalDistance([...people.values()].map((p) => ({ distance: p.dist })));
  const goal = teamMode ? goalKm * 1000 : KM, pr = progress(total, goal);
  $('total').classList.toggle('done', pr.done);
  $('total-label').textContent = teamMode ? 'Team total' : 'Class total';
  $('total-num').innerHTML = teamMode ? `${(total / 1000).toFixed(2)} <small>of ${goalKm} km</small>` : `${Math.round(total)} <small>of 1000 m</small>`;
  $('fill').style.width = `${pr.fraction * 100}%`;
  $('bar-end').textContent = pr.done ? (teamMode ? 'Goal reached!' : 'A whole kilometre!') : teamMode ? `${goalKm} km` : '1 km';
  const bar = $('bar');
  if (!bar.querySelector('.tick')) for (const f of [0.25, 0.5, 0.75]) { const t = document.createElement('i'); t.className = 'tick'; t.style.left = `${f * 100}%`; bar.appendChild(t); }
  const c = compare(total);
  $('compare').innerHTML = c ? `That is <em>${c.text}</em>${pr.done ? '' : ` &middot; ${formatDistance(pr.remaining)} to go`}` : 'Everyone walks together to fill the kilometre.';
}

function renderPrompts() {
  const p = PROMPTS[prompt];
  $('steps').innerHTML = PROMPTS.map((_, i) => `<button data-i="${i}" class="${i === prompt ? 'on' : i < prompt ? 'past' : ''}">${i + 1}</button>`).join('');
  $('say').textContent = p.say;
  $('sub').textContent = p.sub;
  const hasAnswer = 'answer' in p;
  $('reveal').hidden = !hasAnswer || revealed;
  $('answer').hidden = !hasAnswer || !revealed;
  if (hasAnswer) $('answer').textContent = `1000 m / 0.25 m = ${p.answer!()}`;
  ($('prev') as HTMLButtonElement).disabled = prompt === 0;
  ($('next') as HTMLButtonElement).disabled = prompt === PROMPTS.length - 1;
}

function render() { queued = false; renderCards(); renderTotal(); }
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };

function setPrompt(i: number) {
  prompt = Math.max(0, Math.min(PROMPTS.length - 1, i));
  revealed = false;
  renderPrompts();
  socket?.send({ type: 'state', state: { prompt } });
}

function onMessage(m: Wire) {
  if (m.type === 'roster') {
    const seen = new Set<string>();
    for (const r of m.players as { id: string; name: string; color: string; on: boolean; stats: Record<string, number | string> | null }[]) {
      seen.add(r.id);
      const p = people.get(r.id) ?? { id: r.id, name: r.name, color: r.color, on: r.on, mode: 'camera', status: 'idle', step: 0, speed: 0, steps: 0, dist: 0, at: -Infinity };
      p.name = r.name; p.color = r.color; p.on = r.on;
      if (r.stats && !people.has(r.id)) apply(p, r.stats);
      people.set(r.id, p);
    }
    for (const id of [...people.keys()]) if (!seen.has(id)) { people.delete(id); cards.get(id)?.remove(); cards.delete(id); }
    schedule();
  } else if (m.type === 'stats') {
    const p = people.get(String(m.from));
    if (p) { apply(p, m as unknown as Record<string, number | string>); p.on = true; schedule(); }
  }
}
function apply(p: Person, s: Record<string, number | string>) {
  p.mode = String(s.mode); p.status = String(s.status); p.step = Number(s.step); p.speed = Number(s.speed); p.steps = Number(s.steps); p.dist = Number(s.dist); p.at = performance.now();
}

async function openRoom(): Promise<RoomInfo> {
  try {
    const saved = JSON.parse(sessionStorage.getItem('km-room') || 'null') as RoomInfo | null;
    if (saved && saved.expiresAt > Date.now()) {
      const r = await fetch(new URL(`rooms/${saved.code}/status`, location.origin + '/'), { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (r?.ok) return saved;
    }
  } catch { /* fresh room */ }
  const info = await createRoom();
  try { sessionStorage.setItem('km-room', JSON.stringify(info)); } catch { /* optional */ }
  return info;
}

async function start() {
  try { room = await openRoom(); } catch (e) { $('conn').textContent = (e as Error).message; return; }
  $('code').textContent = room.code;
  const link = joinLink(room.code);
  $('join-url').textContent = link.replace(/^https?:\/\//, '');
  void QRCode.toCanvas($<HTMLCanvasElement>('qr'), link, { width: 260, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#121a2e', light: '#ffffff' } });
  socket = new RoomSocket(() => streamUrl(room!.code, { role: 'host', token: room!.token }), onMessage, (on, final) => {
    $('conn').textContent = final ? 'Room ended. Reload to start a new one.' : on ? 'Live' : 'Reconnecting...';
    $('conn').classList.toggle('live', on);
    if (on) socket?.send({ type: 'state', state: { prompt } });
  });
}

$('mode').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
  if (!b) return;
  teamMode = b.dataset.mode === 'team';
  document.querySelectorAll('#mode button').forEach((x) => x.classList.toggle('on', x === b));
  $('goal').hidden = !teamMode;
  render();
});
$('goal-km').addEventListener('input', () => { const v = Number(($('goal-km') as HTMLInputElement).value); if (v > 0) { goalKm = v; render(); } });
$('steps').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-i]'); if (b) setPrompt(Number(b.dataset.i)); });
$('prev').addEventListener('click', () => setPrompt(prompt - 1));
$('next').addEventListener('click', () => setPrompt(prompt + 1));
$('reveal').addEventListener('click', () => { revealed = true; renderPrompts(); });
$('reset').addEventListener('click', () => {
  for (const p of people.values()) Object.assign(p, { steps: 0, dist: 0, speed: 0, step: 0 });
  socket?.send({ type: 'reset' });
  render();
});
window.addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'ArrowRight') setPrompt(prompt + 1);
  if (e.key === 'ArrowLeft') setPrompt(prompt - 1);
});
setInterval(render, 1000);
renderPrompts();
render();
void start();
