import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { attachRelay } from './relay.mjs';

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const production = flag('--production');
const port = Number(option('--port', process.env.PORT ?? 5180));
const root = import.meta.dirname;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.svg': 'image/svg+xml', '.json': 'application/json' };

let vite = null;
if (!production) {
  const { createServer: createVite } = await import('vite');
  vite = await createVite({ root, server: { middlewareMode: true, hmr: false }, appType: 'mpa' });
}

const server = createServer((req, res) => {
  if (relay.handle(req, res)) return;
  if (vite) { vite.middlewares(req, res); return; }
  const path = normalize(decodeURIComponent((req.url ?? '/').split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const file = join(root, 'dist', path === '/' ? 'index.html' : path);
  if (!existsSync(file) || statSync(file).isDirectory()) { res.statusCode = 404; res.end('not found'); return; }
  res.setHeader('Content-Type', MIME[extname(file)] ?? 'application/octet-stream');
  createReadStream(file).pipe(res);
});
const relay = attachRelay(server);

server.listen(port, flag('--host') ? '0.0.0.0' : '127.0.0.1', () => {
  console.log(`listening http://localhost:${server.address().port}`);
});
const stop = async () => { relay.close(); await vite?.close(); server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 1000).unref(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
