import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { answerMatchQuestion } from '../ai.js';
import type { BallRow, MatchRow } from '../db.js';

export function createAskRouter(db: DatabaseSync): Router {
  const router = Router();

  router.post('/:id/ask', async (req, res) => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id) as
      | MatchRow
      | undefined;
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const question = req.body?.question;
    if (typeof question !== 'string' || question.trim().length === 0) {
      res.status(400).json({ error: 'question is required' });
      return;
    }

    const cycleBalls = db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
      .all(match.id, match.current_cycle) as unknown as BallRow[];

    const answer = await answerMatchQuestion(match, cycleBalls, question.trim());
    res.json({ answer });
  });

  return router;
}
