import { WebSocketServer } from 'ws';
import { createRoom, newCode, newSecret, normalCode, validCode } from './room.mjs';

const EXPIRY_MS = 6 * 3600000;

/** Node twin of the Cloudflare relay: same room module, same routes. */
export function attachRelay(server) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 }), rooms = new Map();
  const reply = (res, status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  const find = (code) => {
    const name = normalCode(code), room = validCode(name) ? rooms.get(name) : null;
    if (room && Date.now() >= room.expiresAt) { room.room.close(4001, 'Room ended'); rooms.delete(name); return null; }
    return room ?? null;
  };
  function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/rooms' && !url.pathname.startsWith('/rooms/')) return false;
    if (url.pathname === '/rooms' && req.method === 'POST') {
      let code;
      do code = newCode(); while (rooms.has(code));
      const room = { code, token: newSecret(), room: createRoom(), expiresAt: Date.now() + EXPIRY_MS };
      rooms.set(code, room);
      reply(res, 200, { code, token: room.token, expiresAt: room.expiresAt });
      return true;
    }
    const match = url.pathname.match(/^\/rooms\/([^/]+)\/status$/);
    if (match && req.method === 'GET') {
      const room = find(match[1]);
      if (!room) reply(res, 404, { error: 'That room is not running. Check the code on the big screen.' });
      else reply(res, 200, { ...room.room.status, expiresAt: room.expiresAt });
      return true;
    }
    reply(res, 404, { error: 'Not found.' });
    return true;
  }
  server.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'http://localhost'), match = url.pathname.match(/^\/rooms\/([^/]+)\/stream$/);
    if (!match) return;
    let sameOrigin = false;
    try { sameOrigin = new URL(req.headers.origin).host === req.headers.host; } catch { /* no origin */ }
    if (!sameOrigin) { socket.destroy(); return; }
    const role = url.searchParams.get('role'), room = find(match[1]);
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (!room || !['host', 'player'].includes(role) || (role === 'host' && url.searchParams.get('token') !== room.token)) { ws.close(4001, 'Invalid connection'); return; }
      room.room.connect(ws, { role, name: url.searchParams.get('name'), team: url.searchParams.get('team'), resume: url.searchParams.get('resume') });
    });
  });
  return { handle, get count() { return rooms.size; }, close() { for (const r of rooms.values()) r.room.close(); wss.close(); } };
}
