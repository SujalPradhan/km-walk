import QRCode from 'qrcode';
import { compare, fastest, formatDistance, formatDuration, KM, progress, totalDistance } from './core/kilometre.ts';
import { PROMPTS } from './core/prompts.ts';
import { buildReport, buildSampleClass, sampleAnswers, sampleAt, SAMPLE_ROOM_M, SAMPLE_SECONDS, sampleReport, scriptAt, type Report, type SampleClass } from './core/sample.ts';
import { buildHistory, buildTeammate, FEATURED_ID, TEAMMATE_ID } from './core/history.ts';
import { buildOverview, buildProfile } from './core/profile.ts';
import { overviewHtml, profileHtml } from './profileview.ts';
import { createRoom, joinLink, RoomSocket, streamUrl, type RoomInfo, type Wire } from './net.ts';
import { distText, groupTeams, initials, markOf, markText, statusOf, teamKey } from './hostmodel.ts';

interface Person { id: string; name: string; team: string | null; color: string; on: boolean; mode: string; status: string; step: number; speed: number; steps: number; dist: number; at: number; n: number; ann: number }

const LIVE_MS = 4000;
const ico = (d: string) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  school: ico('<path d="M3 9l9-5 9 5-9 5-9-5z"/><path d="M7 11.5V16c0 1.2 2.2 2.5 5 2.5s5-1.3 5-2.5v-4.5"/>'),
  team: ico('<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 2.7-5 6-5s6 2 6 5"/><circle cx="17" cy="9" r="2.4"/><path d="M17 14c2.4 0 4 1.6 4 4"/>'),
  play: ico('<path d="M8 6l10 6-10 6V6z"/>'),
  person: ico('<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-3.6 3-6 7-6s7 2.400 7 6"/>'),
  walk: ico('<circle cx="13" cy="4.500" r="1.800"/><path d="M12 8l-3 4 3 2v6M12 8l3 3 3 1M9 12l-3 6"/>'),
};
const SAMPLE_TEAMS = ['Sunrise', 'Hikers', 'Comets'];

const app = document.querySelector<HTMLElement>('#app')!;
app.innerHTML = `
<header class="top">
  <button class="ctl back" id="nav-back" aria-label="Back"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>Back</button>
  <h1 class="brand"><i aria-hidden="true"></i>Kilometre <span>Walk</span></h1>
  <span class="seg ctl" id="mode" role="group" aria-label="Mode"><button data-mode="class" class="on">Class</button><button data-mode="team">Team</button></span>
  <label class="goal ctl" id="goal" hidden>Goal <input id="goal-km" type="number" min="0.1" max="1000" step="0.5" value="5"> km</label>
  <span class="grow"></span>
  <span class="conn ctl" id="conn">Connecting...</span>
  <button class="ctl live-only" id="report-open">Class report</button>
  <button class="ctl live-only" id="reset">Start again</button>
</header>

<main>
<div class="ended glass" id="ended" role="alert" hidden><span>This walk has ended.</span><button class="primary" id="ended-new">Start a new walk</button></div>
<section class="screen" id="screen-start">
  <div class="hero">
    <p class="eyebrow">Walk together, count every step</p>
    <h2 class="display" id="start-title" tabindex="-1">Walk a <em>kilometre</em> together.</h2>
    <p class="lead">Walk together, count every step, fill the kilometre. Everyone joins from a phone or laptop, no sign up.</p>
    <div class="choices">
      <button class="choice glass" id="start-class"><span class="disc">${ICONS.school}</span><span class="ct"><b>Class walk</b><span>A class fills one kilometre together</span></span></button>
      <button class="choice glass" id="start-team"><span class="disc">${ICONS.team}</span><span class="ct"><b>Team walk</b><span>A workplace team works towards a km goal</span></span></button>
    </div>
    <button class="primary return" id="return-walk" hidden>Return to walk</button>
    <p class="error" id="start-error" role="alert" hidden></p>
    <div class="samples-slot" id="samples-start"><div class="samples" id="samples">
      <button class="link" id="sample-start"><span class="disc">${ICONS.play}</span>See a sample class</button>
      <button class="link" id="sample-student"><span class="disc">${ICONS.person}</span>See a sample student</button>
      <button class="link" id="sample-teammate" hidden><span class="disc">${ICONS.walk}</span>See a sample teammate</button>
    </div></div>
  </div>
</section>

<section class="screen" id="screen-lobby">
  <div class="lobby">
    <h2 class="sr" id="lobby-title" tabindex="-1">Join the walk</h2>
    <div class="lobby-qr glass" id="lobby-join-slot"><div class="joinbox" id="joinbox">
      <canvas id="qr" width="640" height="640" aria-label="QR code to join"></canvas>
      <div class="joininfo"><p class="eyebrow">Join with code</p><div class="code" id="code">-----</div><div class="url" id="join-url"></div><a class="here" id="join-here" target="_blank" rel="noopener">Join from this computer</a></div>
    </div></div>
    <ol class="steps3">
      <li class="glass"><b>1</b><span>Scan or open the link</span></li>
      <li class="glass"><b>2</b><span>Type your name and team</span></li>
      <li class="glass"><b>3</b><span>Stand back so your whole body shows, then walk</span></li>
    </ol>
    <div class="glass waiting">
      <div class="whead"><h2 id="waiting-title">Waiting for people...</h2><button class="primary go" id="lobby-go" hidden>Everyone is here, start</button></div>
      <div class="chips" id="waiting-list"></div>
    </div>
  </div>
</section>

<section class="screen" id="screen-live">
  <div class="livegrid">
    <h2 class="sr" id="live-title" tabindex="-1">Live walk</h2>
    <div class="main">
      <div class="sample-banner" id="sample-banner" hidden><span><b>Sample class.</b> Made-up students walking in real time. Nothing is sent or saved.</span><span class="grow"></span><button id="sample-exit">Exit sample</button></div>
      <div class="total glass" id="total">
        <div class="total-head"><b id="total-label">Class total</b><span class="big" id="total-num">0 <small>m</small></span></div>
        <div class="bar" id="bar"><div class="fill" id="fill"></div><span class="end" id="bar-end">1 km</span></div>
        <div class="compare" id="compare">Everyone walks together to fill the kilometre.</div>
      </div>
      <div class="board glass">
        <div class="lhead"><span>#</span><span></span><span>Name</span><span class="c">Steps</span><span class="c">Walked</span><span class="c">Speed</span><span>Status</span></div>
        <div class="lrows" id="cards"></div>
        <p class="next-line" id="next-line"></p>
      </div>
    </div>
    <aside class="side">
      <div class="glass corner" id="live-join-slot"></div>
      <div class="glass teams" id="teams" hidden><h2>Teams</h2><div id="team-rows"></div></div>
      <details class="glass prompts" id="prompts-box" open>
        <summary>Teacher prompts</summary>
        <div class="steps" id="steps"></div>
        <div class="say" id="say"></div>
        <div class="sub" id="sub"></div>
        <div class="answer" id="answer" hidden></div>
        <div class="said" id="said" hidden></div>
        <button id="reveal" hidden>Show the answer</button>
        <div class="nav"><button id="prev">Back</button><button id="next" class="primary">Next</button></div>
      </details>
    </aside>
  </div>
</section>
</main>

<footer class="foot" id="samples-foot"></footer>
<div class="toast" id="toast" role="status" aria-live="polite"></div>

<div class="modal" id="confirm" hidden role="dialog" aria-modal="true" aria-labelledby="confirm-title">
  <div class="modal-card small" tabindex="-1">
    <h2 id="confirm-title">Start again?</h2>
    <p>This clears everyone's steps and distance. People stay in the room.</p>
    <div class="report-actions"><button id="confirm-no">Keep walking</button><button id="confirm-yes" class="primary">Yes, start again</button></div>
  </div>
</div>
<div class="modal" id="leave" hidden role="dialog" aria-modal="true" aria-labelledby="leave-title">
  <div class="modal-card small">
    <h2 id="leave-title">Leave this walk?</h2>
    <p>You can come back to it from the start screen.</p>
    <div class="report-actions"><button id="leave-no">Stay</button><button id="leave-yes" class="primary">Leave</button></div>
  </div>
</div>
<div class="modal report" id="report" hidden>
  <div class="modal-card report-card" tabindex="-1">
    <div class="sheet-x"><button id="report-x">Close</button></div>
    <h2 id="report-headline"></h2>
    <p id="report-sub"></p>
    <ul id="report-facts"></ul>
    <div class="tablewrap"><table id="report-table"></table></div>
    <p id="report-hint" hidden>Click a student to open their profile.</p>
    <section class="weeks" id="report-weeks" hidden></section>
    <details><summary>Details: how these are worked out</summary><p>Steps for 1 km is 1000 m divided by the student's average step length. Time for 1 km uses their average walking speed. Class total adds everyone's metres together.</p></details>
    <div class="report-actions"><button id="report-close" class="primary">Close</button></div>
  </div>
</div>
<div class="modal report" id="profile" hidden>
  <div class="modal-card report-card" tabindex="-1">
    <div class="sheet-x"><button id="profile-x">Close</button></div>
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
let screen: 'start' | 'room' | 'sample' = 'start', leaving = false, leaveFromPop = false, roomEnded = false;
let starting = false, booted = false, started = false, rosterSeen = false, nextN = 0;
let prompt = 0, teamMode = false, goalKm = 5, socket: RoomSocket | null = null, room: RoomInfo | null = null, revealed = false, queued = false;
let flags = { half: false, goal: false };
const teamAnn = new Map<string, number>();

function live(p: Person) { return p.on && performance.now() - p.at < LIVE_MS; }
const teamOf = (p: Person) => (sample ? (teamMode ? SAMPLE_TEAMS[p.n % SAMPLE_TEAMS.length] : null) : p.team);

/* Toasts: one at a time, about 3 s each, at most two waiting. */
const toasts: { text: string; big: boolean }[] = [];
let toasting = false;
function toast(text: string, big = false) {
  if (toasts.some((t) => t.text === text)) return;
  if (big) { const i = toasts.findIndex((t) => !t.big); if (toasts.length >= 2 && i >= 0) toasts.splice(i, 1); toasts.push({ text, big }); }
  else { if (toasts.length >= 2) return; toasts.push({ text, big }); }
  pump();
}
function pump() {
  if (toasting) return;
  const t = toasts.shift();
  if (!t) return;
  toasting = true;
  const el = $('toast');
  el.textContent = t.text;
  el.classList.toggle('big', t.big);
  el.classList.add('show');
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => { toasting = false; pump(); }, 350); }, 3000);
}

function renderCards() {
  const list = [...view.people.values()];
  const walkers = list.map((p) => ({ id: p.id, distance: p.dist, speed: live(p) ? p.speed : null, live: live(p) }));
  const best = fastest(walkers);
  const names = new Map(groupTeams(list.map((p) => ({ id: p.id, name: p.name, team: teamOf(p), dist: p.dist }))).map((r) => [r.key, r.name]));
  const sorted = [...list].sort((a, b) => b.dist - a.dist || a.n - b.n);
  const box = $('cards');
  sorted.forEach((p, i) => {
    let el = view.cards.get(p.id);
    if (!el) {
      el = document.createElement('article');
      el.className = 'lrow';
      el.dataset.id = p.id;
      if (sample) { el.tabIndex = 0; el.setAttribute('role', 'button'); }
      el.innerHTML = `<b class="rank"></b><span class="av"></span><span class="nm"><span class="name"></span><em class="chip" hidden></em><em class="badge" hidden>Fastest<span class="more"> right now</span></em></span><span class="c steps"><b data-k="steps">0</b></span><span class="c dist"><b data-k="dist">0 m</b></span><span class="c spd"><b data-k="speed">0.0</b><small>m/s</small></span><span class="st"><i class="dot"></i><span class="hint"></span></span>`;
      view.cards.set(p.id, el);
    }
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] ?? null);
    const on = live(p), speed = on ? p.speed : 0, s = statusOf({ on: p.on, fresh: on, status: p.status, speed, steps: p.steps });
    const team = names.get(teamKey(teamOf(p))) ?? null;
    el.style.setProperty('--c', p.color);
    el.classList.toggle('gone', !p.on);
    el.classList.toggle('fastest', best === p.id);
    el.querySelector('.rank')!.textContent = String(i + 1);
    el.querySelector('.av')!.textContent = initials(p.name);
    el.querySelector('.name')!.textContent = p.name;
    const chip = el.querySelector<HTMLElement>('.chip')!;
    chip.hidden = !team;
    chip.textContent = team ?? '';
    el.querySelector<HTMLElement>('.badge')!.hidden = best !== p.id;
    el.querySelector('[data-k=steps]')!.textContent = String(p.steps);
    el.querySelector('[data-k=dist]')!.textContent = distText(p.dist);
    el.querySelector('[data-k=speed]')!.textContent = speed.toFixed(1);
    el.querySelector('.st')!.className = `st ${s.tone}`;
    el.querySelector('.hint')!.textContent = s.hint;
  });
  for (const [id, el] of view.cards) if (!view.people.has(id)) { el.remove(); view.cards.delete(id); }
  renderTeams(list);
}

function renderTeams(list: Person[]) {
  const rows = groupTeams(list.map((p) => ({ id: p.id, name: p.name, team: teamOf(p), dist: p.dist })));
  $('teams').hidden = !rows.length;
  if (!rows.length) return;
  const top = rows[0].dist || 1;
  $('team-rows').innerHTML = rows.map((r, i) => `<div class="trow"><b class="rank">${i + 1}</b><div class="tmid"><div class="tname"><span></span><small>${r.members} ${r.members === 1 ? 'person' : 'people'}</small></div><div class="tbar"><i style="width:${Math.max(2, (r.dist / top) * 100)}%"></i></div></div><b class="tdist">${distText(r.dist)}</b></div>`).join('');
  $('team-rows').querySelectorAll('.tname span').forEach((el, i) => { el.textContent = rows[i].name; });
}

function renderLobby() {
  const list = [...real.people.values()];
  $('waiting-title').textContent = list.length ? `${list.length} ${list.length === 1 ? 'person has' : 'people have'} joined` : 'Waiting for people...';
  const box = $('waiting-list');
  const have = new Map([...box.children].map((el) => [(el as HTMLElement).dataset.id!, el as HTMLElement]));
  for (const [id, el] of have) if (!real.people.has(id)) el.remove();
  for (const p of list) {
    let el = have.get(p.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'person';
      el.dataset.id = p.id;
      el.innerHTML = '<span class="av"></span><b></b><small hidden></small>';
      box.appendChild(el);
    }
    el.style.setProperty('--c', p.color);
    el.querySelector('.av')!.textContent = initials(p.name);
    el.querySelector('b')!.textContent = p.name;
    const tm = el.querySelector<HTMLElement>('small')!;
    tm.hidden = !p.team;
    tm.textContent = p.team ?? '';
  }
  document.querySelector('.lobby')!.classList.toggle('joined', list.length > 0);
  $('lobby-go').hidden = !list.length;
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
  return { total, pr };
}

function checkTotal(pr: { fraction: number; done: boolean }) {
  if (sample && !sample.done && sample.step < 0) return;
  if (!flags.half && pr.fraction >= 0.5) { flags.half = true; toast('Halfway there!', true); }
  if (!flags.goal && pr.done) { flags.goal = true; flags.half = true; toast(teamMode ? 'Goal reached! Well done, team!' : 'A whole kilometre! Well done, class!', true); }
}
const reseedFlags = () => { const t = totalDistance([...view.people.values()].map((p) => ({ distance: p.dist }))), pr = progress(t, teamMode ? goalKm * 1000 : KM); flags = { half: pr.fraction >= 0.5, goal: pr.done }; };

function renderPrompts() {
  const p = PROMPTS[prompt];
  $('steps').innerHTML = PROMPTS.map((_, i) => `<button data-i="${i}" class="${i === prompt ? 'on' : i < prompt ? 'past' : ''}" aria-label="Prompt ${i + 1}">${i + 1}</button>`).join('');
  $('say').textContent = p.say;
  $('sub').textContent = p.sub;
  const hasAnswer = 'answer' in p;
  $('reveal').hidden = !hasAnswer || revealed;
  $('answer').hidden = !hasAnswer || !revealed;
  if (hasAnswer) $('answer').textContent = `1000 m / 0.25 m = ${p.answer!()}`;
  const said = sample ? sampleAnswers(prompt, sample.cls).filter(() => prompt !== 1 || revealed) : [];
  $('said').hidden = !said.length;
  $('said').innerHTML = said.length ? `<h3>Sample student answers</h3>${said.map(() => `<p><b></b><span></span></p>`).join('')}` : '';
  $('said').querySelectorAll('p').forEach((el, i) => { el.querySelector('b')!.textContent = said[i].name; el.querySelector('span')!.textContent = said[i].text; });
  ($('prev') as HTMLButtonElement).disabled = prompt === 0;
  ($('next') as HTMLButtonElement).disabled = prompt === PROMPTS.length - 1;
}

function nextLine(): string {
  const list = [...view.people.values()], total = totalDistance(list.map((p) => ({ distance: p.dist })));
  if (sample) return sample.done ? 'The sample class is finished. Read the report, then exit to run a real class.' : 'This is a made-up class walking in real time.';
  if (total >= (teamMode ? goalKm * 1000 : KM)) return 'You did it. Open the report to see what everyone found.';
  if (list.every((p) => p.steps === 0)) return `${list.length} joined. Ask them to stand back and walk across the camera's view.`;
  return teamMode ? `${list.length} walking. Keep going to reach ${goalKm} km.` : `${list.length} walking. Use Next for the next question while they keep going.`;
}

function currentView(): 'boot' | 'start' | 'lobby' | 'live' {
  if (!booted) return 'boot';
  if (sample) return 'live';
  if (!room || screen !== 'room') return 'start';
  if (started || [...real.people.values()].some((p) => p.steps > 0)) return real.people.size ? 'live' : 'lobby';
  return 'lobby';
}

function setView() {
  const v = currentView();
  if (document.body.dataset.view !== v) {
    document.body.dataset.view = v;
    if (v !== 'boot') requestAnimationFrame(() => $(v === 'start' ? 'start-title' : v === 'lobby' ? 'lobby-title' : 'live-title').focus({ preventScroll: true }));
    if (v === 'lobby') $('lobby-join-slot').appendChild($('joinbox'));
    if (v === 'live') $('live-join-slot').appendChild($('joinbox'));
    $('joinbox').className = `joinbox ${v === 'lobby' ? 'big' : 'small'}`;
    ($('samples') as HTMLElement).parentElement !== (v === 'start' ? $('samples-start') : $('samples-foot')) && (v === 'start' ? $('samples-start') : $('samples-foot')).appendChild($('samples'));
  }
}

function render() {
  queued = false;
  setView();
  const ret = $('return-walk');
  ret.hidden = !(room && screen === 'start' && !roomEnded);
  ret.textContent = room ? `Return to walk ${room.code}` : 'Return to walk';
  renderCards();
  if (!sample && currentView() === 'lobby') renderLobby();
  const { pr } = renderTotal();
  checkTotal(pr);
  $('next-line').textContent = nextLine();
  $('reset').hidden = false;
}
const schedule = () => { if (!queued) { queued = true; setTimeout(render, 150); } };

function setPrompt(i: number) {
  prompt = Math.max(0, Math.min(PROMPTS.length - 1, i));
  revealed = false;
  renderPrompts();
  if (!sample) socket?.send({ type: 'state', state: { prompt } });
}

function celebrate(p: Person) {
  const team = teamOf(p);
  const mark = markOf(p.dist);
  if (mark > p.ann) { p.ann = mark; toast(`${p.name} reached ${markText(mark)}`); }
  if (!team) return;
  const rows = groupTeams([...view.people.values()].map((q) => ({ id: q.id, name: q.name, team: teamOf(q), dist: q.dist })));
  for (const r of rows) {
    const km = Math.floor(r.dist / KM), seen = teamAnn.get(r.key) ?? 0;
    if (km > seen) { teamAnn.set(r.key, km); toast(`Team ${r.name} passed ${km} km`, true); }
  }
}

function onMessage(m: Wire) {
  if (m.type === 'roster') {
    const seen = new Set<string>();
    for (const r of m.players as { id: string; name: string; team?: string | null; color: string; on: boolean; stats: Record<string, number | string> | null }[]) {
      seen.add(r.id);
      const isNew = !real.people.has(r.id);
      const p = real.people.get(r.id) ?? { id: r.id, name: r.name, team: null, color: r.color, on: r.on, mode: 'camera', status: 'idle', step: 0, speed: 0, steps: 0, dist: 0, at: -Infinity, n: nextN++, ann: 0 };
      p.name = r.name; p.color = r.color; p.on = r.on; p.team = typeof r.team === 'string' && r.team.trim() ? r.team : null;
      if (r.stats && isNew) { apply(p, r.stats); p.ann = markOf(p.dist); }
      real.people.set(r.id, p);
      if (isNew && rosterSeen) toast(`${p.name} joined${p.team ? ` (Team ${p.team})` : ''}`);
    }
    rosterSeen = true;
    for (const id of [...real.people.keys()]) if (!seen.has(id)) { real.people.delete(id); real.cards.get(id)?.remove(); real.cards.delete(id); }
    if (!real.people.size) started = false;
    for (const p of real.people.values()) { const k = teamKey(p.team); if (k && !teamAnn.has(k)) teamAnn.set(k, Math.floor(groupTeams([...real.people.values()].map((q) => ({ id: q.id, name: q.name, team: q.team, dist: q.dist }))).find((r) => r.key === k)!.dist / KM)); }
    schedule();
  } else if (m.type === 'stats') {
    const p = real.people.get(String(m.from));
    if (p) { apply(p, m as unknown as Record<string, number | string>); p.on = true; if (view === real) celebrate(p); if (p.steps > 0 && !started) { started = true; store.set(); } schedule(); }
  }
}
function apply(p: Person, s: Record<string, number | string>) {
  p.mode = String(s.mode); p.status = String(s.status); p.step = Number(s.step); p.speed = Number(s.speed); p.steps = Number(s.steps); p.dist = Number(s.dist); p.at = performance.now();
}

const store = {
  get(): { team: boolean; goal: number; started?: boolean } | null { try { return JSON.parse(sessionStorage.getItem('km-host') || 'null'); } catch { return null; } },
  set() { try { sessionStorage.setItem('km-host', JSON.stringify({ team: teamMode, goal: goalKm, started })); } catch { /* optional */ } },
};

async function savedRoom(): Promise<RoomInfo | null> {
  try {
    const s = JSON.parse(sessionStorage.getItem('km-room') || 'null') as RoomInfo | null;
    if (s && s.expiresAt > Date.now()) {
      const r = await fetch(new URL(`rooms/${s.code}/status`, location.origin + '/'), { signal: AbortSignal.timeout(5000) }).catch(() => null);
      if (r?.ok) return s;
    }
  } catch { /* none */ }
  return null;
}

function setMode(team: boolean) {
  teamMode = team;
  document.querySelectorAll('#mode button').forEach((x) => x.classList.toggle('on', (x as HTMLElement).dataset.mode === (team ? 'team' : 'class')));
  $('goal').hidden = !team;
  $('sample-teammate').hidden = !team;
  ($('prompts-box') as HTMLDetailsElement).open = !team;
  ($('goal-km') as HTMLInputElement).value = String(goalKm);
  reseedFlags();
  store.set();
}

function enterRoom(info: RoomInfo) {
  room = info;
  roomEnded = false;
  $('ended').hidden = true;
  $('code').textContent = room.code;
  const link = joinLink(room.code);
  $('join-url').textContent = link.replace(/^https?:\/\//, '');
  ($('join-here') as HTMLAnchorElement).href = link;
  const qr = $<HTMLCanvasElement>('qr');
  void QRCode.toCanvas(qr, link, { width: 640, margin: 2, errorCorrectionLevel: 'M', color: { dark: '#1d2433', light: '#ffffff' } }).then(() => { qr.style.width = ''; qr.style.height = ''; });
  socket = new RoomSocket(() => streamUrl(room!.code, { role: 'host', token: room!.token }), onMessage, (on, final) => {
    if (final) { roomEnded = true; $('ended').hidden = false; try { sessionStorage.removeItem('km-room'); } catch { /* optional */ } render(); }
    if (!sample) { $('conn').textContent = final ? 'Walk ended' : on ? 'Live' : 'Reconnecting...'; $('conn').classList.toggle('live', on); }
    if (on && !sample) socket?.send({ type: 'state', state: { prompt } });
  });
  if (!sample) { $('conn').textContent = 'Connecting...'; }
  render();
}

async function begin(team: boolean) {
  if (starting) return;
  starting = true;
  const btns = [$('start-class'), $('start-team')] as HTMLButtonElement[];
  btns.forEach((b) => { b.disabled = true; });
  $('start-error').hidden = true;
  try {
    const info = await createRoom();
    closeRoom();
    try { sessionStorage.setItem('km-room', JSON.stringify(info)); } catch { /* optional */ }
    setMode(team);
    enterRoom(info);
    screen = 'room';
    pushBase('room');
    render();
  } catch (e) {
    $('start-error').textContent = (e as Error).message || 'Could not start a room. Try again.';
    $('start-error').hidden = false;
  } finally {
    starting = false;
    btns.forEach((b) => { b.disabled = false; });
  }
}

function closeRoom() {
  socket?.close();
  socket = null;
  room = null;
  roomEnded = false;
  real.people.clear();
  real.cards.clear();
  if (view === real) $('cards').replaceChildren();
  started = false;
  rosterSeen = false;
  teamAnn.clear();
  flags = { half: false, goal: false };
  $('ended').hidden = true;
  try { sessionStorage.removeItem('km-room'); } catch { /* optional */ }
}

type Ov = 'report' | 'profile' | 'confirm';
interface NavState { km: 'start' | 'room' | 'sample'; ov?: Ov; d: number; id?: string }
const nstate = (): NavState | null => (history.state && history.state.km ? history.state : null);
const depth = () => nstate()?.d ?? 0;
const pushBase = (km: NavState['km']) => history.pushState({ km, d: 0 } satisfies NavState, '');
const pushOv = (ov: Ov, id?: string) => history.pushState({ km: nstate()?.km ?? screen, ov, d: depth() + 1, id } satisfies NavState, '');
const focusSheet = (id: string) => requestAnimationFrame(() => $(id).querySelector<HTMLElement>('.modal-card')?.focus({ preventScroll: true }));
function closeOverlay() { if (nstate()?.ov) history.back(); else { $('report').hidden = true; $('profile').hidden = true; $('confirm').hidden = true; } }
const exitSampleNav = () => history.go(-(1 + depth()));

function askLeave(fromPop: boolean) {
  leaveFromPop = fromPop;
  $('leave').hidden = false;
  $('leave-no').focus();
}
function leaveNo() {
  if ($('leave').hidden) return;
  $('leave').hidden = true;
  if (leaveFromPop) pushBase('room');
  leaveFromPop = false;
}
function leaveYes() {
  $('leave').hidden = true;
  if (leaveFromPop) { leaveFromPop = false; screen = 'start'; render(); return; }
  leaving = true;
  history.back();
}

let shownProfile = '';
function applyOverlay(st: NavState | null) {
  const ov = st?.ov;
  if (ov === 'profile' && st?.id) { if ($('profile').hidden || shownProfile !== st.id) fillProfile(st.id); $('profile').hidden = false; } else $('profile').hidden = true;
  const wasReport = !$('report').hidden;
  $('report').hidden = !(ov === 'report' || (ov === 'profile' && wasReport));
  if (ov === 'report' && !wasReport) fillReport(currentReport());
  $('confirm').hidden = ov !== 'confirm';
  if (ov === 'confirm') $('confirm-yes').focus();
}

function applyState(st: NavState | null) {
  const km = st?.km ?? 'start';
  if (km === 'sample') {
    if (!sample) startSample(false);
    screen = 'sample';
    $('leave').hidden = true;
  } else {
    if (sample) exitSample();
    if (km === 'room' && room) screen = 'room';
    else if (km === 'room') { screen = 'start'; history.replaceState({ km: 'start', d: 0 } satisfies NavState, ''); }
    else if (screen === 'room' && !leaving) { askLeave(true); applyOverlay(null); render(); return; }
    else screen = 'start';
    if (km === 'start') $('leave').hidden = true;
  }
  leaving = false;
  applyOverlay(st);
  render();
}

function rowsOf(): { name: string; color: string; steps: number; dist: number; step: number; speed: number }[] {
  return [...view.people.values()].map((p) => ({ name: p.name, color: p.color, steps: p.steps, dist: p.dist, step: p.step, speed: p.speed }));
}

function fillReport(r: Report) {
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
}
function showReport(r: Report) {
  fillReport(r);
  if ($('report').hidden) pushOv('report');
  $('report').hidden = false;
  focusSheet('report');
}

let histories: ReturnType<typeof buildHistory> | null = null;
function sampleHistories() { return (histories ??= buildHistory(sample?.cls)); }

function fillProfile(id: string) {
  shownProfile = id;
  const team = id === TEAMMATE_ID;
  const h = team ? buildTeammate() : sampleHistories().find((x) => x.id === id);
  if (!h) return;
  $('profile-body').innerHTML = profileHtml(buildProfile(h));
  $('profile-banner-text').innerHTML = `<b>${team ? 'Sample teammate' : sample ? 'Sample class' : 'Sample student'}.</b> ${team ? 'Made-up weekly walks.' : sample ? 'Made-up students.' : 'Made-up walking history.'} Nothing is sent or saved.`;
  $('profile-class').hidden = !!sample || team;
  $('profile').scrollTop = 0;
  $('profile-body').parentElement!.scrollTop = 0;
}
function openProfile(id: string) {
  fillProfile(id);
  if ($('profile').hidden) pushOv('profile', id);
  $('profile').hidden = false;
  focusSheet('profile');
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
  const now = performance.now(), first = sample.step < 0;
  for (const r of sampleAt(sample.cls, t)) {
    const p = view.people.get(r.id) ?? { id: r.id, name: r.name, team: null, color: r.color, on: true, mode: 'camera', status: 'walk', step: 0, speed: 0, steps: 0, dist: 0, at: now, n: nextN++, ann: 0 };
    Object.assign(p, { on: true, status: r.status, step: r.step, speed: r.speed, steps: r.steps, dist: r.dist, at: now });
    view.people.set(r.id, p);
    if (!first) celebrate(p);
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

function startSample(push = true) {
  if (sample) return;
  if (push) pushBase('sample');
  screen = 'sample';
  saved = { prompt, revealed };
  view = { people: new Map(), cards: new Map() };
  $('cards').replaceChildren();
  teamAnn.clear();
  flags = { half: false, goal: false };
  sample = { cls: buildSampleClass(), t0: performance.now(), speed: sampleSpeed, step: -1, done: false, timer: 0 };
  booted = true;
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
  $('cards').replaceChildren(...real.cards.values());
  document.body.classList.remove('sampling');
  $('sample-banner').hidden = true;
  prompt = saved.prompt; revealed = saved.revealed;
  $('conn').textContent = room ? (socket?.online ? 'Live' : 'Reconnecting...') : 'Connecting...';
  $('conn').classList.toggle('live', !!socket?.online);
  teamAnn.clear();
  reseedFlags();
  renderPrompts();
  render();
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
  startSample(false);
  saved = keep;
}

function resetWalk() {
  for (const p of real.people.values()) Object.assign(p, { steps: 0, dist: 0, speed: 0, step: 0, ann: 0 });
  teamAnn.clear();
  flags = { half: false, goal: false };
  socket?.send({ type: 'reset' });
  render();
}

$('start-class').addEventListener('click', () => void begin(false));
$('start-team').addEventListener('click', () => void begin(true));
$('lobby-go').addEventListener('click', () => { started = true; store.set(); render(); });
$('sample-start').addEventListener('click', () => startSample());
const openFeatured = () => openProfile(FEATURED_ID);
$('sample-student').addEventListener('click', openFeatured);
$('sample-teammate').addEventListener('click', () => openProfile(TEAMMATE_ID));
$('profile-close').addEventListener('click', closeOverlay);
$('profile-exit').addEventListener('click', () => { if (sample) exitSampleNav(); else closeOverlay(); });
$('profile-class').addEventListener('click', () => { closeProfile(); startSample(); });
const personByName = (name: string) => sample?.cls.people.find((p) => p.name === name);
$('report-table').addEventListener('click', (e) => { const tr = (e.target as HTMLElement).closest<HTMLElement>('tr[data-name]'); const p = tr && personByName(tr.dataset.name!); if (p) openProfile(p.id); });
$('cards').addEventListener('click', (e) => { const id = (e.target as HTMLElement).closest<HTMLElement>('.lrow')?.dataset.id; if (sample && id) openProfile(id); });
$('cards').addEventListener('keydown', (e) => { const el = (e.target as HTMLElement).closest<HTMLElement>('.lrow'); if (sample && el && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openProfile(el.dataset.id!); } });
$('sample-exit').addEventListener('click', exitSampleNav);
$('nav-back').addEventListener('click', () => { if (sample) exitSampleNav(); else if (screen === 'room') askLeave(false); });
$('return-walk').addEventListener('click', () => { if (!room) return; screen = 'room'; pushBase('room'); render(); });
$('ended-new').addEventListener('click', () => { closeRoom(); if (screen === 'room') { leaving = true; history.back(); } else render(); });
$('leave-no').addEventListener('click', leaveNo);
$('leave-yes').addEventListener('click', leaveYes);
$('report-open').addEventListener('click', () => showReport(currentReport()));
$('report-close').addEventListener('click', closeOverlay);
$('report-x').addEventListener('click', closeOverlay);
$('profile-x').addEventListener('click', closeOverlay);

$('mode').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-mode]');
  if (!b) return;
  setMode(b.dataset.mode === 'team');
  render();
});
$('goal-km').addEventListener('input', () => { const v = Number(($('goal-km') as HTMLInputElement).value); if (v > 0) { goalKm = v; reseedFlags(); store.set(); render(); } });
$('steps').addEventListener('click', (e) => { const b = (e.target as HTMLElement).closest<HTMLButtonElement>('button[data-i]'); if (b) setPrompt(Number(b.dataset.i)); });
$('prev').addEventListener('click', () => setPrompt(prompt - 1));
$('next').addEventListener('click', () => setPrompt(prompt + 1));
$('reveal').addEventListener('click', () => { revealed = true; renderPrompts(); });
$('reset').addEventListener('click', () => {
  if (sample) { restartSample(); return; }
  if (!$('confirm').hidden) return;
  pushOv('confirm');
  $('confirm').hidden = false;
  $('confirm-yes').focus();
});
$('confirm-no').addEventListener('click', closeOverlay);
$('confirm-yes').addEventListener('click', () => { closeOverlay(); resetWalk(); });
window.addEventListener('popstate', () => applyState(nstate()));
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') { if (!$('leave').hidden) leaveNo(); else if (nstate()?.ov) closeOverlay(); return; }
  if ((e.target as HTMLElement).tagName === 'INPUT' || document.body.dataset.view !== 'live') return;
  if (e.key === 'ArrowRight') setPrompt(prompt + 1);
  if (e.key === 'ArrowLeft') setPrompt(prompt - 1);
});
setInterval(render, 1000);
renderPrompts();

const query = new URLSearchParams(location.search);
async function resumeRoom() {
  const info = await savedRoom();
  if (!info) return false;
  const s = store.get();
  if (s) { goalKm = s.goal > 0 ? s.goal : 5; setMode(!!s.team); started = !!s.started; }
  enterRoom(info);
  return true;
}
void (async () => {
  const st = nstate();
  if (!st) {
    const url = location.href;
    history.replaceState({ km: 'start', d: 0 } satisfies NavState, '', location.pathname);
    if (query.has('sample')) { history.pushState({ km: 'sample', d: 0 } satisfies NavState, '', url); booted = true; startSample(false); return; }
    if (query.has('profile')) { booted = true; render(); openProfile(FEATURED_ID); return; }
    const ok = await resumeRoom();
    booted = true;
    if (ok) { screen = 'room'; pushBase('room'); }
    render();
    return;
  }
  booted = true;
  if (st.km === 'sample') { startSample(false); }
  else if (await resumeRoom()) screen = st.km === 'room' ? 'room' : 'start';
  else if (st.km === 'room') history.replaceState({ km: 'start', d: 0 } satisfies NavState, '');
  render();
  if (st.ov) history.back();
})();
