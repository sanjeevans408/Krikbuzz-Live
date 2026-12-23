# Krikbuzz Live

Follow a simulated India–Australia cricket match ball by ball. The scoreboard shows the last six deliveries, current run rate, and innings progress. During a chase, it also shows how many runs the batting side needs and how many legal balls remain.

## Screenshots

In the desktop match centre, select **Boundaries** or **Wickets** to filter the commentary. The next-over prediction stays visible alongside the feed.

![Desktop match centre showing India at 20/1 after 1.3 overs, ball-by-ball commentary, and the prediction for over three](docs/screenshots/desktop-match-centre.png)

<details>
<summary>Mobile scorecard</summary>

On a phone, open **Feed → Scorecard** to see each batter’s runs and balls faced, plus each bowler’s overs, runs, wickets, and economy rate.

![Mobile scorecard for the same innings, with batting and bowling figures above the Feed, Predict, Chat, and Ask AI navigation](docs/screenshots/mobile-scorecard.png)

</details>

## Quick Start

From the project root, use Node.js 24 and npm:

```bash
npm ci
npm run build
npm start
```

Open [the local match centre](http://localhost:3000). By default, each side gets five overs and the simulator bowls every 2.5 seconds. A new match starts after the chase ends. You can follow the score and ask match questions without signing in. Sign in to predict the next over or join the moderated fan chat.

### Demo Accounts

- **Local/test fan:** `fan@krikbuzz.live` / `Fan@1234` (or sign up via UI / `POST /api/auth/signup`)
- **Local/test admin:** `admin@krikbuzz.live` / `Admin@1234` (unlocks admin simulation controls)

These seeded credentials are for local testing only. Production requires a custom `JWT_SECRET` and `ADMIN_PASSWORD`; startup rejects missing/default production credentials and upgrades the seeded admin password if the database still contains the local default.

## Deploy on Render

Use one Node.js Web Service for the React app, Express API, and live WebSocket feed. Run these commands from the repository root.

| Render setting | Value |
| --- | --- |
| Root Directory | Leave blank |
| Build Command | `npm ci --include=dev && npm run build` |
| Start Command | `npm start` |
| Health Check Path | `/api/health` |

The build installs both packages, including TypeScript and Vite. The backend serves the built site at `/`, the API at `/api`, and WebSocket updates at `/ws` on Render's assigned port.

To keep SQLite data across deploys and restarts, attach a persistent disk at `/var/data` and set `DB_PATH=/var/data/krikbuzz.db`. [Render persistent disk documentation](https://render.com/docs/disks)

## Deploy the frontend on Vercel

Vercel serves the frontend, but it does not run this project's long-lived Express/WebSocket server. Deploy the backend separately using the Render settings above, then configure the Vercel project:

| Vercel setting | Value |
| --- | --- |
| Root Directory | `client` |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Environment Variable | `VITE_API_URL=https://<your-backend>.onrender.com` |

Set `VITE_API_URL` for the Production environment (and Preview if needed), then redeploy. The frontend uses this URL for both `/api` requests and the secure `/ws` connection. Leave it unset for local development, where Vite proxies requests to `http://localhost:3000`.

## Environment Variables

- `PORT` (default `3000`)
- `NODE_ENV` (`production` enables credential checks)
- `DB_PATH` (SQLite file path; use a persistent disk in production)
- `ADMIN_EMAIL` / `ADMIN_PASSWORD` (seeded admin account; use a unique password of at least 12 characters in production)
- `JWT_SECRET` (required in production; at least 32 non-default characters)
- `VITE_API_URL` (frontend build-time setting; the absolute origin of the separately deployed API/WebSocket backend)
- `GEMINI_API_KEY` (optional — enables Gemini for async ball commentary, chat moderation, innings summaries, and grounded Q&A; deterministic/local moderation fallbacks run when unset or unavailable)
- `GEMINI_MODEL` (default `gemini-2.5-flash`)
- `REDIS_URL` (optional — enables Redis pub/sub for multi-instance WebSocket fan-out)
- `DEMO_BALL_INTERVAL_MS` (default `2500`, capped at `3000`)
- `DEMO_MAX_OVERS` (default `5`)
- `DISABLE_SIMULATOR` (set to `true` on a replica that must not run the simulator)

`.env.example` documents these values; the application reads environment variables supplied by the shell or hosting provider and does not load `.env` files itself.

## Feature Status

| Feature | Status |
| --- | --- |
| Mobile-first scoreboard, scorecard, and ball-by-ball feed | Implemented |
| Live WebSocket updates and reconnect replay | Implemented; contract and 50-client load tests pass |
| Predictions, scoring, and leaderboard | Implemented |
| Persistent fan chat with rate limits and moderation | Implemented; Gemini moderation is optional |
| Ask the match | Implemented; deterministic answers work without Gemini |
| Always-live `demo` simulator | Implemented; emits at up to 3-second intervals while the server is running |
| Public deployment / incognito verification | Check the submitted live URL; not verified by local tests |

## AI Usage Log

- **Runtime:** Optional Gemini model (`GEMINI_MODEL`, default `gemini-2.5-flash`) is used for ball commentary, chat moderation, innings summaries, and match Q&A. Q&A is grounded in stored match data. Without a key or when Gemini is unavailable, deterministic commentary/answers and local moderation checks are used.
- **Development:** Copilot SDK in VS Code assisted with this requirements audit, documentation, and the production-configuration/simulator fixes. The project author should add any other AI tools used during the original build and review this entry for accuracy before submission.

## Scaling Across 2 Instances with Redis Pub/Sub (G1)
```bash
# Instance 1 (runs simulator)
PORT=3001 REDIS_URL=redis://127.0.0.1:6379 npm start

# Instance 2 (WS + API replica)
PORT=3002 REDIS_URL=redis://127.0.0.1:6379 DISABLE_SIMULATOR=true npm start
```

## Testing

```bash
npm test           # Scoring, strike rotation, match Q&A, and HTTP/WebSocket contracts
npm run test:load  # 50-client concurrent WS fan-out (<1s) + reconnect replay test
```

## API & WebSocket Contract
- `GET /api/health` -> `{ "status": "ok" }`
- `POST /api/auth/signup` `{ email, password, name }` -> `{ "token", "user" }` (`role: "fan"` enforced server-side)
- `POST /api/auth/login` `{ email, password }` -> `{ "token", "user" }`
- `GET /api/matches`
- `GET /api/matches/:id/balls?since=<seq>` -> `{ "balls": [...] }`
- `WS /ws?matchId=<id>&since=<seq>` -> `"type": "ball"` messages with increasing integer `"seq"`
- `POST /api/matches/:id/predictions` `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`)
- `GET /api/matches/:id/leaderboard`
- `POST /api/matches/:id/chat` `{ text }` (5 msgs / 10s rate limit; HTTP `422` on abusive content)
- `POST /api/matches/:id/ask` `{ question }` -> `{ "answer": "..." }`
- `POST /api/matches/:id/simulate` (Admin only)

## Architecture & Walkthrough Notes

See [ARCHITECTURE.md](ARCHITECTURE.md) for the component diagram, persisted data model, replay flow, and scaling trade-offs.

1. **Reconnect Replay Without Gaps or Duplicates:** On `WS /ws?matchId=<id>&since=<seq>`, `WsHub` registers the socket in `syncing = true` mode immediately so any live balls arriving during replay are buffered. It queries `balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`, sends every missed ball in order, flushes buffered live balls with `seq > lastSentSeq`, and then switches to live delivery.
2. **Preventing AI Hallucinations:** Ball commentary uses only the single delivery's JSON and runs asynchronously so it never blocks live WebSocket delivery. "Ask the match" builds its context strictly from stored SQLite scorecard/ball rows, refuses out-of-scope queries (weather, future matches, etc.), and verifies any numbers in LLM output exist in the stored context.
3. **What Breaks First at 100,000 Fans:** A single Node.js process hits file-descriptor/memory limits and JSON serialization CPU saturation fanning out to 100k sockets, while SQLite's single-writer lock bottlenecks concurrent chat/prediction writes. Mitigation: horizontally scale stateless WS edge nodes behind a load balancer using Redis pub/sub (`REDIS_URL`), move persistence to Postgres with connection pooling, and shard pub/sub channels by `matchId`.
