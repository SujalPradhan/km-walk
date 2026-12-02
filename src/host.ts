import QRCode from 'qrcode';
import { compare, fastest, formatDistance, formatDuration, KM, minutesPerKm, progress, totalDistance } from './core/kilometre.ts';
import { PROMPTS } from './core/prompts.ts';
import { buildReport, buildSampleClass, sampleAnswers, sampleAt, SAMPLE_ROOM_M, SAMPLE_SECONDS, sampleReport, scriptAt, type Report, type SampleClass } from './core/sample.ts';
import { buildHistory, buildTeammate, FEATURED_ID, TEAMMATE_ID } from './core/history.ts';
import { buildOverview, buildProfile } from './core/profile.ts';
import { overviewHtml, profileHtml } from './profileview.ts';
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
  <button id="sample-start">See a sample class</button>
  <button id="sample-student">See a sample student</button>
  <button id="sample-teammate" hidden>See a sample teammate</button>
  <button id="report-open">Class report</button>
  <button id="reset">Start again</button>
</header>
<section class="stage">
  <div class="sample-banner" id="sample-banner" hidden><span><b>Sample class.</b> Made-up students walking in real time. Nothing is sent or saved.</span><span class="grow"></span><button id="sample-exit">Exit sample</button></div>
  <p class="next-line" id="next-line"></p>
  <div class="total" id="total">
    <div class="total-head"><b id="total-label">Class total</b><span class="big" id="total-num">0 <small>m</small></span></div>
    <div class="bar" id="bar"><div class="fill" id="fill"></div><span class="end" id="bar-end">1 km</span></div>
    <div class="compare" id="compare">Everyone walks together to fill the kilometre.</div>
  </div>
  <div class="cards" id="cards"><div class="empty" id="empty">
    <p class="lead">Scan the code to join the walk</p>
    <ol class="guide">
      <li><b>1</b><span>Show this screen. The room code and QR are on the right.</span></li>
      <li><b>2</b><span>Students scan the QR with their phone and prop it up 3 to 5 m away.</span></li>
      <li><b>3</b><span>Each student walks across the camera's view. Their card fills in here.</span></li>
    </ol>
    <button id="sample-start-2" class="primary">See a sample class</button>
    <button id="sample-student-2">See a sample student</button>
    <small>No phones or camera needed.</small>
  </div></div>
</section>
<aside class="side">
  <div class="join"><canvas id="qr" width="260" height="260"></canvas><div><div class="code" id="code">-----</div><small id="join-url">Scan, or open the link and type the code</small></div></div>
  <details class="how"><summary>Details: how the numbers are made</summary><p>Each phone watches one student walk across the view. Step length is the gap between the ankles, scaled from the student's height. Speed is how fast the hips move. Steps times step length gives metres. Only these numbers leave the phone, never video.</p></details>
  <div class="prompts">
    <h2>Teacher</h2>
    <div class="steps" id="steps"></div>
    <div class="say" id="say"></div>
    <div class="sub" id="sub"></div>
    <div class="answer" id="answer" hidden></div>
    <div class="said" id="said" hidden></div>
    <button id="reveal" hidden>Show the answer</button>
    <div class="nav"><button id="prev">Back</button><button id="next" class="primary">Next</button></div>
  </div>
</aside>
<div class="report" id="report" hidden>
  <div class="report-card">
    <h2 id="report-headline"></h2>
    <p id="report-sub"></p>
    <ul id="report-facts"></ul>
    <table id="report-table"></table>
    <p id="report-hint" hidden>Click a student to open their profile.</p>
    <section class="weeks" id="report-weeks" hidden></section>
    <details><summary>Details: how these are worked out</summary><p>Steps for 1 km is 1000 m divided by the student's average step length. Time for 1 km uses their average walking speed. Class total adds everyone's metres together.</p></details>
    <div class="report-actions"><button id="report-close" class="primary">Close</button></div>
  </div>
</div>
<div class="report" id="profile" hidden>
  <div class="report-card">
    <div class="sample-banner" id="profile-banner"><span id="profile-banner-text"></span><span class="grow"></span><button id="profile-exit">Exit sample</button></div>
    <div id="profile-body"></div>
    <div class="report-actions"><button id="profile-close">Close</button><button id="profile-class" class="primary" hidden>See their class</button></div>
  </div>
</div>`;
const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

interface View { people: Map<string, Person>; cards: Map<string, HTMLElement> }
const real: View = { people: new Map(), cards: new Map() };
let view = real;
let sample: { cls: SampleClass; t0: number; speed: number; step: number; done: boolean; timer: number } | null = null;
let saved = { prompt: 0, revealed: false };
const sampleSpeed = Math.min(30, Math.max(1, Number(new URLSearchParams(location.search).get('samplespeed')) || 1));
let starting = false;
let prompt = 0, teamMode = false, goalKm = 5, socket: RoomSocket | null = null, room: RoomInfo | null = null, revealed = false, queued = false;

const GAUGE = Math.PI * 80;
const cardHtml = (p: Person) => `
  <div class="who"><i></i><span></span><em class="badge" hidden></em></div>
  <svg class="gauge" viewBox="0 0 200 112" aria-hidden="true"><path class="track" d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke-width="16" stroke-linecap="round"/><path class="arc" d="M20 100 A80 80 0 0 1 180 100" fill="none" stroke-width="16" stroke-linecap="round" stroke-dasharray="${GAUGE}" stroke-dashoffset="${GAUGE}"/><text class="v" x="100" y="86" text-anchor="middle">0.0</text><text class="u" x="100" y="106" text-anchor="middle">metres per second</text></svg>
  <div class="nums"><div><b data-k="step">--</b><span>step (m)</span></div><div><b data-k="steps">0</b><span>steps</span></div><div><b data-k="dist">0</b><span>walked</span></div></div>
  <div class="pace"></div>`;

function live(p: Person) { return p.on && performance.now() - p.at < LIVE_MS; }

function renderCards() {
  const walkers = [...view.people.values()].map((p) => ({ id: p.id, distance: p.dist, speed: live(p) ? p.speed : null, live: live(p) }));
  const best = fastest(walkers);
  $('empty').hidden = view.people.size > 0;
  for (const p of view.people.values()) {
    let el = view.cards.get(p.id);
    if (!el) {
      el = document.createElement('article');
      el.className = 'card';
      el.dataset.id = p.id;
      if (sample) { el.tabIndex = 0; el.setAttribute('role', 'button'); }
      el.innerHTML = cardHtml(p);
      el.querySelector('.who span')!.textContent = p.name;
      $('cards').appendChild(el);
      view.cards.set(p.id, el);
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
  const total = totalDistance([...view.people.values()].map((p) => ({ distance: p.dist })));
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
  const said = sample ? sampleAnswers(prompt, sample.cls).filter(() => prompt !== 1 || revealed) : [];
  $('said').hidden = !said.length;
  $('said').innerHTML = said.length ? `<h3>Sample student answers</h3>${said.map((a) => `<p><b></b><span></span></p>`).join('')}` : '';
  $('said').querySelectorAll('p').forEach((el, i) => { el.querySelector('b')!.textContent = said[i].name; el.querySelector('span')!.textContent = said[i].text; });
  ($('prev') as HTMLButtonElement).disabled = prompt === 0;
  ($('next') as HTMLButtonElement).disabled = prompt === PROMPTS.length - 1;
}

function nextLine(): string {
  const list = [...view.people.values()], total = totalDistance(list.map((p) => ({ distance: p.dist })));
  if (sample) return sample.done ? 'The sample class is finished. Read the report, then exit to run a real class.' : 'This is a made-up class walking in real time. Watch the cards fill the kilometre.';
  if (!list.length) return 'Show this screen and ask students to scan the code with their phones.';
  if (total >= KM) return 'You did it. Open the class report to see what the class found.';
  if (list.every((p) => p.steps === 0)) return `${list.length} joined. Ask them to prop their phones 3 to 5 m away and walk across the camera's view.`;
  return `${list.length} walking. Use Next for the next question while they keep going.`;
}

function render() { queued = false; renderCards(); renderTotal(); $('next-line').textContent = nextLine(); }
const schedule = () => { if (!queued) { queued = true; requestAnimationFrame(render); } };

function setPrompt(i: number) {
  prompt = Math.max(0, Math.min(PROMPTS.length - 1, i));
  revealed = false;
  renderPrompts();
  if (!sample) socket?.send({ type: 'state', state: { prompt } });
}

function onMessage(m: Wire) {
  if (m.type === 'roster') {
    const seen = new Set<string>();
    for (const r of m.players as { id: string; name: string; color: string; on: boolean; stats: Record<string, number | string> | null }[]) {
      seen.add(r.id);
      const p = real.people.get(r.id) ?? { id: r.id, name: r.name, color: r.color, on: r.on, mode: 'camera', status: 'idle', step: 0, speed: 0, steps: 0, dist: 0, at: -Infinity };
      p.name = r.name; p.color = r.color; p.on = r.on;
      if (r.stats && !real.people.has(r.id)) apply(p, r.stats);
      real.people.set(r.id, p);
    }
    for (const id of [...real.people.keys()]) if (!seen.has(id)) { real.people.delete(id); real.cards.get(id)?.remove(); real.cards.delete(id); }
    schedule();
  } else if (m.type === 'stats') {
    const p = real.people.get(String(m.from));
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
  if (starting || room) return;
  starting = true;
  try { room = await openRoom(); } catch (e) { $('conn').textContent = (e as Error).message; return; }
  $('code').textContent = room.code;
  const link = joinLink(room.code);
  $('join-url').textContent = link.replace(/^https?:\/\//, '');
  void QRCode.toCanvas($<HTMLCanvasElement>('qr'), link, { width: 260, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#121a2e', light: '#ffffff' } });
  socket = new RoomSocket(() => streamUrl(room!.code, { role: 'host', token: room!.token }), onMessage, (on, final) => {
    if (!sample) { $('conn').textContent = final ? 'Room ended. Reload to start a new one.' : on ? 'Live' : 'Reconnecting...'; $('conn').classList.toggle('live', on); }
    if (on && !sample) socket?.send({ type: 'state', state: { prompt } });
  });
}

function rowsOf(): { name: string; color: string; steps: number; dist: number; step: number; speed: number }[] {
  return [...view.people.values()].map((p) => ({ name: p.name, color: p.color, steps: p.steps, dist: p.dist, step: p.step, speed: p.speed }));
}

function showReport(r: Report) {
  $('report-headline').textContent = r.headline;
  $('report-sub').textContent = r.sub;
  $('report-facts').innerHTML = r.facts.map(() => '<li></li>').join('');
  $('report-facts').querySelectorAll('li').forEach((li, i) => { li.textContent = r.facts[i]; });
  const rows = [...r.rows].sort((a, b) => b.dist - a.dist);
  $('report-table').innerHTML = '<tr><th>Student</th><th>Steps</th><th>Walked</th><th>Steps for 1 km</th><th>Time for 1 km</th></tr>' + rows.map(() => '<tr><td><i></i><span></span></td><td></td><td></td><td></td><td></td></tr>').join('');
  $('report-table').querySelectorAll('tr:not(:first-child)').forEach((tr, i) => {
    const row = rows[i], c = tr.children;
    (tr as HTMLElement).dataset.name = row.name;
    (c[0].querySelector('i') as HTMLElement).style.background = row.color;
    c[0].querySelector('span')!.textContent = row.name;
    c[1].textContent = String(row.steps);
    c[2].textContent = formatDistance(row.dist);
    c[3].textContent = row.stepsPerKm ? String(row.stepsPerKm) : '--';
    c[4].textContent = formatDuration(row.minutes);
  });
  $('report-hint').hidden = !sample;
  $('report-weeks').hidden = !sample;
  $('report').classList.toggle('pickable', !!sample);
  if (sample) $('report-weeks').innerHTML = overviewHtml(buildOverview(sampleHistories()));
  $('report').hidden = false;
}

let histories: ReturnType<typeof buildHistory> | null = null;
function sampleHistories() { return (histories ??= buildHistory(sample?.cls)); }

function openProfile(id: string) {
  const team = id === TEAMMATE_ID;
  const h = team ? buildTeammate() : sampleHistories().find((x) => x.id === id);
  if (!h) return;
  $('profile-body').innerHTML = profileHtml(buildProfile(h));
  $('profile-banner-text').innerHTML = `<b>${team ? 'Sample teammate' : sample ? 'Sample class' : 'Sample student'}.</b> ${team ? 'Made-up weekly walks.' : sample ? 'Made-up students.' : 'Made-up walking history.'} Nothing is sent or saved.`;
  $('profile-class').hidden = !!sample || team;
  $('profile').hidden = false;
  $('profile').scrollTop = 0;
  $('profile-body').parentElement!.scrollTop = 0;
}
function closeProfile() { $('profile').hidden = true; }

function currentReport(): Report {
  if (sample?.done) return sampleReport(sample.cls);
  const t = sample ? Math.min(SAMPLE_SECONDS, ((performance.now() - sample.t0) / 1000) * sample.speed) : null;
  return buildReport(rowsOf(), { seconds: t, roomM: sample ? SAMPLE_ROOM_M : undefined });
}

function sampleTick() {
  if (!sample) return;
  const t = Math.min(SAMPLE_SECONDS, ((performance.now() - sample.t0) / 1000) * sample.speed);
  const now = performance.now();
  for (const r of sampleAt(sample.cls, t)) {
    const p = view.people.get(r.id) ?? { id: r.id, name: r.name, color: r.color, on: true, mode: 'camera', status: 'walk', step: 0, speed: 0, steps: 0, dist: 0, at: now };
    Object.assign(p, { on: true, status: r.status, step: r.step, speed: r.speed, steps: r.steps, dist: r.dist, at: now });
    view.people.set(r.id, p);
  }
  const s = scriptAt(t);
  if (s.index !== sample.step) { sample.step = s.index; prompt = s.prompt; revealed = s.reveal; renderPrompts(); }
  if (t >= SAMPLE_SECONDS) {
    sample.done = true;
    clearInterval(sample.timer);
    const report = sampleReport(sample.cls);
    for (const [i, p] of [...view.people.values()].entries()) { p.at = Infinity; p.speed = report.rows[i].minutes ? KM / report.rows[i].minutes! / 60 : 0; }
    renderPrompts();
    render();
    showReport(report);
    return;
  }
  schedule();
}

function startSample() {
  if (sample) return;
  saved = { prompt, revealed };
  view = { people: new Map(), cards: new Map() };
  $('cards').replaceChildren($('empty'));
  sample = { cls: buildSampleClass(), t0: performance.now(), speed: sampleSpeed, step: -1, done: false, timer: 0 };
  document.body.classList.add('sampling');
  $('sample-banner').hidden = false;
  $('conn').textContent = 'Sample (offline)';
  $('conn').classList.remove('live');
  sample.timer = window.setInterval(sampleTick, 200);
  sampleTick();
  render();
}

function exitSample() {
  if (!sample) return;
  clearInterval(sample.timer);
  sample = null;
  view = real;
  $('report').hidden = true;
  closeProfile();
  $('cards').replaceChildren($('empty'), ...real.cards.values());
  document.body.classList.remove('sampling');
  $('sample-banner').hidden = true;
  prompt = saved.prompt; revealed = saved.revealed;
  $('conn').textContent = room ? (socket?.online ? 'Live' : 'Reconnecting...') : 'Connecting...';
  $('conn').classList.toggle('live', !!socket?.online);
  renderPrompts();
  render();
  if (!room) void start();
}

function restartSample() {
  closeProfile();
  if (!sample) return;
  clearInterval(sample.timer);
  sample = null;
  view = real;
  $('report').hidden = true;
  const keep = saved;
  document.body.classList.remove('sampling');
  startSample();
  saved = keep;
}

$('sample-start').addEventListener('click', startSample);
$('sample-start-2').addEventListener('click', startSample);
const openFeatured = () => openProfile(FEATURED_ID);
$('sample-student').addEventListener('click', openFeatured);
$('sample-student-2').addEventListener('click', openFeatured);
$('sample-teammate').addEventListener('click', () => openProfile(TEAMMATE_ID));
$('profile-close').addEventListener('click', closeProfile);
$('profile-exit').addEventListener('click', () => { if (sample) exitSample(); else { closeProfile(); if (!room) void start(); } });
$('profile-class').addEventListener('click', () => { closeProfile(); startSample(); });
const personByName = (name: string) => sample?.cls.people.find((p) => p.name === name);
$('report-table').addEventListener('click', (e) => { const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-name]'); const p = tr && personByName(tr.dataset.name!); if (p) openProfile(p.id); });
$('cards').addEventListener('click', (e) => { const id = (e.target as HTMLElement).closest<HTMLElement>('.card')?.dataset.id; if (sample && id) openProfile(id); });
$('cards').addEventListener('keydown', (e) => { const el = (e.target as HTMLElement).closest<HTMLElement>('.card'); if (sample && el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openProfile(el.dataset.id!); } });
$('sample-exit').addEventListener('click', exitSample);
$('report-open').addEventListener('click', () => showReport(currentReport()));
$('report-close').addEventListener('click', () => { $('report').hidden = true; });

$('mode').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
  if (!b) return;
  teamMode = b.dataset.mode === 'team';
  document.querySelectorAll('#mode button').forEach((x) => x.classList.toggle('on', x === b));
  $('goal').hidden = !teamMode;
  $('sample-teammate').hidden = !teamMode;
  render();
});
$('goal-km').addEventListener('input', () => { const v = Number(($('goal-km') as HTMLInputElement).value); if (v > 0) { goalKm = v; render(); } });
$('steps').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-i]'); if (b) setPrompt(Number(b.dataset.i)); });
$('prev').addEventListener('click', () => setPrompt(prompt - 1));
$('next').addEventListener('click', () => setPrompt(prompt + 1));
$('reveal').addEventListener('click', () => { revealed = true; renderPrompts(); });
$('reset').addEventListener('click', () => {
  if (sample) { restartSample(); return; }
  for (const p of view.people.values()) Object.assign(p, { steps: 0, dist: 0, speed: 0, step: 0 });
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
const query = new URLSearchParams(location.search);
if (query.has('sample')) startSample();
else if (query.has('profile')) openFeatured();
else void start();
