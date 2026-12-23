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

- **Fan:** `fan@krikbuzz.live` / `Fan@1234` (or sign up via UI / `POST /api/auth/signup`)
- **Admin:** `admin@krikbuzz.live` / `Admin@1234` (unlocks admin simulation controls)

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

## Environment Variables

- `PORT` (default `3000`)
- `GEMINI_API_KEY` (optional — enables Gemini 2.5 Flash for async ball commentary, chat moderation, innings summaries, and grounded Q&A; deterministic grounded engine runs automatically when unset)
- `REDIS_URL` (optional — enables Redis pub/sub for multi-instance WebSocket fan-out)
- `DEMO_BALL_INTERVAL_MS` (default `2500`)
- `DEMO_MAX_OVERS` (default `5`)
- `JWT_SECRET` (override in production)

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
1. **Reconnect Replay Without Gaps or Duplicates:** On `WS /ws?matchId=<id>&since=<seq>`, `WsHub` registers the socket in `syncing = true` mode immediately so any live balls arriving during replay are buffered. It queries `balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC`, sends every missed ball in order, flushes buffered live balls with `seq > lastSentSeq`, and then switches to live delivery.
2. **Preventing AI Hallucinations:** Ball commentary uses only the single delivery's JSON and runs asynchronously so it never blocks live WebSocket delivery. "Ask the match" builds its context strictly from stored SQLite scorecard/ball rows, refuses out-of-scope queries (weather, future matches, etc.), and verifies any numbers in LLM output exist in the stored context.
3. **What Breaks First at 100,000 Fans:** A single Node.js process hits file-descriptor/memory limits and JSON serialization CPU saturation fanning out to 100k sockets, while SQLite's single-writer lock bottlenecks concurrent chat/prediction writes. Mitigation: horizontally scale stateless WS edge nodes behind a load balancer using Redis pub/sub (`REDIS_URL`), move persistence to Postgres with connection pooling, and shard pub/sub channels by `matchId`.
