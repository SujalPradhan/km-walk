import type { Overview, Profile } from './core/profile.ts';
import { formatDuration } from './core/kilometre.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const PROMPT_LABEL: Record<number, string> = { 1: 'Steps for 1 km at 0.25 m a step', 3: 'Time for 1 km at this pace' };
const fmtM = (m: number) => (m >= 1000 ? `${(m / 1000).toFixed(2)} km` : `${Math.round(m)} m`);

const bars = (items: { label: string; value: number; sub: string }[], unit: string) => {
  const max = Math.max(...items.map((i) => i.value)) || 1;
  return `<div class="bars">${items.map((it, k) => `<div class="bar-col${k === items.length - 1 ? ' last' : ''}"><span class="bv">${esc(unit === 'km' ? it.value.toFixed(2) : String(Math.round(it.value)))}</span><i style="height:${Math.max(4, (it.value / max) * 100)}%"></i><span class="bl">${esc(it.label)}</span><span class="bs">${esc(it.sub)}</span></div>`).join('')}</div>`;
};

export function profileHtml(p: Profile): string {
  const team = p.kind === 'team';
  const tiles = (xs: [string, string][]) => `<div class="tiles3">${xs.map(([v, l]) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`).join('')}</div>`;
  return `
  <div class="pf-head"><span class="avatar" style="background:${esc(p.color)}">${esc(p.name.slice(0, 1))}</span><div><h2 id="profile-name">${esc(p.name)}</h2><p id="profile-joined">Joined ${esc(p.joined)}</p></div></div>
  <p class="pf-note" id="profile-note">${esc(p.note)}</p>
  <h3>Totals</h3>
  <div id="profile-totals">${tiles([[`${p.totals.km.toFixed(2)} km`, 'walked'], [String(p.totals.sessions), team ? 'walks' : 'sessions'], [p.totals.steps.toLocaleString('en-US'), 'steps']])}</div>
  <h3>Personal records</h3>
  <div id="profile-records">${tiles([[fmtM(p.records.longest.value), `longest walk, ${p.records.longest.date}`], [formatDuration(p.records.bestPace.value), `best time for 1 km, ${p.records.bestPace.date}`], [`${p.records.longestStep.value.toFixed(2)} m`, `longest step, ${p.records.longestStep.date}`]])}</div>
  <h3>Steps per km</h3>
  <p class="pf-line" id="profile-spk">${esc(p.stepsPerKm.text)}</p>
  <h3>${team ? 'Each walk' : 'Each session'}</h3>
  <div id="profile-chart">${bars(p.chart.map((c) => ({ label: c.date, value: c.dist, sub: formatDuration(c.minutes) })), 'm')}<small>Metres walked, with the time for 1 km under each date.</small></div>
  ${team ? `<h3>Km per week</h3><div id="profile-weeks">${bars(p.weeks.map((w) => ({ label: w.label, value: w.km, sub: `${w.walks} ${w.walks === 1 ? 'walk' : 'walks'}` })), 'km')}<small>Weekly streak: <b id="profile-streak">${p.streak}</b> ${p.streak === 1 ? 'week' : 'weeks'} in a row at 2 km or more.</small></div>` : ''}
  <h3>Milestones</h3>
  <ul class="miles" id="profile-milestones">${p.milestones.map((m) => `<li class="${m.earned ? 'yes' : 'no'}" data-id="${esc(m.id)}"><b>${m.earned ? '&#10003;' : '&#9675;'}</b><span>${esc(m.label)}</span><em>${m.earned ? esc(m.date ?? '') : 'not yet'}</em></li>`).join('')}</ul>
  ${team ? '' : `<h3>Answers to the teacher's questions</h3>
  <div class="ans" id="profile-answers">${p.answers.map((a) => `<div><h4>${esc(a.date)}</h4>${a.items.map((i) => `<p class="${i.correct === false ? 'bad' : 'good'}"><small>${esc(PROMPT_LABEL[i.prompt] ?? 'Question')}</small><span>${esc(i.text)}</span>${i.correct === null ? '' : `<em>${i.correct ? 'Right' : 'Not quite'}</em>`}</p>`).join('')}</div>`).join('')}</div>`}
  <details><summary>Details: how these are worked out</summary><p>Made-up data, the same every time. Totals add every ${team ? 'walk' : 'session'}. Steps per km is 1000 m divided by the average step length. Time for 1 km uses the average walking speed in that ${team ? 'walk' : 'session'}.</p></details>`;
}

export function overviewHtml(o: Overview): string {
  return `<h3>Class over 3 weeks</h3><p class="pf-line" id="weeks-text">${esc(o.text)}</p>${bars(o.sessions.map((s) => ({ label: s.date, value: s.km, sub: formatDuration(s.minutes) })), 'km')}<small>Class total in km for each walk, with the average time for 1 km under each date.</small>`;
}
