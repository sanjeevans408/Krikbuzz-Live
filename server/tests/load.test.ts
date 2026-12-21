import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createKrikbuzzApp, type AppInstance } from '../src/app.js';

let appInstance: AppInstance;
let wsBaseUrl: string;

before(async () => {
  appInstance = createKrikbuzzApp({
    dbPath: ':memory:',
    startSimulator: false,
  });
  await new Promise<void>((resolve) => {
    appInstance.server.listen(0, () => resolve());
  });
  const addr = appInstance.server.address();
  assert(addr && typeof addr === 'object');
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

after(async () => {
  await appInstance.close();
});

describe('50-client realtime fan-out & reconnect load test', () => {
  it('delivers every ball to 50 concurrent WebSocket clients within 1 second', async () => {
    const CLIENT_COUNT = 50;
    const BALLS_TO_EMIT = 5;

    const clients: WebSocket[] = [];
    const receivedByClient = new Map<number, Array<{ seq: number; receivedAt: number }>>();

    // Connect 50 clients
    await Promise.all(
      Array.from({ length: CLIENT_COUNT }, (_, idx) => {
        receivedByClient.set(idx, []);
        return new Promise<void>((resolve, reject) => {
          const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo`);
          clients.push(ws);
          ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'synced') resolve();
            if (msg.type === 'ball') {
              receivedByClient.get(idx)!.push({ seq: msg.seq, receivedAt: Date.now() });
            }
          });
          ws.on('error', reject);
        });
      }),
    );

    const emittedAt = new Map<number, number>();
    for (let i = 0; i < BALLS_TO_EMIT; i++) {
      const start = Date.now();
      const ball = await appInstance.engine.emitNextBall('demo');
      assert(ball);
      emittedAt.set(ball.seq, start);
    }

    // Wait up to 1000ms for all 50 clients to receive all 5 balls
    const deadline = Date.now() + 1000;
    while (Date.now() < deadline) {
      const allDone = Array.from(receivedByClient.values()).every((arr) => arr.length >= BALLS_TO_EMIT);
      if (allDone) break;
      await new Promise((r) => setTimeout(r, 20));
    }

    for (let idx = 0; idx < CLIENT_COUNT; idx++) {
      const arr = receivedByClient.get(idx)!;
      assert.equal(arr.length, BALLS_TO_EMIT, `Client ${idx} missed balls`);
      for (const item of arr) {
        const latency = item.receivedAt - (emittedAt.get(item.seq) ?? item.receivedAt);
        assert.ok(latency < 1000, `Client ${idx} latency ${latency}ms exceeded 1000ms`);
      }
    }

    // Disconnect 1 client, emit 3 more balls, reconnect with since=5 and verify replay 6,7,8
    clients[0].close();
    for (let i = 0; i < 3; i++) {
      await appInstance.engine.emitNextBall('demo');
    }

    const replayedSeqs: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=5`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('Reconnect replay timeout'));
      }, 2000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') replayedSeqs.push(msg.seq);
        if (msg.type === 'synced') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
    });

    assert.deepEqual(replayedSeqs, [6, 7, 8]);

    for (const ws of clients) {
      if (ws.readyState === WebSocket.OPEN) ws.close();
    }
  });
});
