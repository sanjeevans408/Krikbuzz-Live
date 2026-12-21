import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { requireAuth, type AuthRequest } from '../auth.js';
import { moderateChatText } from '../ai.js';
import type { ChatRow } from '../db.js';
import type { WsHub } from '../wsHub.js';

const RATE_WINDOW_MS = 10_000;
const RATE_MAX_MESSAGES = 5;

export function createChatRouter(db: DatabaseSync, wsHub: WsHub): Router {
  const router = Router();
  const userTimestamps = new Map<string, number[]>();

  router.get('/:id/chat', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const rows = db
      .prepare('SELECT * FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(req.params.id) as unknown as ChatRow[];

    res.json({ messages: rows.reverse() });
  });

  router.post('/:id/chat', requireAuth(db), async (req: AuthRequest, res) => {
    const matchId = String(req.params.id);
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const text = req.body?.text;
    if (typeof text !== 'string' || text.trim().length === 0) {
      res.status(400).json({ error: 'text is required' });
      return;
    }

    // Rate limit: 5 messages per 10 seconds per user
    const userId = req.user!.id;
    const now = Date.now();
    const recent = (userTimestamps.get(userId) ?? []).filter((ts) => now - ts < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_MESSAGES) {
      userTimestamps.set(userId, recent);
      res.status(429).json({
        error: 'Rate limit exceeded: maximum 5 messages per 10 seconds',
      });
      return;
    }

    // AI moderation
    const moderation = await moderateChatText(text);
    if (!moderation.allowed) {
      res.status(422).json({
        error: moderation.reason ?? 'Message blocked by AI moderation',
      });
      return;
    }

    recent.push(now);
    userTimestamps.set(userId, recent);

    const message: ChatRow = {
      id: crypto.randomUUID(),
      match_id: matchId,
      user_id: userId,
      user_name: req.user!.name,
      text: text.trim(),
      created_at: new Date().toISOString(),
    };

    db.prepare(
      'INSERT INTO chat_messages (id, match_id, user_id, user_name, text, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      message.id,
      message.match_id,
      message.user_id,
      message.user_name,
      message.text,
      message.created_at,
    );

    await wsHub.broadcast(matchId, {
      type: 'chat',
      matchId,
      message,
    });

    res.status(201).json({ message });
  });

  return router;
}
