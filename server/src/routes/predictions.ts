import crypto from 'node:crypto';
import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { requireAuth, type AuthRequest } from '../auth.js';
import { VALID_BUCKETS, type PredictionBucket } from '../cricket.js';
import type { MatchRow, PredictionRow } from '../db.js';
import { getMatchLeaderboard } from '../simulator.js';

export function createPredictionsRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/:id/predictions', requireAuth(db), (req: AuthRequest, res) => {
    const matchId = String(req.params.id);
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) as
      | MatchRow
      | undefined;
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const { innings, over, bucket, cycle } = req.body ?? {};
    const innNum = Number(innings);
    const overNum = Number(over);

    if (!Number.isInteger(innNum) || innNum < 1 || innNum > 2) {
      res.status(400).json({ error: 'innings must be 1 or 2' });
      return;
    }
    if (!Number.isInteger(overNum) || overNum < 1 || overNum > match.max_overs) {
      res.status(400).json({ error: `over must be an integer between 1 and ${match.max_overs}` });
      return;
    }
    if (!VALID_BUCKETS.includes(bucket as PredictionBucket)) {
      res.status(400).json({ error: 'bucket must be one of: 0-5, 6-10, 11+' });
      return;
    }

    if (match.status !== 'live' || (cycle !== undefined && cycle !== match.current_cycle)) {
      res.status(409).json({ error: 'That match is over. Refresh the score before predicting.' });
      return;
    }
    if (innNum < match.current_innings) {
      res.status(409).json({ error: 'Predictions for completed innings are locked' });
      return;
    }

    // Lock once the over starts (any ball bowled in this innings & over)
    const started = db
      .prepare(
        'SELECT 1 FROM balls WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? LIMIT 1',
      )
      .get(match.id, match.current_cycle, innNum, overNum);

    if (started) {
      res.status(409).json({ error: 'Predictions are locked once the over starts' });
      return;
    }

    const userId = req.user!.id;
    const existing = db
      .prepare(
        `SELECT id FROM predictions
         WHERE match_id = ? AND cycle = ? AND user_id = ? AND innings = ? AND over_num = ?`,
      )
      .get(match.id, match.current_cycle, userId, innNum, overNum);

    if (existing) {
      res.status(409).json({ error: 'Only one prediction per fan per over is allowed' });
      return;
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const result = db.prepare(
      `INSERT INTO predictions (id, match_id, cycle, user_id, innings, over_num, bucket, settled, created_at)
       SELECT ?, m.id, m.current_cycle, ?, ?, ?, ?, 0, ? FROM matches m
       WHERE m.id = ? AND m.current_cycle = ? AND m.status = 'live' AND m.current_innings <= ?
       AND NOT EXISTS (SELECT 1 FROM balls b WHERE b.match_id = m.id AND b.cycle = m.current_cycle
                       AND b.innings = ? AND b.over_num = ?)
       ON CONFLICT(match_id, cycle, user_id, innings, over_num) DO NOTHING`,
    ).run(id, userId, innNum, overNum, bucket, now, match.id, match.current_cycle, innNum, innNum, overNum);
    if (!result.changes) {
      res.status(409).json({ error: 'That prediction is already locked.' });
      return;
    }

    const created = db.prepare('SELECT * FROM predictions WHERE id = ?').get(id) as unknown as PredictionRow;
    res.status(201).json({ prediction: created });
  });

  router.get('/:id/predictions', requireAuth(db), (req: AuthRequest, res) => {
    const matchId = String(req.params.id);
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) as
      | MatchRow
      | undefined;
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const rows = db
      .prepare(
        `SELECT * FROM predictions
         WHERE match_id = ? AND cycle = ? AND user_id = ?
         ORDER BY innings DESC, over_num DESC`,
      )
      .all(match.id, match.current_cycle, req.user!.id) as unknown as PredictionRow[];

    res.json({ predictions: rows });
  });

  router.get('/:id/leaderboard', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const leaderboard = getMatchLeaderboard(db, String(req.params.id));
    res.json({ leaderboard });
  });

  return router;
}
