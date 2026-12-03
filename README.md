# Kilometre Walk

How far is a kilometre? The host picks Class walk or Team walk in one click and the shared screen shows a big QR code and a 5 character code. Each person scans it (or opens the link on a laptop with a webcam), types their name and an optional team, picks Camera or Motion, and stands back until the framing guide turns green. The app measures step length, speed and steps. The shared screen shows a live leaderboard, a team leaderboard when people joined with a team name, a "fastest right now" badge, teacher prompts, and a total filling the 1 km bar (or a km goal in Team mode). No sign up.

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

## Try it without phones

- Host page: "See a sample class" (or `/?sample=1`) plays 8 made-up students walking for 90 s, with the teacher prompts, sample answers and a final class report. `samplespeed=10` plays it ten times faster. It makes no relay requests and is never mixed with a real room; Exit returns to the real room.
- Sample profiles: "See a sample student" (or `/?profile=1`) opens one student's profile with six walks over three weeks, records, milestones and answers. "See their class" moves into the sample class, and its report adds a "Class over 3 weeks" section. Cards and report rows open any student's profile. In Team mode, "See a sample teammate" shows weekly walks and a streak. All of it is offline.
- Phone page: "Try a sample walk" (or `join.html?sample=1`) feeds a scripted walker through the real measuring code, with an animated stick figure in place of the camera.

## How it measures

- Camera: MediaPipe PoseLandmarker lite runs on the device. Scale comes from the entered height (default by age) and the pixel span from eye line to ankle. Step length is the ankle gap along the walking direction at each stride peak. Speed is the hip midpoint slope over one second. Outliers are clipped to a running median.
- Motion: accelerometer peaks counted when they arrive in a steady rhythm; step length is 0.415 x height.
- Framing: counting starts once the nose, hips and ankles have been in view for 0.6 s. Those frames are replayed into the measuring code, so no steps are lost.
- Privacy: no video leaves the device. Only name, team, step length, speed, steps and distance are sent.

## Relay

`room.mjs` is the room logic (codes, names, optional teams, colours, input sanitising, fan-out). Players may pass `team` on the stream URL; it appears in the welcome and roster messages as a string or null, so older clients and hosts keep working. `server.mjs` + `relay.mjs` run it in Node for local dev. `relay/worker.mjs` runs the same module in a Cloudflare Worker with a Durable Object.

Live: https://km-walk.pages.dev

Deploying (Cloudflare Workers and Pages, wrangler pinned to 4.156.0 through `npx`):

1. Set `ALLOWED_ORIGINS` in `relay/wrangler.jsonc` to the site origin(s), plus localhost for dev.
2. Log in with `npx wrangler@4.156.0 login` and set `CLOUDFLARE_ACCOUNT_ID` in the `relay:deploy` and `site:deploy` scripts to your account.
3. `RELAY_ORIGIN=https://<your-worker-host> npm run deploy` deploys the relay Worker, builds the site with `VITE_RELAY_ORIGIN` set to that origin, and publishes `dist/` to the `km-walk` Pages project (create it once with `npx wrangler@4.156.0 pages project create km-walk --production-branch main`).

Every Pages file is under 25 MB (the largest is a 13.5 MB wasm).

Fonts (Inter, Instrument Serif) are self-hosted in `public/fonts` under the SIL Open Font License (see the OFL files there).

## License

MIT
