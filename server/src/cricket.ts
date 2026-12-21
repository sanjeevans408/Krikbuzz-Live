import type { BallRow, MatchRow } from './db.js';

export type PredictionBucket = '0-5' | '6-10' | '11+';

export const VALID_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  out: boolean;
  dismissal: string | null;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface InningsScorecard {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  batters: BatterStats[];
  bowlers: BowlerStats[];
  recentBalls: BallRow[];
}

export interface MatchScorecard {
  matchId: string;
  title: string;
  teamA: string;
  teamB: string;
  status: string;
  currentInnings: number;
  currentCycle: number;
  maxOvers: number;
  lastSeq: number;
  target: number | null;
  innings: InningsScorecard[];
  nextPredictableOver: { innings: number; over: number } | null;
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const ballsInCurrent = legalBalls % 6;
  return `${completedOvers}.${ballsInCurrent}`;
}

export function computeRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function getBucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(predicted: PredictionBucket, actualRuns: number): {
  points: number;
  actualBucket: PredictionBucket;
} {
  const actualBucket = getBucketForRuns(actualRuns);
  if (predicted === actualBucket) {
    return { points: 10, actualBucket };
  }
  const idxPred = VALID_BUCKETS.indexOf(predicted);
  const idxAct = VALID_BUCKETS.indexOf(actualBucket);
  if (Math.abs(idxPred - idxAct) === 1) {
    return { points: 3, actualBucket };
  }
  return { points: 0, actualBucket };
}

export function computeInningsScorecard(
  match: MatchRow,
  inningsNum: number,
  balls: BallRow[],
): InningsScorecard {
  const battingTeam = inningsNum === 1 ? match.team_a : match.team_b;
  const bowlingTeam = inningsNum === 1 ? match.team_b : match.team_a;

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, { legalBalls: number; runsConceded: number; wickets: number }>();

  for (const b of balls) {
    const ballRuns = b.runs_batter + b.runs_extras;
    runs += ballRuns;
    if (b.legal_ball) legalBalls += 1;
    if (b.wicket) wickets += 1;

    let bat = batterMap.get(b.batter);
    if (!bat) {
      bat = {
        name: b.batter,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: null,
      };
      batterMap.set(b.batter, bat);
    }
    bat.runs += b.runs_batter;
    // Wides do not count as a ball faced by the batter
    if (b.extra_type !== 'wide') {
      bat.balls += 1;
    }
    if (b.runs_batter === 4) bat.fours += 1;
    if (b.runs_batter === 6) bat.sixes += 1;
    if (b.wicket) {
      bat.out = true;
      bat.dismissal = b.wicket_kind ?? 'out';
    }

    let bowl = bowlerMap.get(b.bowler);
    if (!bowl) {
      bowl = { legalBalls: 0, runsConceded: 0, wickets: 0 };
      bowlerMap.set(b.bowler, bowl);
    }
    if (b.legal_ball) bowl.legalBalls += 1;
    // Byes/leg-byes don't count against bowler, wides/no-balls/batter runs do
    if (b.extra_type !== 'bye' && b.extra_type !== 'legbye') {
      bowl.runsConceded += ballRuns;
    }
    if (b.wicket && b.wicket_kind !== 'run out') {
      bowl.wickets += 1;
    }
  }

  const bowlers: BowlerStats[] = Array.from(bowlerMap.entries()).map(([name, s]) => ({
    name,
    legalBalls: s.legalBalls,
    overs: formatOvers(s.legalBalls),
    runsConceded: s.runsConceded,
    wickets: s.wickets,
    economy: s.legalBalls > 0 ? Number(((s.runsConceded * 6) / s.legalBalls).toFixed(2)) : 0,
  }));

  return {
    innings: inningsNum,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: computeRunRate(runs, legalBalls),
    batters: Array.from(batterMap.values()),
    bowlers,
    recentBalls: balls.slice(-12),
  };
}

export function computeMatchScorecard(match: MatchRow, cycleBalls: BallRow[]): MatchScorecard {
  const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
  const inn2Balls = cycleBalls.filter((b) => b.innings === 2);

  const innings: InningsScorecard[] = [computeInningsScorecard(match, 1, inn1Balls)];
  if (match.current_innings >= 2 || inn2Balls.length > 0) {
    innings.push(computeInningsScorecard(match, 2, inn2Balls));
  }

  const target =
    match.current_innings >= 2 && innings[0] ? innings[0].runs + 1 : null;

  // Next predictable over: the next unstarted over in the current innings
  const activeInn = innings.find((i) => i.innings === match.current_innings);
  let nextPredictableOver: { innings: number; over: number } | null = null;
  if (match.status === 'live' && activeInn) {
    const startedOvers = new Set(
      cycleBalls.filter((b) => b.innings === match.current_innings).map((b) => b.over_num),
    );
    const completedOvers = Math.floor(activeInn.legalBalls / 6);
    const candidateOver = startedOvers.has(completedOvers + 1) ? completedOvers + 2 : completedOvers + 1;
    if (candidateOver <= match.max_overs) {
      nextPredictableOver = { innings: match.current_innings, over: candidateOver };
    }
  }

  return {
    matchId: match.id,
    title: match.title,
    teamA: match.team_a,
    teamB: match.team_b,
    status: match.status,
    currentInnings: match.current_innings,
    currentCycle: match.current_cycle,
    maxOvers: match.max_overs,
    lastSeq: match.last_seq,
    target,
    innings,
    nextPredictableOver,
  };
}
