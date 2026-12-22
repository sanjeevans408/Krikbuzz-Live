import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { requireAdmin, requireAuth } from '../auth.js';
import { computeMatchScorecard } from '../cricket.js';
import type { BallRow, MatchRow } from '../db.js';
import { deliveryError, type MatchEngine } from '../simulator.js';
import { toBallEvent } from '../wsHub.js';

export function createMatchesRouter(db: DatabaseSync, engine: MatchEngine): Router {
  const router = Router();

  router.get('/', (_req, res) => {
    const matches = db.prepare('SELECT * FROM matches ORDER BY created_at ASC').all() as unknown as MatchRow[];
    const enriched = matches.map((m) => {
      const cycleBalls = db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
        .all(m.id, m.current_cycle) as unknown as BallRow[];
      return {
        id: m.id,
        title: m.title,
        teamA: m.team_a,
        teamB: m.team_b,
        status: m.status,
        currentInnings: m.current_innings,
        maxOvers: m.max_overs,
        lastSeq: m.last_seq,
        scorecard: computeMatchScorecard(m, cycleBalls),
      };
    });
    res.json({ matches: enriched });
  });

  router.get('/:id', (req, res) => {
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(req.params.id) as
      | MatchRow
      | undefined;
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const cycleBalls = db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
      .all(match.id, match.current_cycle) as unknown as BallRow[];

    const summariesRows = db
      .prepare(
        'SELECT innings, summary_json FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings ASC',
      )
      .all(match.id, match.current_cycle) as Array<{ innings: number; summary_json: string }>;

    const summaries = summariesRows.map((r) => ({
      innings: r.innings,
      highlights: JSON.parse(r.summary_json) as string[],
    }));

    res.json({
      match: {
        id: match.id,
        title: match.title,
        teamA: match.team_a,
        teamB: match.team_b,
        status: match.status,
        currentInnings: match.current_innings,
        currentCycle: match.current_cycle,
        maxOvers: match.max_overs,
        lastSeq: match.last_seq,
      },
      scorecard: {
        ...computeMatchScorecard(match, cycleBalls),
        recentDeliveries: cycleBalls.filter(b => b.innings === match.current_innings).slice(-6).map(toBallEvent),
      },
      summaries,
    });
  });

  router.get('/:id/balls', (req, res) => {
    const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(req.params.id);
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const sinceRaw = req.query.since;
    const since =
      typeof sinceRaw === 'string' && sinceRaw !== '' ? Math.max(0, Number.parseInt(sinceRaw, 10) || 0) : 0;

    const rows = db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
      .all(req.params.id, since) as unknown as BallRow[];

    res.json({ balls: rows.map(toBallEvent) });
  });

  router.post('/:id/simulate', requireAuth(db), requireAdmin, async (req, res) => {
    const matchId = String(req.params.id);
    const match = db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) as
      | MatchRow
      | undefined;
    if (!match) {
      res.status(404).json({ error: 'Match not found' });
      return;
    }

    const action = req.body?.action ?? 'step';
    if (action === 'stop' && matchId === 'demo') {
      engine.stopDemoLoop();
      res.json({ status: 'stopped', matchId });
      return;
    }
    if (action === 'start' && matchId === 'demo') {
      engine.startDemoLoop();
      res.json({ status: 'started', matchId });
      return;
    }

    if (action !== 'step') {
      res.status(400).json({ error: 'Unsupported simulator action' });
      return;
    }
    if (req.body?.ball !== undefined) {
      const error = deliveryError(req.body.ball);
      if (error) {
        res.status(400).json({ error });
        return;
      }
    }
    const ball = await engine.emitNextBall(matchId, req.body?.ball);
    if (!ball) {
      res.status(409).json({ error: 'Match is not live' });
      return;
    }
    res.status(201).json({ ball: toBallEvent(ball) });
  });

  return router;
}
