# Krikbuzz Live

Real-time mobile-first cricket match centre with AI commentary, over-by-over predictions, moderated fan chat, grounded match Q&A, PWA offline scorecard support, wicket notifications, and voice "Ask the match".

## Quick Start

```bash
npm install
npm --prefix client install
npm run build
npm start
```

Open `http://localhost:3000`. The always-live `demo` match emits a ball every 2.5 seconds and loops continuously across innings and match cycles.

### Demo Accounts
- **Fan:** `fan@krikbuzz.live` / `Fan@1234` (or sign up via UI / `POST /api/auth/signup`)
- **Admin:** `admin@krikbuzz.live` / `Admin@1234` (unlocks admin simulation controls)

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
npm test       # Unit & HTTP/WS contract tests (13 tests)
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
