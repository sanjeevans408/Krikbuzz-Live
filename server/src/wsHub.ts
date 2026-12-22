import type { Server as HttpServer } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { WebSocketServer, WebSocket } from 'ws';
import type { BallRow, MatchRow } from './db.js';
import type { PubSubAdapter } from './pubsub.js';

export interface BallEventPayload {
  type: 'ball';
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBall: boolean;
  batter: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: string | null;
  wicket: boolean;
  wicketKind: string | null;
  commentary: string;
  createdAt: string;
}

export type WsOutboundMessage =
  | BallEventPayload
  | { type: 'commentary'; matchId: string; seq: number; commentary: string }
  | { type: 'chat'; matchId: string; message: unknown }
  | { type: 'leaderboard'; matchId: string; leaderboard: unknown }
  | { type: 'innings_summary'; matchId: string; cycle: number; innings: number; highlights: string[] }
  | { type: 'synced'; matchId: string; lastSeq: number }
  | { type: 'replay_reset'; matchId: string }
  | { type: 'innings_changed'; matchId: string }
  | { type: 'error'; error: string };

interface ClientSession {
  ws: WebSocket;
  matchId: string;
  syncing: boolean;
  lastSentSeq: number;
  buffer: BallEventPayload[];
}

export function toBallEvent(row: BallRow): BallEventPayload {
  return {
    type: 'ball',
    matchId: row.match_id,
    cycle: row.cycle,
    seq: row.seq,
    innings: row.innings,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    legalBall: Boolean(row.legal_ball),
    batter: row.batter,
    bowler: row.bowler,
    runsBatter: row.runs_batter,
    runsExtras: row.runs_extras,
    extraType: row.extra_type,
    wicket: Boolean(row.wicket),
    wicketKind: row.wicket_kind,
    commentary: row.commentary ?? '',
    createdAt: row.created_at,
  };
}

export class WsHub {
  private wss: WebSocketServer;
  private clientsByMatch = new Map<string, Set<ClientSession>>();
  private subscriptions = new Map<string, Promise<void>>();

  constructor(
    private db: DatabaseSync,
    private pubsub: PubSubAdapter,
    server: HttpServer,
  ) {
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (request, socket, head) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      if (url.pathname !== '/ws') {
        socket.destroy();
        return;
      }
      this.wss.handleUpgrade(request, socket, head, (ws) => {
        this.wss.emit('connection', ws, request);
      });
    });

    this.wss.on('connection', (ws, request) => {
      const url = new URL(request.url ?? '/', `http://${request.headers.host ?? 'localhost'}`);
      const matchId = url.searchParams.get('matchId') || 'demo';
      const sinceParam = url.searchParams.get('since');
      const hasSince = sinceParam !== null && sinceParam !== '';
      const sinceSeq = hasSince ? Math.max(0, Number.parseInt(sinceParam, 10) || 0) : 0;

      void this.handleConnection(ws, matchId, hasSince, sinceSeq).catch(() => ws.close(1011, 'Match sync unavailable'));
    });
  }

  private ensureMatchSubscription(matchId: string): Promise<void> {
    const channel = `match:${matchId}`;
    const existing = this.subscriptions.get(channel);
    if (existing) return existing;
    const ready = this.pubsub.subscribe(channel, (raw) => {
      try {
        const msg = JSON.parse(raw) as WsOutboundMessage;
        this.dispatchLocal(matchId, msg);
      } catch {
        // ignore malformed pubsub message
      }
    }).catch(error => {
      this.subscriptions.delete(channel);
      throw error;
    });
    this.subscriptions.set(channel, ready);
    return ready;
  }

  private async handleConnection(
    ws: WebSocket,
    matchId: string,
    hasSince: boolean,
    sinceSeq: number,
  ): Promise<void> {
    const match = this.db.prepare('SELECT id, current_cycle FROM matches WHERE id = ?').get(matchId) as
      | Pick<MatchRow, 'id' | 'current_cycle'>
      | undefined;

    if (!match) {
      ws.send(JSON.stringify({ type: 'error', error: `Match '${matchId}' not found` }));
      ws.close(1008, 'Match not found');
      return;
    }

    await this.ensureMatchSubscription(matchId);
    if (ws.readyState !== WebSocket.OPEN) return;
    const latest = this.db.prepare('SELECT last_seq FROM matches WHERE id = ?').get(matchId) as { last_seq: number };
    if (hasSince && sinceSeq > latest.last_seq) {
      // The client retained a cursor from a previous database.
      ws.send(JSON.stringify({ type: 'replay_reset', matchId }));
      hasSince = false;
      sinceSeq = 0;
    }

    const session: ClientSession = {
      ws,
      matchId,
      syncing: true,
      lastSentSeq: sinceSeq,
      buffer: [],
    };

    let set = this.clientsByMatch.get(matchId);
    if (!set) {
      set = new Set();
      this.clientsByMatch.set(matchId, set);
    }
    set.add(session);

    ws.on('close', () => {
      set?.delete(session);
    });

    ws.on('error', () => {
      set?.delete(session);
    });

    // Replay missed balls strictly in ascending seq order before live ones
    const missedRows = hasSince
      ? (this.db
          .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
          .all(matchId, sinceSeq) as unknown as BallRow[])
      : (this.db
          .prepare('SELECT b.* FROM balls b JOIN matches m ON b.match_id = m.id AND b.cycle = m.current_cycle WHERE m.id = ? ORDER BY b.seq ASC')
          .all(matchId) as unknown as BallRow[]);

    for (const row of missedRows) {
      if (ws.readyState !== WebSocket.OPEN) break;
      const evt = toBallEvent(row);
      ws.send(JSON.stringify(evt));
      if (evt.seq > session.lastSentSeq) {
        session.lastSentSeq = evt.seq;
      }
    }

    // Flush any live balls that arrived while replaying
    session.buffer.sort((a, b) => a.seq - b.seq);
    for (const bufferedEvt of session.buffer) {
      if (ws.readyState !== WebSocket.OPEN) break;
      if (bufferedEvt.seq > session.lastSentSeq) {
        ws.send(JSON.stringify(bufferedEvt));
        session.lastSentSeq = bufferedEvt.seq;
      }
    }
    session.buffer = [];
    session.syncing = false;

    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'synced', matchId, lastSeq: session.lastSentSeq }));
    }
  }

  private dispatchLocal(matchId: string, msg: WsOutboundMessage): void {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients || clients.size === 0) return;
    const serialized = JSON.stringify(msg);

    for (const session of clients) {
      if (session.ws.readyState !== WebSocket.OPEN) continue;

      if (msg.type === 'ball') {
        if (session.syncing) {
          session.buffer.push(msg);
          continue;
        }
        if (msg.seq <= session.lastSentSeq) {
          continue;
        }
        session.lastSentSeq = msg.seq;
      }

      session.ws.send(serialized);
    }
  }

  async broadcast(matchId: string, msg: WsOutboundMessage): Promise<void> {
    await this.ensureMatchSubscription(matchId);
    await this.pubsub.publish(`match:${matchId}`, JSON.stringify(msg));
  }

  getConnectionCount(matchId?: string): number {
    if (matchId) return this.clientsByMatch.get(matchId)?.size ?? 0;
    let total = 0;
    for (const set of this.clientsByMatch.values()) total += set.size;
    return total;
  }

  close(): void {
    for (const set of this.clientsByMatch.values()) {
      for (const session of set) {
        session.ws.close();
      }
    }
    this.clientsByMatch.clear();
    this.wss.close();
  }
}
