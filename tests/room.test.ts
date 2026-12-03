import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, cleanTeam, cleanState, cleanStats, createRoom, newCode, normalCode, validCode } from '../room.mjs';

class Sock {
  readyState = 1; bufferedAmount = 0; sent: any[] = []; closed: number | null = null;
  private l: Record<string, ((e: any) => void)[]> = {};
  addEventListener(t: string, f: (e: any) => void) { (this.l[t] ??= []).push(f); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code: number) { this.closed = code; this.readyState = 3; for (const f of this.l.close ?? []) f({}); }
  say(m: object | string) { for (const f of this.l.message ?? []) f({ data: typeof m === 'string' ? m : JSON.stringify({ v: 1, ...m }) }); }
  of(type: string) { return this.sent.filter((m) => m.type === type); }
}
const stats = { type: 'stats', mode: 'camera', status: 'ok', step: 0.5, speed: 1.2, steps: 10, dist: 5 };

test('names are sanitised', () => {
  assert.equal(cleanName('  <b>Ada</b> "x" & \u0007  Lovelace the great  ', 'z'), 'bAda/b x Lovelace');
  assert.equal(cleanName('<>&"', 'Fallback'), 'Fallback');
  assert.equal(cleanName(null, 'F'), 'F');
  assert.ok(cleanName('x'.repeat(100), 'F').length <= 18);
  assert.ok(!/[<>&"]/.test(cleanName('a<script>b', 'F')));
  assert.equal(cleanName('a   b', 'F'), 'a b');
});

test('stats keep numbers only and reject bad values', () => {
  assert.deepEqual(cleanStats({ ...stats, extra: 'x', name: 'evil' }), { mode: 'camera', status: 'ok', step: 0.5, speed: 1.2, steps: 10, dist: 5 });
  assert.equal(cleanStats({ ...stats, speed: 99 }), null);
  assert.equal(cleanStats({ ...stats, steps: 1.5 }), null);
  assert.equal(cleanStats({ ...stats, dist: '5' }), null);
  assert.equal(cleanStats({ ...stats, step: NaN }), null);
  assert.equal(cleanStats([]), null);
  assert.equal(cleanStats({ ...stats, mode: "x", status: "<b>" })!.mode, 'camera');
  assert.equal(cleanStats({ ...stats, status: "<b>" })!.status, 'idle');
});

test('state allows only a prompt index', () => {
  assert.deepEqual(cleanState({ prompt: 2, x: 1 }), { prompt: 2 });
  assert.equal(cleanState({ prompt: 4 }), null);
  assert.equal(cleanState({ prompt: '1' }), null);
  assert.equal(cleanState(null), null);
});

test('room codes', () => {
  assert.ok(validCode(newCode()));
  assert.equal(normalCode(' ab-cd 2'), 'ABCD2');
  assert.ok(!validCode('ABCDO'));
  assert.ok(!validCode('ABCD'));
});

test('room fans player numbers out to the host and prompts back', () => {
  let t = 0;
  const room = createRoom({ now: () => (t += 1000) });
  const host = new Sock(), a = new Sock(), b = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'player', name: '<i>Ana</i>' });
  room.connect(b, { role: 'player' });
  assert.equal(a.of('welcome')[0].name, 'iAna/i');
  assert.ok(b.of('welcome')[0].name.length > 0);
  a.say(stats);
  assert.equal(host.of('stats')[0].from, a.of('welcome')[0].id);
  a.say({ ...stats, speed: 500 });
  assert.equal(host.of('stats').length, 1);
  a.say('x'.repeat(2000));
  assert.equal(a.closed, 1009);
  host.say({ type: 'state', state: { prompt: 1 } });
  assert.equal(b.of('state')[0].state.prompt, 1);
  host.say({ type: 'state', state: { prompt: 9 } });
  assert.equal(b.of('state').length, 1);
  b.say({ type: 'state', state: { prompt: 2 } });
  assert.equal(b.of('state').length, 1);
  assert.equal(room.status.players, 2);
});

test('a player who leaves stays on the roster as offline and can resume', () => {
  let t = 0;
  const room = createRoom({ now: () => (t += 1000) });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'player' });
  const key = a.of('welcome')[0].resume;
  a.say(stats);
  a.close(1000);
  const roster = host.of('roster').at(-1);
  assert.equal(roster.players[0].on, false);
  assert.equal(roster.players[0].stats.steps, 10);
  const a2 = new Sock();
  room.connect(a2, { role: 'player', resume: key });
  assert.equal(a2.of('welcome')[0].id, a.of('welcome')[0].id);
  assert.equal(room.status.players, 1);
});

test('reset clears stored numbers and tells players', () => {
  let t = 0;
  const room = createRoom({ now: () => (t += 1000) });
  const host = new Sock(), a = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'player' });
  a.say(stats);
  host.say({ type: 'reset' });
  assert.equal(a.of('reset').length, 1);
  assert.equal(host.of('roster').at(-1).players[0].stats, null);
});

test('full room refuses new players', () => {
  const room = createRoom({ maxPlayers: 1 });
  const a = new Sock(), b = new Sock();
  room.connect(a, { role: 'player' });
  room.connect(b, { role: 'player' });
  assert.equal(b.closed, 4008);
});

test('teams are stored, cleaned, sent in welcome and roster and kept on resume', () => {
  assert.equal(cleanTeam('  <b>Team "Manila"</b> & co  '), 'bTeam Manila/b co');
  assert.equal(cleanTeam('T\u0007eam'), 'Team');
  assert.equal(cleanTeam('x'.repeat(60))!.length, 18);
  assert.equal(cleanTeam('   '), null);
  assert.equal(cleanTeam('<>&"'), null);
  assert.equal(cleanTeam(undefined), null);
  let t = 0;
  const room = createRoom({ now: () => (t += 1000) }), host = new Sock(), a = new Sock(), old = new Sock(), b = new Sock();
  room.connect(host, { role: 'host' });
  room.connect(a, { role: 'player', name: 'Ada', team: ' Manila ' });
  room.connect(old, { role: 'player', name: 'Old' });
  room.connect(b, { role: 'player', team: '  ' });
  assert.equal(a.of('welcome')[0].team, 'Manila');
  assert.equal(old.of('welcome')[0].team, null);
  assert.equal(b.of('welcome')[0].team, null);
  assert.ok(b.of('welcome')[0].name.length > 0);
  const rosters = host.of('roster'), last = rosters[rosters.length - 1].players;
  assert.deepEqual(last.map((p: any) => p.team), ['Manila', null, null]);
  const key = a.of('welcome')[0].resume;
  a.close(1000);
  const a2 = new Sock();
  room.connect(a2, { role: 'player', resume: key, team: 'Other' });
  assert.equal(a2.of('welcome')[0].team, 'Manila');
});
