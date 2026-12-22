"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.MatchEngine = void 0;
exports.nextStriker = nextStriker;
exports.getMatchLeaderboard = getMatchLeaderboard;
exports.seedDemoMatch = seedDemoMatch;
exports.deliveryError = deliveryError;
const node_crypto_1 = __importDefault(require("node:crypto"));
const cricket_js_1 = require("./cricket.js");
const ai_js_1 = require("./ai.js");
const wsHub_js_1 = require("./wsHub.js");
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
// Rebuild the pair from persisted deliveries so restart and replay agree.
function nextStriker(lineup, deliveries) {
    let [striker, partner] = lineup;
    const used = new Set([striker, partner]);
    for (const ball of deliveries) {
        // Respect recorded batters from manual deliveries and older simulations.
        if (ball.batter === partner)
            partner = striker;
        striker = ball.batter;
        used.add(striker);
        if (ball.wicket) {
            const incoming = lineup.find(name => !used.has(name));
            if (incoming) {
                striker = incoming;
                used.add(incoming);
            }
        }
        const penalty = ball.extra_type === 'wide' || ball.extra_type === 'noball' ? 1 : 0;
        const crossed = (ball.runs_batter + ball.runs_extras - penalty) % 2 === 1;
        const overEnded = Boolean(ball.legal_ball) && ball.ball_in_over === 6;
        if (crossed !== overEnded)
            [striker, partner] = [partner, striker];
    }
    return striker;
}
function getMatchLeaderboard(db, matchId) {
    const rows = db
        .prepare(`SELECT u.id AS userId, u.name AS name,
              COALESCE(SUM(p.points), 0) AS points,
              COUNT(p.id) AS predictionsCount,
              COALESCE(SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END), 0) AS exactHits
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ?
       GROUP BY u.id, u.name
       ORDER BY points DESC, exactHits DESC, u.name ASC`)
        .all(matchId);
    return rows;
}
function seedDemoMatch(db) {
    const existing = db.prepare('SELECT id FROM matches WHERE id = ?').get('demo');
    if (!existing) {
        const maxOvers = Number.parseInt(process.env.DEMO_MAX_OVERS ?? '5', 10) || 5;
        db.prepare(`INSERT INTO matches (id, title, team_a, team_b, status, current_innings, current_cycle, max_overs, last_seq, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run('demo', 'India vs Australia — Live T20', 'India', 'Australia', 'live', 1, 1, maxOvers, 0, new Date().toISOString());
    }
}
function deliveryError(ball) {
    if (!ball || typeof ball !== 'object' || Array.isArray(ball))
        return 'ball must be a delivery object';
    for (const runs of [ball.runsBatter, ball.runsExtras]) {
        if (runs !== undefined && (!Number.isSafeInteger(runs) || runs < 0))
            return 'Runs must be non-negative whole numbers';
    }
    if (ball.wicket !== undefined && typeof ball.wicket !== 'boolean')
        return 'wicket must be true or false';
    for (const name of [ball.batter, ball.bowler]) {
        if (name !== undefined && (typeof name !== 'string' || !name.trim()))
            return 'Player names must be non-empty text';
    }
    const extra = ball.extraType ?? null;
    if (![null, 'wide', 'noball', 'bye', 'legbye'].includes(extra))
        return 'Unknown extra type';
    if ((ball.runsExtras ?? 0) > 0 && !extra)
        return 'Specify an extra type for extra runs';
    if (extra && extra !== 'noball' && ball.runsBatter)
        return 'Only a no-ball can combine batter runs and extras';
    if (extra && (ball.runsExtras ?? 1) === 0)
        return 'An extra must add at least one run';
    if (ball.wicketKind != null && (!ball.wicket || typeof ball.wicketKind !== 'string' || !ball.wicketKind.trim())) {
        return 'A dismissal kind requires a wicket';
    }
    if (ball.wicket && extra === 'noball' && ball.wicketKind !== 'run out')
        return 'Only a run-out is supported on a no-ball';
    return null;
}
function pickRandomOutcome() {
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
class MatchEngine {
    db;
    wsHub;
    timer = null;
    running = false;
    constructor(db, wsHub) {
        this.db = db;
        this.wsHub = wsHub;
    }
    startDemoLoop(intervalMs = Number.parseInt(process.env.DEMO_BALL_INTERVAL_MS ?? '2500', 10) || 2500) {
        if (this.timer)
            return;
        this.timer = setInterval(() => {
            if (this.running)
                return;
            this.running = true;
            void this.emitNextBall('demo').finally(() => {
                this.running = false;
            });
        }, intervalMs);
        // Emit an initial ball quickly if demo has no balls yet
        const count = this.db.prepare('SELECT COUNT(*) AS cnt FROM balls WHERE match_id = ?').get('demo').cnt;
        if (count === 0) {
            void this.emitNextBall('demo');
        }
    }
    stopDemoLoop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
        }
    }
    async emitNextBall(matchId, override) {
        if (override !== undefined) {
            const error = deliveryError(override);
            if (error)
                throw new Error(error);
        }
        this.db.exec('BEGIN IMMEDIATE');
        let result;
        try {
            result = this.recordDelivery(matchId, override);
            this.db.exec('COMMIT');
        }
        catch (error) {
            this.db.exec('ROLLBACK');
            throw error;
        }
        if (!result)
            return null;
        const { insertedBall, match, summaryBalls, predictionsChanged } = result;
        await this.wsHub.broadcast(matchId, (0, wsHub_js_1.toBallEvent)(insertedBall));
        if (predictionsChanged) {
            await this.wsHub.broadcast(matchId, { type: 'leaderboard', matchId, leaderboard: getMatchLeaderboard(this.db, matchId) });
        }
        // Async AI commentary enrichment (non-blocking)
        if (process.env.GEMINI_API_KEY) {
            void (0, ai_js_1.generateAiBallCommentary)(insertedBall).then(async (aiLine) => {
                if (this.db.isOpen && aiLine && aiLine !== insertedBall.commentary) {
                    this.db.prepare('UPDATE balls SET commentary = ? WHERE id = ?').run(aiLine, insertedBall.id);
                    await this.wsHub.broadcast(matchId, {
                        type: 'commentary',
                        matchId,
                        seq: insertedBall.seq,
                        commentary: aiLine,
                    });
                }
            }).catch(error => console.error('Commentary update failed', error));
        }
        if (summaryBalls) {
            await this.wsHub.broadcast(matchId, { type: 'innings_changed', matchId });
            const highlights = await (0, ai_js_1.generateInningsSummary)(match, match.current_innings, summaryBalls);
            this.db
                .prepare(`INSERT OR REPLACE INTO innings_summaries (id, match_id, cycle, innings, summary_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`)
                .run(node_crypto_1.default.randomUUID(), matchId, match.current_cycle, match.current_innings, JSON.stringify(highlights), new Date().toISOString());
            await this.wsHub.broadcast(matchId, {
                type: 'innings_summary',
                cycle: match.current_cycle,
                matchId,
                innings: match.current_innings,
                highlights,
            });
        }
        return insertedBall;
    }
    // Score, settle and advance the innings while holding the same database write lock.
    recordDelivery(matchId, override) {
        const match = this.db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId);
        if (!match)
            return null;
        if (match.status !== 'live')
            return null;
        const cycleBalls = this.db
            .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
            .all(matchId, match.current_cycle);
        const innBalls = cycleBalls.filter((b) => b.innings === match.current_innings);
        const scorecard = (0, cricket_js_1.computeMatchScorecard)(match, cycleBalls);
        const currentInn = scorecard.innings.find((i) => i.innings === match.current_innings);
        const legalBallsCount = currentInn?.legalBalls ?? 0;
        const wicketsCount = currentInn?.wickets ?? 0;
        const currentOver = Math.floor(legalBallsCount / 6) + 1;
        const currentBallInOver = (legalBallsCount % 6) + 1;
        const battersPool = match.current_innings === 1 ? TEAM_A_BATTERS : TEAM_B_BATTERS;
        const bowlersPool = match.current_innings === 1 ? TEAM_B_BOWLERS : TEAM_A_BOWLERS;
        const batter = override?.batter ?? nextStriker(battersPool, innBalls);
        const bowler = override?.bowler ?? bowlersPool[(currentOver - 1) % bowlersPool.length];
        const outcome = override
            ? {
                runsBatter: override.runsBatter ?? 0,
                runsExtras: override.runsExtras ?? (override.extraType ? 1 : 0),
                extraType: override.extraType ?? null,
                wicket: override.wicket ?? false,
                wicketKind: override.wicketKind ?? (override.wicket ? 'caught' : null),
            }
            : pickRandomOutcome();
        const isLegal = outcome.extraType !== 'wide' && outcome.extraType !== 'noball';
        const nextSeq = match.last_seq + 1;
        const now = new Date().toISOString();
        const instantCommentary = (0, ai_js_1.buildDeterministicCommentary)({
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
        this.db.prepare('UPDATE matches SET last_seq = ? WHERE id = ?').run(nextSeq, matchId);
        const info = this.db
            .prepare(`INSERT INTO balls (
          match_id, cycle, seq, innings, over_num, ball_in_over, legal_ball,
          batter, bowler, runs_batter, runs_extras, extra_type, wicket, wicket_kind, commentary, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(matchId, match.current_cycle, nextSeq, match.current_innings, currentOver, currentBallInOver, isLegal ? 1 : 0, batter, bowler, outcome.runsBatter, outcome.runsExtras, outcome.extraType, outcome.wicket ? 1 : 0, outcome.wicketKind, instantCommentary, now);
        const insertedBall = this.db
            .prepare('SELECT * FROM balls WHERE id = ?')
            .get(info.lastInsertRowid);
        // Check over completion / innings completion
        const newLegalBalls = legalBallsCount + (isLegal ? 1 : 0);
        const newWickets = wicketsCount + (outcome.wicket ? 1 : 0);
        const newRuns = (currentInn?.runs ?? 0) + outcome.runsBatter + outcome.runsExtras;
        const overCompleted = isLegal && newLegalBalls % 6 === 0;
        const targetReached = match.current_innings === 2 && scorecard.target !== null && newRuns >= scorecard.target;
        const inningsEnded = newLegalBalls >= match.max_overs * 6 || newWickets >= 10 || targetReached;
        const predictionsChanged = (overCompleted || inningsEnded)
            && this.settleOverPredictions(matchId, match.current_cycle, match.current_innings, currentOver);
        if (inningsEnded) {
            this.db.prepare(`UPDATE predictions SET settled = 1
        WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num > ? AND settled = 0`)
                .run(matchId, match.current_cycle, match.current_innings, currentOver);
            if (match.current_innings === 1) {
                this.db.prepare('UPDATE matches SET current_innings = 2 WHERE id = ?').run(matchId);
            }
            else if (matchId === 'demo') {
                // Loop forever on demo match by advancing cycle and resetting to innings 1
                this.db
                    .prepare('UPDATE matches SET current_innings = 1, current_cycle = current_cycle + 1 WHERE id = ?')
                    .run(matchId);
            }
            else {
                this.db.prepare("UPDATE matches SET status = 'completed' WHERE id = ?").run(matchId);
            }
        }
        return { insertedBall, match, predictionsChanged, summaryBalls: inningsEnded ? [...innBalls, insertedBall] : null };
    }
    settleOverPredictions(matchId, cycle, innings, overNum) {
        const unsettled = this.db
            .prepare(`SELECT * FROM predictions
         WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND settled = 0`)
            .all(matchId, cycle, innings, overNum);
        if (unsettled.length === 0)
            return false;
        const overStats = this.db
            .prepare(`SELECT COALESCE(SUM(runs_batter + runs_extras), 0) AS totalRuns
         FROM balls
         WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ?`)
            .get(matchId, cycle, innings, overNum);
        const updateStmt = this.db.prepare('UPDATE predictions SET points = ?, actual_runs = ?, actual_bucket = ?, settled = 1 WHERE id = ?');
        for (const pred of unsettled) {
            const { points, actualBucket } = (0, cricket_js_1.scorePrediction)(pred.bucket, overStats.totalRuns);
            updateStmt.run(points, overStats.totalRuns, actualBucket, pred.id);
        }
        return true;
    }
}
exports.MatchEngine = MatchEngine;
