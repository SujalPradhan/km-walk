export const MAX_PLAYERS = 300, MAX_MESSAGE = 1024, MAX_NAME = 18, PROMPT_COUNT = 4;
const ROSTER_GAP_MS = 250, BUCKET_BURST = 10, BUCKET_PER_SEC = 12, STATS_GAP_MS = 150;
const PALETTE = ['#ff4d6d', '#ffb703', '#2ee6a6', '#3aa8ff', '#c77dff', '#ff7b00', '#00e5ff', '#b8f400', '#ff5fd2', '#ffe14d', '#6c8cff', '#ff8fa3'];
const ADJECTIVES = ['Zippy', 'Fizzy', 'Turbo', 'Sunny', 'Bouncy', 'Spicy', 'Zappy', 'Mighty', 'Wiggly', 'Cosmic', 'Jolly', 'Speedy', 'Sparky', 'Funky', 'Giga', 'Peppy'];
const ANIMALS = ['Otter', 'Panda', 'Gecko', 'Llama', 'Koala', 'Falcon', 'Narwhal', 'Tiger', 'Pigeon', 'Yak', 'Newt', 'Moose', 'Fox', 'Wombat', 'Dingo', 'Lemur'];
const MODES = new Set(['camera', 'motion']);
const STATUSES = new Set(['ok', 'walk', 'back', 'closer', 'nobody', 'frame', 'idle']);

export const colourFor = (n) => (n < PALETTE.length ? PALETTE[n] : `hsl(${Math.round((n * 137.508) % 360)} 90% 60%)`);
export const funName = (n) => `${ADJECTIVES[n % ADJECTIVES.length]} ${ANIMALS[Math.floor(n / ADJECTIVES.length + n) % ANIMALS.length]}`;

export function cleanName(value, fallback) {
  const name = String(value ?? '').replace(/[\u0000-\u001f\u007f<>&"']/g, '').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
  return name || fallback;
}

export const cleanTeam = (value) => cleanName(value, null);

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const num = (v, min, max, digits) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 10 ** digits) / 10 ** digits : null);

/** Only numbers and short codes survive: name, step length, speed, steps, distance, mode and a status code. */
export function cleanStats(p) {
  if (!isObject(p)) return null;
  const step = num(p.step, 0, 2.5, 3), speed = num(p.speed, 0, 12, 2), dist = num(p.dist, 0, 100000, 1);
  const steps = Number.isInteger(p.steps) && p.steps >= 0 && p.steps <= 200000 ? p.steps : null;
  if (step === null || speed === null || dist === null || steps === null) return null;
  const mode = MODES.has(p.mode) ? p.mode : 'camera';
  const status = STATUSES.has(p.status) ? p.status : 'idle';
  return { mode, status, step, speed, steps, dist };
}

/** Allow-listed state a host may send: which teacher prompt is showing. */
export function cleanState(s) {
  if (!isObject(s) || !Number.isInteger(s.prompt) || s.prompt < 0 || s.prompt >= PROMPT_COUNT) return null;
  return { prompt: s.prompt };
}

const randomKey = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(12)), (n) => n.toString(16).padStart(2, '0')).join('');

/**
 * Fan-out only: the host owns the lesson. The room assigns ids, names and colours,
 * relays player numbers to the host, and relays the host's prompt and resets to players.
 * Works with Node ws sockets and Cloudflare WebSockets.
 */
export function createRoom({ maxPlayers = MAX_PLAYERS, now = () => Date.now() } = {}) {
  const players = new Map(), bySocket = new Map();
  let host = null, counter = 0, lastState = null, rosterTimer = null, rosterAt = -Infinity, rosterDirty = false;
  const send = (ws, p) => {
    if (ws?.readyState === 1 && (ws.bufferedAmount ?? 0) < 256 * 1024) ws.send(JSON.stringify({ v: 1, ...p }));
  };
  const roster = () => ({ type: 'roster', players: [...players.values()].map((p) => ({ id: p.id, name: p.name, team: p.team, color: p.color, on: !!p.ws, stats: p.stats })) });
  const pushRoster = () => {
    rosterDirty = false;
    rosterAt = now();
    send(host, roster());
  };
  // Many joins in a burst collapse into one roster message.
  const touchRoster = () => {
    if (!host) return;
    if (now() - rosterAt >= ROSTER_GAP_MS) { pushRoster(); return; }
    rosterDirty = true;
    if (!rosterTimer) rosterTimer = setTimeout(() => { rosterTimer = null; if (rosterDirty) pushRoster(); }, ROSTER_GAP_MS);
  };
  const hostPresence = (on) => { for (const p of players.values()) send(p.ws, { type: 'host', on }); };
  const evictOffline = () => {
    let oldest = null;
    for (const p of players.values()) if (!p.ws && (!oldest || p.seen < oldest.seen)) oldest = p;
    if (oldest) { players.delete(oldest.id); return true; }
    return false;
  };
  function parse(ws, raw) {
    const text = String(raw);
    if (text.length > MAX_MESSAGE) { ws.close(1009, 'Message too large'); return null; }
    let p;
    try { p = JSON.parse(text); } catch { ws.close(1007, 'Invalid JSON'); return null; }
    if (!isObject(p) || p.v !== 1 || typeof p.type !== 'string') return null;
    return p;
  }
  function connectHost(ws) {
    if (host && host !== ws) host.close(4010, 'Another host took over');
    host = ws;
    send(ws, { type: 'hello', role: 'host' });
    pushRoster();
    hostPresence(true);
    ws.addEventListener('message', ({ data }) => {
      if (host !== ws) return;
      const p = parse(ws, data);
      if (!p) return;
      if (p.type === 'state') {
        const state = cleanState(p.state);
        if (!state) return;
        lastState = state;
        for (const player of players.values()) send(player.ws, { type: 'state', state });
      } else if (p.type === 'reset') {
        for (const player of players.values()) { player.stats = null; send(player.ws, { type: 'reset' }); }
        pushRoster();
      }
    });
    ws.addEventListener('close', () => { if (host === ws) { host = null; hostPresence(false); } });
    return true;
  }
  function connectPlayer(ws, { name, team, resume } = {}) {
    let player = null;
    if (typeof resume === 'string' && resume) for (const p of players.values()) if (p.key === resume) { player = p; break; }
    if (player) {
      if (player.ws && player.ws !== ws) { bySocket.delete(player.ws); player.ws.close(4010, 'Joined from another tab'); }
    } else {
      if (players.size >= maxPlayers && !evictOffline()) { ws.close(4008, 'The room is full'); return false; }
      const n = counter++;
      player = { id: String(n + 1), name: cleanName(name, funName(n)), team: cleanTeam(team), color: colourFor(n), key: randomKey(), tokens: BUCKET_BURST, refill: now(), statsAt: -Infinity, seen: now(), stats: null, ws: null };
      players.set(player.id, player);
    }
    player.ws = ws;
    player.seen = now();
    bySocket.set(ws, player);
    send(ws, { type: 'welcome', id: player.id, name: player.name, team: player.team, color: player.color, resume: player.key, host: !!host });
    if (lastState) send(ws, { type: 'state', state: lastState });
    touchRoster();
    ws.addEventListener('message', ({ data }) => {
      if (bySocket.get(ws) !== player) return;
      const t = now();
      player.tokens = Math.min(BUCKET_BURST, player.tokens + ((t - player.refill) / 1000) * BUCKET_PER_SEC);
      player.refill = t;
      const p = parse(ws, data);
      if (!p) return;
      if (p.type === 'ping') { send(ws, { type: 'pong' }); return; }
      if (p.type !== 'stats' || t - player.statsAt < STATS_GAP_MS || player.tokens < 1) return;
      const stats = cleanStats(p);
      if (!stats) return;
      player.tokens--;
      player.statsAt = t;
      player.seen = t;
      player.stats = stats;
      send(host, { type: 'stats', from: player.id, ...stats });
    });
    ws.addEventListener('close', () => {
      if (bySocket.get(ws) === player) { bySocket.delete(ws); player.ws = null; player.seen = now(); touchRoster(); }
    });
    return true;
  }
  function connect(ws, { role, name, team, resume } = {}) {
    if (role === 'host') return connectHost(ws);
    if (role === 'player') return connectPlayer(ws, { name, team, resume });
    ws.close(4001, 'Invalid connection');
    return false;
  }
  return {
    connect,
    get status() {
      let online = 0;
      for (const p of players.values()) if (p.ws) online++;
      return { players: players.size, online, host: !!host, full: players.size >= maxPlayers };
    },
    close(code = 1001, reason = 'Room closed') {
      if (rosterTimer) { clearTimeout(rosterTimer); rosterTimer = null; }
      for (const ws of [host, ...[...players.values()].map((p) => p.ws)]) ws?.close(code, reason);
    },
  };
}

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const normalCode = (value) => String(value ?? '').toUpperCase().replace(/[-\s]/g, '');
export const validCode = (value) => /^[A-HJ-NP-Z2-9]{5}$/.test(value);
export const newCode = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(5)), (n) => CODE_ALPHABET[n & 31]).join('');
export const newSecret = () => Array.from(globalThis.crypto.getRandomValues(new Uint8Array(24)), (n) => n.toString(16).padStart(2, '0')).join('');
