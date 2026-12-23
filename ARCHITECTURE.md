# Krikbuzz Live Architecture

## Component diagram

```mermaid
flowchart LR
  Fan[Fan browser / mobile]
  Client[React + Vite client]
  API[Express REST API]
  Hub[WebSocket hub]
  Engine[Demo match simulator]
  DB[(SQLite: users, matches, balls, predictions, chat)]
  Bus{Pub/Sub adapter}
  Redis[(Redis, optional)]
  Gemini[Gemini API, optional]

  Fan --> Client
  Client -->|HTTP /api| API
  Client -->|WS /ws| Hub
  API --> DB
  Engine -->|persist delivery and settle picks| DB
  Engine -->|ball, score, summary events| Hub
  Hub <-->|single process: in-memory events| Bus
  Bus <-->|multiple processes| Redis
  Engine -.->|commentary and innings summary| Gemini
  API -.->|moderation and match Q&A| Gemini
```

The Node.js process serves the built client, REST API, and WebSocket endpoint. The client uses REST to load match and social state, then listens on `/ws` for live events. The `demo` match is seeded at startup and the simulator records each delivery before broadcasting it.

## Data model

| Table | Purpose and important constraints |
| --- | --- |
| `users` | User identity, password hash, and `fan`/`admin` role; email is unique. |
| `matches` | Match metadata and live cursor (`current_innings`, `current_cycle`, `last_seq`, and `max_overs`); `demo` is the looping match. |
| `balls` | Persistent delivery ledger with cycle, innings, over, score, commentary, and globally increasing sequence per match; `(match_id, seq)` is unique. |
| `predictions` | One run-range pick per user, match, cycle, innings, and over; stores settlement result and points. |
| `chat_messages` | Persisted fan messages and author display data, ordered by creation time. |
| `innings_summaries` | One generated or deterministic summary per match cycle and innings. |

Indexes support ball replay by match/sequence, scorecard reads by cycle/innings/over, prediction settlement, and recent chat retrieval. References between tables are represented by IDs but are not enforced as SQLite foreign-key constraints.

## Live delivery and reconnect

1. The simulator calculates and commits a delivery, updates the match sequence, and settles any completed-over predictions in a SQLite write transaction.
2. The WebSocket hub publishes the ball event to local clients and, when configured, through Redis Pub/Sub to peer instances.
3. On reconnect, a client supplies its last received `seq`. The hub registers it in a syncing state, queries later persisted balls in ascending order, buffers concurrent live events, then flushes only events newer than the last replayed sequence.
4. If a stored cursor is ahead of the match cursor, the hub sends `replay_reset` so the client can rebuild state.

Without a cursor, the initial WebSocket snapshot is limited to the current match cycle. REST scorecard responses provide the current aggregate state.

## AI boundary

Gemini is optional and configured with environment variables, never source-controlled credentials. Commentary and innings summaries use stored delivery/scorecard facts; Q&A receives stored match context. When Gemini is not configured or returns no usable result, deterministic commentary and answers remain available, while local pattern checks provide baseline chat moderation.

## Trade-offs and scaling

- **SQLite keeps the demo self-contained.** It is durable on a persistent disk and simple for a single Node process, but writes serialize and a local SQLite file is not a shared database across separate hosts.
- **Redis Pub/Sub distributes transient events, not state.** It can fan out WebSocket messages across processes, but it does not replicate SQLite contents or retain messages for disconnected clients. Multi-instance deployments need a shared persistent database (for example, PostgreSQL) in addition to Redis; run the simulator on only one instance.
- **Replay comes from persisted balls.** This recovers missed deliveries after reconnect, but chat and leaderboard updates are refreshed from REST and are not part of the ball sequence.
- **One process has practical connection limits.** At very high fan counts, socket memory, file descriptors, and serialization CPU become bottlenecks. Scale WebSocket edge processes behind a load balancer, use shared persistence and Redis, and partition pub/sub channels by match when necessary.
- **External AI is best-effort.** Requests have short timeouts so the live match does not depend on the model. Deterministic/local fallbacks favor availability over richer generated output.
