<p align="center"><img src="branding/cover.png" alt="SyncWave - every speaker, one moment" width="800"></p>

# SyncWave

Stream a laptop's audio (a browser tab, or on Windows the whole system) to every phone in the room, **in sync**.
No sign-up: join with a 5-character code, a QR code or a link.

- **Web**: Next.js 16 (App Router) + React 19 + MUI 9, mobile-first and desktop-first, installable PWA
- **Relay**: Node.js 20+ · Fastify · `ws` · Redis · Prometheus metrics
- **Shared**: `@syncwave/shared` — protocol, clock-sync maths, drift control, calibration DSP (unit-tested, used by both sides)

```
apps/web        Next.js UI (landing, /host/[code], /room/[code], terms, privacy)
apps/server     Node relay (HTTP + WebSocket)
packages/shared binary packet format, zod message schemas, clock/drift/DSP
e2e/            Playwright tests (real browsers, real audio graph)
scripts/        local mode launcher, load test, icon generator
deploy/ ops/    Fly.io configs, Prometheus config
```

## Quick start

Requirements: Node ≥ 20, Redis (`brew install redis && brew services start redis`, or `docker run -p 6379:6379 redis:7-alpine`).

```bash
npm install
npm run dev            # relay on :4000, web on :3000
```

Open <http://localhost:3000> in **Chrome/Edge** on a laptop → *Start a room* → *Share a tab*
(tick **"Also share tab audio"**) → join from phones with the QR code.

No Redis handy? `STORE=memory npm run dev:server` (single node, state lost on restart).

### Local mode (no cloud: phones on the same Wi-Fi)

```bash
npm run build && npm run local
```

Prints `http://<laptop-LAN-ip>:3000` for the phones. The host page offers the LAN address in its QR code.
Phones on plain-HTTP LAN addresses can't use WebCodecs, so they automatically use the bundled Opus **WASM decoder**
(this path is covered by the e2e suite). The host uses `localhost`, which browsers treat as secure, so tab capture works.

## How sync works

1. **Clock sync** — each device pings the server 10× on join, then every 2 s. `offset = server − (sent+received)/2`,
   taking the median of the 5 lowest-RTT samples.
2. **Timestamped capture** — the host captures in 20 ms frames (AudioWorklet → WebCodecs Opus, 128 kbps stereo). Frame `n`
   gets `anchor + n·20 ms` on the **server clock**; the anchor is re-aligned only if the audio clock drifts > 15 ms.
3. **Scheduled playback** — a frame captured at `T` is heard at `T + roomDelay + deviceOffset`, mapped onto the
   `AudioContext` timeline with `getOutputTimestamp()` (includes output latency). Frames are scheduled gap-free.
4. **Drift correction** — error < 40 ms: playback rate nudged ≤ ±0.4 %; sustained error > 40 ms: jump. Late packets are dropped.
   Holes in capture time (dropped packets) become silence on the timeline rather than looking like drift.
5. **Mute** — the relay stops sending to muted devices (saves their data); the device fades to 0 in ~50 ms.
6. **Back-pressure** — a socket with > 256 KB queued gets packets *dropped*, never queued (queueing would add delay).

Binary packet: `type u8 | streamId u32 | sequence u32 | captureTime f64 | sampleRate u32 | channels u8 | opus…` (22-byte header).

## Features

| Plan item | Where |
|---|---|
| Rooms, 5-char codes, QR, link, no sign-up | `apps/server/src/hub.ts`, `components/ShareCard.tsx`, `Landing.tsx` |
| Tab / system audio capture | `lib/audio/admin-streamer.ts` (`getDisplayMedia`, `systemAudio: 'include'`) |
| Synced playback | `lib/audio/player.ts`, `lib/room-client.ts` |
| Mute one / everyone else / own laptop | `HostConsole.tsx`, `hub.ts` (`mute`, `muteAll`; new joiners follow "mute all") |
| Movie screen (video delayed to match audio) | `lib/video/delayed-video.ts`, `MovieScreen.tsx` |
| Per-device timing slider (±1 s, ±1/±10 ms nudges) | `NudgeSlider.tsx` |
| Delay buffer (100–5000 ms, Low/Balanced/Stable presets) | `HostConsole.tsx` |
| Device list (quality, state, mute), remove device | `DeviceList.tsx` |
| Auto-reconnect, state kept across reconnects | `room-client.ts` (backoff + jitter), `hub.ts` (device records) |
| PIN / approve-new-devices / device cap / rate limits | `hub.ts`, `app.ts` |
| Redis state, sticky-by-room ownership | `store.ts` (owner lease; non-owner nodes answer `wrong_node` + owner URL) |
| Metrics, Sentry | `metrics.ts` (`/metrics`), `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` |
| PWA | `app/manifest.ts`, `public/sw.js`, generated icons |
| iPhone silent switch / screen lock | `lib/audio/platform.ts` (audioSession `playback`, silent loop, Wake Lock) |
| **v2:** microphone auto-calibration | `lib/calibration.ts`, `CalibrationCard.tsx`, DSP in `shared/dsp.ts` |
| **v2:** per-device volume, left/right speaker roles | `DeviceList.tsx`, `player.ts` |
| **v2:** hand host control to another device | `hub.ts` (`transfer`) |
| **v2:** local mode | `scripts/local.mjs` |

Not built (need native apps or accounts infrastructure): Android admin app, Electron/Tauri local-relay app,
user accounts / saved rooms, iPhone as host.

## Testing

```bash
npm test               # 34 unit + integration tests (shared maths, relay over real WebSockets, Redis store)
npm run test:e2e       # Playwright: host + phones in real Chromium contexts
npm run lint && npm run typecheck
node scripts/loadtest.mjs 500 15       # 500 listeners (start the relay with MAX_DEVICES=600 RATE_LIMIT_SCALE=100)
```

The e2e suite measures sync **independently of the app's own statistics**: it wraps `AudioBufferSourceNode.start`
in each page, computes the wall-clock moment each beep's first loud sample is heard, and compares phones. Results from a
development runs (test-tone source, two listeners): the beep-onset difference starts at ~7–13 ms right after the stream
starts and converges to ~1–3 ms within a few seconds as drift correction settles; with one listener on the WASM decoder
plus 150 ms latency / 60 ms jitter / 2 % loss the same convergence held (all < 20 ms after the first beep). (Same machine, so this validates clock sync + scheduling,
not real phone speaker/Bluetooth latency — see below.)

**Network simulation in any browser:** add `?netsim=delay:150,jitter:60,loss:2` to a listener URL.
Force the WASM decoder with `?wasm`. `?debug` exposes `window.__sw` (used by the e2e tests).

### Phase 0: measure on real phones (do this first)

1. `npm run build && npm run local`, host from the laptop, **Play test beeps instead** (a beep every second).
2. Join with several phones, put them side by side, record all of them with one external recorder/mic.
3. Open the recording in Audacity: each beep appears as a cluster; the spread of the onsets is your sync error. Target < 20 ms.
4. Residual offsets are speaker/Bluetooth latency: fix with the per-device **timing** slider or **Auto-calibrate**.

## Configuration

See [.env.example](.env.example). Key variables:

| Var | Where | Purpose |
|---|---|---|
| `REDIS_URL` / `STORE=memory` | server | room state |
| `CORS_ORIGINS` | server | allowed web origins (**required in production**; empty = deny cross-origin) |
| `TRUST_PROXY=1` | server | real client IPs behind a proxy (rate limits) |
| `INSTANCE_ID`, `INSTANCE_URL` | server | multi-node: owner lease + redirect URL |
| `MAX_DEVICES`, `RATE_LIMIT_SCALE`, `METRICS_TOKEN`, `SENTRY_DSN` | server | limits / ops |
| `MONGODB_URI`, `MONGODB_DB` | server | enables **accounts + saved rooms** (leave empty = anonymous rooms only) |
| `JWT_SECRET` | server | ≥ 32 random chars, required when `MONGODB_URI` is set (`openssl rand -base64 48`) |
| `COOKIE_DOMAIN` | server | e.g. `.example.com` when web and relay are sibling subdomains (cookies are `SameSite=Lax`, `Secure` in production) |
| `SYNCWAVE_SERVER_URL` | web | public relay URL, read at **request time** (no rebuild per environment); unset in dev → `<page host>:4000` |

## Accounts and saved rooms (MongoDB)

Optional. With `MONGODB_URI` set, people can register, keep **saved rooms** with a permanent 5-character code, PIN and defaults, and start them
again later (`/login`, `/register`, `/account`). Without it everything works anonymously as before.

- **What lives where:** MongoDB holds durable data only (users, sessions, saved rooms, a 90-day audit log). Live room state, owner leases and
  rate-limit counters stay in Redis / memory: nothing on the audio hot path touches MongoDB.
- **Auth:** scrypt password hashes; 15-minute JWT access token + rotating 30-day refresh token, stored hashed. Replaying an already-rotated
  refresh token revokes that whole session. Web uses httpOnly cookies (writes also check `Origin`); native clients send `x-client: native`
  and get tokens in the JSON body.
- **Reserved codes:** a saved room's code is never given to an anonymous room. Starting a saved room issues a fresh admin key to its
  owner and invalidates the previous one.
- **Privacy:** `GET /api/me/export` and `DELETE /api/me` (removes the user, sessions, saved rooms and audit rows).
- **Deploy on MongoDB Atlas:** create a free cluster, add your server's IPs to the allow-list, set `MONGODB_URI=mongodb+srv://…`.
  Indexes are created idempotently on boot. Enable Atlas continuous backup for production.
- `docker compose up` already includes a `mongo` service with a volume.

## Hosting from a phone (file mode)

Mobile browsers cannot capture other apps' audio, so on a phone the host console offers **Stream a file**: pick an MP3/M4A/WAV/MP4 on the phone
and it is streamed to the room (the phone plays the same synced copy). Needs a browser with the WebCodecs audio encoder (Chrome / Edge, recent
Safari) and HTTPS or `localhost`. Streaming *other apps* (YouTube, Spotify) from a phone needs the native apps in `apps/android` / `apps/ios`.

## Native hosts (other apps' audio from a phone)

| App | Where | What is verified |
|---|---|---|
| iPhone (ReplayKit) | `apps/ios` | The Swift core (`SyncWaveKit`) is **verified on macOS**: byte-exact packets/clock/capture-clock vs the TypeScript golden vectors (368 checks), audio conversion + Opus, and a real end-to-end run (Swift host → relay → independent listener that decodes the Opus and finds the tones). The SwiftUI app and broadcast extension are **written but not compiled** (need full Xcode + a device). |
| Both apps also **listen** | Listen tab | Join any room (web / laptop / desktop app / other phones) by code or link, keep playing with the screen off. iPhone core verified on macOS (`listener-check`, host → relay → listener, and a browser-hosted room played by the Swift listener); Android listener written, not compiled. |
| Android (AudioPlaybackCapture) | `apps/android` | Kotlin protocol library + tests replaying the same vectors, and the app (MediaProjection service, MediaCodec Opus, OkHttp). **Written but not compiled or run** (no Kotlin/Android SDK on the build machine). |

`packages/shared/test-vectors/protocol.json` is the contract: `packages/shared/src/vectors.test.ts` regenerates/validates it from the TypeScript code,
and the Swift and Kotlin ports must reproduce it exactly.

## Desktop app (SyncWave Local)

`apps/desktop` is an Electron app that runs the relay (in-memory, no Redis/Mongo) and the web UI on this computer and shows a QR code + LAN
address for phones on the same Wi-Fi: no terminal, no cloud, nothing leaves the machine. (Electron rather than Tauri: it needs only npm.)

```bash
npm run build -w @syncwave/web
npm run start -w @syncwave/desktop      # run it
npm run dist -w @syncwave/desktop       # installers in apps/desktop/dist (dmg / nsis / AppImage)
```

The host page opens in your default browser (Chrome/Edge are needed to capture tab audio). Installers are **unsigned** until you add
signing secrets (see `.github/workflows/desktop.yml`); macOS will warn on first open. Ports 3000 and 4000 must be free.

## Deploy

```bash
docker compose up --build          # web :3000, relay :4000, Redis      (--profile monitoring adds Prometheus)
```

- `deploy/fly.*.toml` — Fly.io (Mumbai `bom` first), `.github/workflows/ci.yml` — lint → typecheck → tests → build → e2e →
  Docker builds → staging on `main`, production on `v*` tags (add required reviewers on the `production` environment).
- Put a load balancer with **sticky routing by room code** in front of multiple relays. Each room has one owner node
  (Redis lease, 20 s, heartbeat every 5 s). A join that reaches the wrong node gets `wrong_node` + the owner's `INSTANCE_URL`
  and the client reconnects there automatically; if a node dies its rooms are reclaimed by whichever node the next join reaches.
- Cost: Opus 128 kbps ≈ 58 MB per listener-hour. A relay only forwards bytes (no encode/decode): the 500-listener load test
  delivered 100 % of 338 500 packets on one dev-laptop process.

## Security

- Admin key: 128-bit random, only its SHA-256 is stored; shown nowhere except the creating browser's local storage.
- Every admin action is authorised against the live admin socket (not just the key); only the admin socket may send audio.
- Room codes: 32-symbol alphabet, rate limits on create / lookup / join (misses are counted harder to stop guessing).
- Optional PIN (hashed per room) and approve-each-device; device cap; per-socket token buckets; `maxPayload` 16 KB;
  zod validation on every message; no audio is ever stored.

## Platform notes

| Issue | Handling |
|---|---|
| Tap needed before sound | "Join & turn on sound" is the gesture that starts the AudioContext |
| iPhone silent switch | `navigator.audioSession.type = 'playback'` + silent `<audio>` loop |
| Screen lock | Wake Lock API + "keep this screen open" hint |
| Only desktop Chrome/Edge can host | capability check with clear messages on the landing / host pages |
| Mac can't share system audio | host UI tells the user to share a tab |
| DRM sites (Netflix…) | capture yields no audio track → explanatory error |
| Legal | `/terms` mentions IPRS / PPL for public performance; landing avoids "stream Spotify/Netflix" wording |

## Known limits (be aware before launch)

- **Accounts, saved rooms and file hosting** are covered by integration tests (real MongoDB) and browser tests. Mongo failures degrade
  gracefully: anonymous rooms keep working and `/healthz` reports `mongo: false` (HTTP 503 so a load balancer can react).
- Safari/iOS file hosting depends on the browser shipping the WebCodecs audio encoder and `MediaElementAudioSourceNode`; it was only run in Chromium here.
- Video files: a host phone plays no local video (the picture would run ahead of the delayed sound). Use the delayed *Movie screen* on a Chromium host.

- **Real-device sync is not yet measured.** Everything above was verified in Chromium on one machine. Validate on the device lab
  in the plan (cheap + flagship Android, iPhones, Bluetooth speakers) — Phase 0 above. Safari's `getOutputTimestamp` is less precise
  (a latency fallback is used), so expect it to need the timing slider more often.
- Microphone **calibration and the movie screen need real hardware** (speakers + mic, a shared tab) and were not exercised end-to-end here;
  their DSP / queueing logic is unit-tested and the code paths typecheck and build.
- **Not yet exercised on hardware:** the iPhone and Android hosts (see the table above), and the Electron installers (the unsigned macOS app
  was built and started here; Windows/Linux builds and code signing were not).
- Docker images and the GitHub workflow were written but **not built/run** in this environment (no Docker daemon, no CI).
- The Redis ownership lease supports multi-node, but a real multi-node deployment behind a sticky load balancer was not load-tested.
