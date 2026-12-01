# Kilometre Walk

How far is a kilometre? A shared screen shows a QR code. Each person scans it, props their phone (or laptop) up so the camera sees them, and walks at least five steps sideways across the view. The app measures step length, speed and steps, and the shared screen shows a speedometer card per person, a "fastest right now" badge, teacher prompts, and a class (or team) total filling a 1 km bar.

Built for a grade 4 class, and usable as a team walking goal in an office.

## Run

```
npm install
npm run dev      # host at http://localhost:5180, players open /join.html?code=XXXXX
npm run build
npm run check
npm test
npm run test:browser
```

Camera access needs a secure context: `localhost` works, a phone on the network needs HTTPS.

## How it measures

- Camera: MediaPipe PoseLandmarker lite runs on the device. Scale comes from the entered height (default by age) and the pixel span from eye line to ankle. Step length is the ankle gap along the walking direction at each stride peak. Speed is the hip midpoint slope over one second. Outliers are clipped to a running median.
- Motion: accelerometer peaks counted when they arrive in a steady rhythm; step length is 0.415 x height.
- Privacy: no video leaves the device. Only name, step length, speed, steps and distance are sent.

## Relay

`room.mjs` is the room logic (codes, names, colours, input sanitising, fan-out). `server.mjs` + `relay.mjs` run it in Node for local dev. `relay/worker.mjs` runs the same module in a Cloudflare Worker with a Durable Object.

Live: https://km-walk.pages.dev

Deploying (Cloudflare Workers and Pages, wrangler pinned to 4.156.0 through `npx`):

1. Set `ALLOWED_ORIGINS` in `relay/wrangler.jsonc` to the site origin(s), plus localhost for dev.
2. Log in with `npx wrangler@4.156.0 login` and set `CLOUDFLARE_ACCOUNT_ID` in the `relay:deploy` and `site:deploy` scripts to your account.
3. `RELAY_ORIGIN=https://<your-worker-host> npm run deploy` deploys the relay Worker, builds the site with `VITE_RELAY_ORIGIN` set to that origin, and publishes `dist/` to the `km-walk` Pages project (create it once with `npx wrangler@4.156.0 pages project create km-walk --production-branch main`).

Every Pages file is under 25 MB (the largest is a 13.5 MB wasm).

## License

MIT
