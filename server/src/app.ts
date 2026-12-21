import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import type { DatabaseSync } from 'node:sqlite';
import { createDatabase } from './db.js';
import { seedUsers } from './auth.js';
import { createPubSub, type PubSubAdapter } from './pubsub.js';
import { WsHub } from './wsHub.js';
import { MatchEngine, seedDemoMatch } from './simulator.js';
import { createAuthRouter } from './routes/auth.js';
import { createMatchesRouter } from './routes/matches.js';
import { createPredictionsRouter } from './routes/predictions.js';
import { createChatRouter } from './routes/chat.js';
import { createAskRouter } from './routes/ask.js';

export interface AppInstance {
  app: express.Express;
  server: http.Server;
  db: DatabaseSync;
  pubsub: PubSubAdapter;
  wsHub: WsHub;
  engine: MatchEngine;
  close: () => Promise<void>;
}

export function createKrikbuzzApp(options?: {
  dbPath?: string;
  redisUrl?: string;
  startSimulator?: boolean;
  simulatorIntervalMs?: number;
}): AppInstance {
  const db = createDatabase(options?.dbPath);
  seedUsers(db);
  seedDemoMatch(db);

  const pubsub = createPubSub(options?.redisUrl);
  const app = express();
  const server = http.createServer(app);
  const wsHub = new WsHub(db, pubsub, server);
  const engine = new MatchEngine(db, wsHub);

  app.use(cors());
  app.use(express.json({ limit: '256kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      pubsub: pubsub.mode,
      connections: wsHub.getConnectionCount(),
    });
  });

  app.use('/api/auth', createAuthRouter(db));
  app.use('/api/matches', createMatchesRouter(db, engine));
  app.use('/api/matches', createPredictionsRouter(db));
  app.use('/api/matches', createChatRouter(db, wsHub));
  app.use('/api/matches', createAskRouter(db));

  // Serve built React frontend if available
  const clientDist = path.resolve(process.cwd(), 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^\/(?!api|ws).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    console.error('[Server Error]', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  if (options?.startSimulator) {
    engine.startDemoLoop(options.simulatorIntervalMs);
  }

  const close = async () => {
    engine.stopDemoLoop();
    wsHub.close();
    await pubsub.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    db.close();
  };

  return { app, server, db, pubsub, wsHub, engine, close };
}
