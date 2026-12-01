const relay = (import.meta.env.VITE_RELAY_ORIGIN as string | undefined) || '';
const origin = () => relay || location.origin;

export interface RoomInfo { code: string; token: string; expiresAt: number }

export async function createRoom(): Promise<RoomInfo> {
  const response = await fetch(origin() + '/rooms', { method: 'POST', signal: AbortSignal.timeout(10000) });
  const data = await response.json();
  if (!response.ok) throw Error(data.error || 'Could not start a room. Try again.');
  return data;
}

export function streamUrl(code: string, params: Record<string, string>) {
  const url = new URL(origin());
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `/rooms/${code}/stream`;
  url.search = new URLSearchParams(params).toString();
  return url.href;
}

export const joinLink = (code: string) => new URL(`join.html?code=${code}`, location.href).href;

export type Wire = { v: 1; type: string; [key: string]: unknown };

/** A WebSocket that reconnects by itself, so a phone that blinks offline drops back in. */
export class RoomSocket {
  online = false;
  private ws: WebSocket | null = null;
  private tries = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private ping?: ReturnType<typeof setInterval>;
  private closed = false;

  constructor(private url: () => string, private onMessage: (m: Wire) => void, private onStatus: (online: boolean, final?: boolean) => void = () => {}) {
    this.open();
  }

  private open() {
    if (this.closed) return;
    let ws: WebSocket;
    try { ws = new WebSocket(this.url()); } catch { this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.tries = 0;
      this.online = true;
      this.onStatus(true);
      clearInterval(this.ping);
      this.ping = setInterval(() => this.send({ type: 'ping' }), 20000);
    };
    ws.onmessage = ({ data }) => {
      try { const m = JSON.parse(String(data)); if (m && m.v === 1 && typeof m.type === 'string') this.onMessage(m); } catch { /* ignore */ }
    };
    ws.onclose = (e) => {
      clearInterval(this.ping);
      const was = this.online;
      this.online = false;
      if (e.code === 4001) { this.closed = true; this.onStatus(false, true); return; }
      if (was || this.tries === 0) this.onStatus(false);
      this.retry();
    };
  }

  private retry() {
    if (this.closed) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.open(), Math.min(4000, 400 * 2 ** this.tries++) + Math.random() * 300);
  }

  send(message: { type: string; [key: string]: unknown }) {
    if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify({ v: 1, ...message })); return true; }
    return false;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    this.ws?.close();
  }
}
