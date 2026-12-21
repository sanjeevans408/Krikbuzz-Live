import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import WebSocket from 'ws';
import { createKrikbuzzApp, type AppInstance } from '../src/app.js';

let appInstance: AppInstance;
let baseUrl: string;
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
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
});

after(async () => {
  await appInstance.close();
});

async function api(path: string, options?: RequestInit) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers ?? {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body };
}

describe('Krikbuzz Live HTTP & WebSocket Contract', () => {
  let fanToken = '';
  let adminToken = '';

  it('GET /api/health returns ok', async () => {
    const res = await api('/api/health');
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'ok');
  });

  it('Auth signup/login enforces roles on the server', async () => {
    const signup = await api('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({
        email: 'testfan@example.com',
        password: 'Password123',
        name: 'Test Fan',
        role: 'admin', // Must be ignored by server
      }),
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.body.token);
    assert.equal(signup.body.user.role, 'fan');
    fanToken = signup.body.token;

    const adminLogin = await api('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email: 'admin@krikbuzz.live',
        password: process.env.ADMIN_PASSWORD ?? 'Admin@1234',
      }),
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.body.user.role, 'admin');
    adminToken = adminLogin.body.token;
  });

  it('POST /api/matches/:id/simulate is admin-only', async () => {
    const unauth = await api('/api/matches/demo/simulate', { method: 'POST', body: '{}' });
    assert.equal(unauth.status, 401);

    const asFan = await api('/api/matches/demo/simulate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: '{}',
    });
    assert.equal(asFan.status, 403);
  });

  it('Predictions lock when over starts, prevent doubles, and score after over', async () => {
    // Predict Over 1 before any ball is bowled
    const pred1 = await api('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(pred1.status, 201);

    // Double prediction for same over must fail
    const dup = await api('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(dup.status, 409);

    // Admin simulates 6 legal balls totaling 8 runs (in '6-10' bucket -> 10 pts)
    const outcomes = [
      { runsBatter: 2 },
      { runsBatter: 1 },
      { runsBatter: 0 },
      { runsBatter: 4 },
      { runsBatter: 1 },
      { runsBatter: 0 },
    ];
    for (const ball of outcomes) {
      const sim = await api('/api/matches/demo/simulate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ ball }),
      });
      assert.equal(sim.status, 201);
    }

    // Attempting to predict Over 1 after it started/finished must fail
    const latePred = await api('/api/matches/demo/predictions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(latePred.status, 409);

    // Leaderboard must reflect 10 points
    const lb = await api('/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.body.leaderboard[0].points, 10);
  });

  it('GET /api/matches/:id/balls?since=<seq> and WS replay missed balls in order', async () => {
    const ballsRes = await api('/api/matches/demo/balls?since=3');
    assert.equal(ballsRes.status, 200);
    assert.equal(ballsRes.body.balls.length, 3);
    assert.deepEqual(
      ballsRes.body.balls.map((b: { seq: number }) => b.seq),
      [4, 5, 6],
    );

    // Connect WS with since=2, expect balls 3, 4, 5, 6 then live ball 7
    const receivedSeqs: number[] = [];
    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(`${wsBaseUrl}/ws?matchId=demo&since=2`);
      const timer = setTimeout(() => {
        ws.close();
        reject(new Error('WS timeout'));
      }, 4000);

      ws.on('message', async (raw) => {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ball') {
          receivedSeqs.push(msg.seq);
          if (receivedSeqs.length === 5) {
            clearTimeout(timer);
            ws.close();
            resolve();
          }
        } else if (msg.type === 'synced') {
          // Trigger live ball 7 after replay completes
          await api('/api/matches/demo/simulate', {
            method: 'POST',
            headers: { Authorization: `Bearer ${adminToken}` },
            body: JSON.stringify({ ball: { runsBatter: 1 } }),
          });
        }
      });
    });

    assert.deepEqual(receivedSeqs, [3, 4, 5, 6, 7]);
  });

  it('Chat enforces AI moderation (422) and rate limit (5 per 10s -> 429)', async () => {
    const bad = await api('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'fuck this umpire' }),
    });
    assert.equal(bad.status, 422);

    for (let i = 1; i <= 5; i++) {
      const ok = await api('/api/matches/demo/chat', {
        method: 'POST',
        headers: { Authorization: `Bearer ${fanToken}` },
        body: JSON.stringify({ text: `Go India! #${i}` }),
      });
      assert.equal(ok.status, 201);
    }

    const limited = await api('/api/matches/demo/chat', {
      method: 'POST',
      headers: { Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: '6th message too fast' }),
    });
    assert.equal(limited.status, 429);
  });

  it('Ask the match returns grounded answers and refuses out-of-scope queries', async () => {
    const askScore = await api('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the current score?' }),
    });
    assert.equal(askScore.status, 200);
    assert.match(askScore.body.answer, /9\/0/);

    const askWeather = await api('/api/matches/demo/ask', {
      method: 'POST',
      body: JSON.stringify({ question: 'What is the weather tomorrow?' }),
    });
    assert.equal(askWeather.status, 200);
    assert.match(askWeather.body.answer, /cannot answer|only contains/i);
  });
});
