import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BallRow, MatchRow, PredictionRow } from './db.js';
import { computeMatchScorecard, scorePrediction, type PredictionBucket } from './cricket.js';
import { buildDeterministicCommentary, generateAiBallCommentary, generateInningsSummary } from './ai.js';
import { toBallEvent, type WsHub } from './wsHub.js';

const TEAM_A_BATTERS = [
  'Rohit Sharma',
  'Yashasvi Jaiswal',
  'Virat Kohli',
  'Suryakumar Yadav',
  'Rishabh Pant',
  'Hardik Pandya',
  'Ravindra Jadeja',
  'Axar Patel',
  'Kuldeep Yadav',
  'Jasprit Bumrah',
  'Arshdeep Singh',
];

const TEAM_B_BATTERS = [
  'Travis Head',
  'Mitchell Marsh',
  'Steve Smith',
  'Glenn Maxwell',
  'Marcus Stoinis',
  'Tim David',
  'Matthew Wade',
  'Pat Cummins',
  'Mitchell Starc',
  'Adam Zampa',
  'Josh Hazlewood',
];

const TEAM_A_BOWLERS = ['Jasprit Bumrah', 'Arshdeep Singh', 'Hardik Pandya', 'Kuldeep Yadav', 'Axar Patel'];
const TEAM_B_BOWLERS = ['Mitchell Starc', 'Pat Cummins', 'Josh Hazlewood', 'Adam Zampa', 'Glenn Maxwell'];

export interface LeaderboardEntry {
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  exactHits: number;
}

export function getMatchLeaderboard(db: DatabaseSync, matchId: string): LeaderboardEntry[] {
  const rows = db
    .prepare(
      `SELECT u.id AS userId, u.name AS name,
              COALESCE(SUM(p.points), 0) AS points,
              COUNT(p.id) AS predictionsCount,
              COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exactHits
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id, u.name
       ORDER BY points DESC, exactHits DESC, u.name ASC`,
    )
    .all(matchId) as unknown as LeaderboardEntry[];
  return rows;
}

export function seedDemoMatch(db: DatabaseSync): void {
  const existing = db.prepare('SELECT id FROM matches WHERE id = ?').get('demo');
  if (!existing) {
    const maxOvers = Number.parseInt(process.env.DEMO_MAX_OVERS ?? '5', 10) || 5;
    db.prepare(
      `INSERT INTO matches (id, title, team_a, team_b, status, current_innings, current_cycle, max_overs, last_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'demo',
      'India vs Australia — Live T20',
      'India',
      'Australia',
      'live',
      1,
      1,
      maxOvers,
      0,
      new Date().toISOString(),
    );
  }
}

export interface BallOutcomeInput {
  runsBatter?: number;
  runsExtras?: number;
  extraType?: string | null;
  wicket?: boolean;
  wicketKind?: string | null;
  batter?: string;
  bowler?: string;
}

function pickRandomOutcome(): Required<
  Pick<BallOutcomeInput, 'runsBatter' | 'runsExtras' | 'extraType' | 'wicket' | 'wicketKind'>
> {
  const r = Math.random();
  if (r < 0.055) {
    const kinds = ['bowled', 'caught', 'lbw', 'caught behind'];
    return {
      runsBatter: 0,
      runsExtras: 0,
      extraType: null,
      wicket: true,
      wicketKind: kinds[Math.floor(Math.random() * kinds.length)],
    };
  }
  if (r < 0.1) {
    return { runsBatter: 0, runsExtras: 1, extraType: 'wide', wicket: false, wicketKind: null };
  }
  if (r < 0.12) {
    return { runsBatter: 1, runsExtras: 1, extraType: 'noball', wicket: false, wicketKind: null };
  }
  if (r < 0.42) {
    return { runsBatter: 0, runsExtras: 0, extraType: null, wicket: false, wicketKind: null };
  }
  if (r < 0.7) {
    return { runsBatter: 1, runsExtras: 0, extraType: null, wicket: false, wicketKind: null };
  }
  if (r < 0.8) {
    return { runsBatter: 2, runsExtras: 0, extraType: null, wicket: false, wicketKind: null };
  }
  if (r < 0.93) {
    return { runsBatter: 4, runsExtras: 0, extraType: null, wicket: false, wicketKind: null };
  }
  return { runsBatter: 6, runsExtras: 0, extraType: null, wicket: false, wicketKind: null };
}

export class MatchEngine {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private db: DatabaseSync,
    private wsHub: WsHub,
  ) {}

  startDemoLoop(intervalMs = Number.parseInt(process.env.DEMO_BALL_INTERVAL_MS ?? '2500', 10) || 2500): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.running) return;
      this.running = true;
      void this.emitNextBall('demo').finally(() => {
        this.running = false;
      });
    }, intervalMs);
    // Emit an initial ball quickly if demo has no balls yet
    const count = (
      this.db.prepare('SELECT COUNT(*) AS cnt FROM balls WHERE match_id = ?').get('demo') as { cnt: number }
    ).cnt;
    if (count === 0) {
      void this.emitNextBall('demo');
    }
  }

  stopDemoLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async emitNextBall(matchId: string, override?: BallOutcomeInput): Promise<BallRow | null> {
    const match = this.db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId) as MatchRow | undefined;
    if (!match) return null;
    if (match.status !== 'live') return null;

    const cycleBalls = this.db
      .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
      .all(matchId, match.current_cycle) as unknown as BallRow[];

    const innBalls = cycleBalls.filter((b) => b.innings === match.current_innings);
    const scorecard = computeMatchScorecard(match, cycleBalls);
    const currentInn = scorecard.innings.find((i) => i.innings === match.current_innings);

    const legalBallsCount = currentInn?.legalBalls ?? 0;
    const wicketsCount = currentInn?.wickets ?? 0;
    const currentOver = Math.floor(legalBallsCount / 6) + 1;
    const currentBallInOver = (legalBallsCount % 6) + 1;

    const battersPool = match.current_innings === 1 ? TEAM_A_BATTERS : TEAM_B_BATTERS;
    const bowlersPool = match.current_innings === 1 ? TEAM_B_BOWLERS : TEAM_A_BOWLERS;

    const batter = override?.batter ?? battersPool[Math.min(wicketsCount, battersPool.length - 1)];
    const bowler = override?.bowler ?? bowlersPool[(currentOver - 1) % bowlersPool.length];

    const outcome = override
      ? {
          runsBatter: override.runsBatter ?? 0,
          runsExtras: override.runsExtras ?? 0,
          extraType: override.extraType ?? null,
          wicket: override.wicket ?? false,
          wicketKind: override.wicketKind ?? (override.wicket ? 'caught' : null),
        }
      : pickRandomOutcome();

    const isLegal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
    const nextSeq = match.last_seq + 1;
    const now = new Date().toISOString();

    const instantCommentary = buildDeterministicCommentary({
      over_num: currentOver,
      ball_in_over: currentBallInOver,
      batter,
      bowler,
      runs_batter: outcome.runsBatter,
      runs_extras: outcome.runsExtras,
      extra_type: outcome.extraType,
      wicket: outcome.wicket ? 1 : 0,
      wicket_kind: outcome.wicketKind,
    });

    this.db.exec('BEGIN IMMEDIATE');
    let insertedBall: BallRow;
    try {
      this.db.prepare('UPDATE matches SET last_seq = ? WHERE id = ?').run(nextSeq, matchId);
      const info = this.db
        .prepare(
          `INSERT INTO balls (
            match_id, cycle, seq, innings, over_num, ball_in_over, legal_ball,
            batter, bowler, runs_batter, runs_extras, extra_type, wicket, wicket_kind, commentary, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          matchId,
          match.current_cycle,
          nextSeq,
          match.current_innings,
          currentOver,
          currentBallInOver,
          isLegal ? 1 : 0,
          batter,
          bowler,
          outcome.runsBatter,
          outcome.runsExtras,
          outcome.extraType,
          outcome.wicket ? 1 : 0,
          outcome.wicketKind,
          instantCommentary,
          now,
        );
      insertedBall = this.db
        .prepare('SELECT * FROM balls WHERE id = ?')
        .get(info.lastInsertRowid) as unknown as BallRow;
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    // Broadcast ball immediately (< 1s guarantee, never blocked by AI)
    await this.wsHub.broadcast(matchId, toBallEvent(insertedBall));

    // Async AI commentary enrichment (non-blocking)
    if (process.env.GEMINI_API_KEY) {
      void generateAiBallCommentary(insertedBall).then(async (aiLine) => {
        if (aiLine && aiLine !== insertedBall.commentary) {
          this.db.prepare('UPDATE balls SET commentary = ? WHERE id = ?').run(aiLine, insertedBall.id);
          await this.wsHub.broadcast(matchId, {
            type: 'commentary',
            matchId,
            seq: insertedBall.seq,
            commentary: aiLine,
          });
        }
      });
    }

    // Check over completion / innings completion
    const newLegalBalls = legalBallsCount + (isLegal ? 1 : 0);
    const newWickets = wicketsCount + (outcome.wicket ? 1 : 0);
    const newRuns = (currentInn?.runs ?? 0) + outcome.runsBatter + outcome.runsExtras;
    const overCompleted = isLegal && newLegalBalls % 6 === 0;
    const targetReached =
      match.current_innings === 2 && scorecard.target !== null && newRuns >= scorecard.target;
    const inningsEnded = newLegalBalls >= match.max_overs * 6 || newWickets >= 10 || targetReached;

    if (overCompleted || inningsEnded) {
      await this.settleOverPredictions(matchId, match.current_cycle, match.current_innings, currentOver);
    }

    if (inningsEnded) {
      const allInnBalls = [...innBalls, insertedBall];
      const highlights = await generateInningsSummary(match, match.current_innings, allInnBalls);
      this.db
        .prepare(
          `INSERT OR REPLACE INTO innings_summaries (id, match_id, cycle, innings, summary_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(
          crypto.randomUUID(),
          matchId,
          match.current_cycle,
          match.current_innings,
          JSON.stringify(highlights),
          new Date().toISOString(),
        );
      await this.wsHub.broadcast(matchId, {
        type: 'innings_summary',
        matchId,
        innings: match.current_innings,
        highlights,
      });

      if (match.current_innings === 1) {
        this.db.prepare('UPDATE matches SET current_innings = 2 WHERE id = ?').run(matchId);
      } else if (matchId === 'demo') {
        // Loop forever on demo match by advancing cycle and resetting to innings 1
        this.db
          .prepare('UPDATE matches SET current_innings = 1, current_cycle = current_cycle + 1 WHERE id = ?')
          .run(matchId);
      } else {
        this.db.prepare("UPDATE matches SET status = 'completed' WHERE id = ?").run(matchId);
      }
    }

    return insertedBall;
  }

  private async settleOverPredictions(
    matchId: string,
    cycle: number,
    innings: number,
    overNum: number,
  ): Promise<void> {
    const unsettled = this.db
      .prepare(
        `SELECT * FROM predictions
         WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND settled = 0`,
      )
      .all(matchId, cycle, innings, overNum) as unknown as PredictionRow[];

    if (unsettled.length === 0) return;

    const overStats = this.db
      .prepare(
        `SELECT COALESCE(SUM(runs_batter + runs_extras), 0) AS totalRuns
         FROM balls
         WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ?`,
      )
      .get(matchId, cycle, innings, overNum) as { totalRuns: number };

    const updateStmt = this.db.prepare(
      'UPDATE predictions SET points = ?, actual_runs = ?, actual_bucket = ?, settled = 1 WHERE id = ?',
    );
    for (const pred of unsettled) {
      const { points, actualBucket } = scorePrediction(pred.bucket as PredictionBucket, overStats.totalRuns);
      updateStmt.run(points, overStats.totalRuns, actualBucket, pred.id);
    }

    const leaderboard = getMatchLeaderboard(this.db, matchId);
    await this.wsHub.broadcast(matchId, {
      type: 'leaderboard',
      matchId,
      leaderboard,
    });
  }
}
