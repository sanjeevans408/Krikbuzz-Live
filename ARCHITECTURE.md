# Krikbuzz Live Architecture

SQLite holds the match history. The React client reads the scorecard over HTTP and follows individual deliveries over WebSocket. One Node.js process normally serves the built client, runs the demo match, and handles both connections.

## Component diagram

```mermaid
flowchart LR
  Client["React client"]
  subgraph Server["Node.js server"]
    API["Express REST API"]
    Engine["Match simulator"]
    Hub["WebSocket hub"]
  end
  DB[("SQLite")]
  Bus["Per-match Pub/Sub<br/>In-memory or Redis"]
  AI["Gemini (optional)"]

  Client -->|HTTP /api| API
  API -->|admin simulation controls| Engine
  API -->|read state and save fan actions| DB
  Engine -->|commit delivery and settle picks| DB
  Engine -->|ball and match events| Hub
  API -->|accepted chat message| Hub
  Hub -->|publish| Bus
  Bus -->|deliver to subscribed hubs| Hub
  Hub -->|read missed balls| DB
  Hub -->|live events and replay via /ws| Client
  Engine -.->|commentary and summaries| AI
  API -.->|moderation and match questions| AI
```

## Data model

The `demo` match keeps the same `matches.id` when a new game starts. Its `current_cycle` advances, innings numbering starts again at 1, and `last_seq` continues increasing. A reconnecting fan can therefore use one cursor even across a game boundary.

| Table | What one row represents | Keys and relationships |
| --- | --- | --- |
| `users` | A fan or admin account with a display name and password hash. | `id` identifies the author of predictions and chat messages. Email is unique. |
| `matches` | A fixture, its teams, status, over limit, current cycle, innings, and last delivery sequence. | `id` identifies the match across all its cycles. |
| `balls` | One delivery, including batter, bowler, batter runs, extras, wicket, and commentary. | `(match_id, seq)` is unique. Every delivery gets a sequence number. Only legal balls advance the over. |
| `predictions` | One fan's run-range pick for an over, with its settlement status, actual runs, and points. | Unique on `(match_id, cycle, user_id, innings, over_num)`. The first delivery of the over locks picks. |
| `chat_messages` | An accepted message with its author's display name and timestamp. | `match_id` and `user_id` link match and author. Chat history spans cycles. |
| `innings_summaries` | A JSON list of highlights for a finished innings. | Unique on `(match_id, cycle, innings)`. |

The schema declares primary and unique keys. Application code manages the relationships between tables. The scorecard is calculated from the current cycle's deliveries. The leaderboard joins predictions to users and totals points across all cycles of the match. [SQLite schema](server/src/db.ts) · [Scorecard calculation](server/src/cricket.ts) · [Leaderboard query](server/src/simulator.ts)

## From delivery to reconnect

1. On a timer tick or an admin step, the simulator records the ball and advances the match cursor in one SQLite transaction. At an over or innings boundary, that transaction also settles eligible picks and advances the innings or cycle when due.
2. After commit, the hub publishes the ball on `match:<id>`. Each subscribed hub sends it to its local fans. The ball carries immediate commentary. Optional Gemini commentary can update the same row later and reach clients in a separate event keyed by `seq`.
3. A new socket at `/ws?matchId=demo` receives the current cycle's balls. A reconnect with `since=<seq>` receives all later balls in order. If the cursor exceeds the stored `last_seq`, the hub sends `replay_reset` and sends the current cycle.
4. The hub buffers live balls during replay, discards sequences already sent, then sends `synced`. The client refreshes the scorecard, recent chat, leaderboard, and signed-in fan's predictions over REST. Only deliveries have cursor-based replay. [WebSocket hub](server/src/wsHub.ts) · [Client reconnect handling](client/src/App.tsx)

## Trade-offs

- **SQLite and derived scores.** One file on persistent disk keeps setup simple and lets replay and scoring use the same delivery history. Writes serialize, and each scorecard read processes the current cycle's balls again.
- **One process by default.** In-memory Pub/Sub needs no separate service. Fan-out work and open sockets grow with the audience. With `REDIS_URL`, multiple hubs can subscribe to the same match channel. Redis carries transient events. Replicas on separate hosts also need shared persistence for reads and replay, and only one process should run the demo timer. Set `DISABLE_SIMULATOR=true` on replicas.
- **Commit before broadcast.** A process can stop between saving a ball and publishing it. The committed sequence lets the next connection recover that ball. A long disconnect increases the number of rows the hub loads and sends on reconnect.
- **Optional AI.** Publishing the delivery first keeps model latency off the live scoring path. Chat moderation and match questions can wait for a model response. Timeouts, local moderation rules, and deterministic text keep those features usable when Gemini is unavailable. [AI implementation](server/src/ai.ts)
