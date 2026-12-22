export interface User {
  id: string;
  email: string;
  name: string;
  role: 'fan' | 'admin';
}

export interface BallEvent {
  type: 'ball';
  matchId: string;
  cycle: number;
  seq: number;
  innings: number;
  over: number;
  ballInOver: number;
  legalBall: boolean;
  batter: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: string | null;
  wicket: boolean;
  wicketKind: string | null;
  commentary: string;
  createdAt: string;
}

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
}

export interface MatchScorecard {
  recentDeliveries?: BallEvent[];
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

export interface Prediction {
  id: string;
  cycle: number;
  innings: number;
  over_num: number;
  bucket: '0-5' | '6-10' | '11+';
  points: number | null;
  actual_runs: number | null;
  actual_bucket: string | null;
  settled: number;
}

export interface LeaderboardEntry {
  userId: string;
  name: string;
  points: number;
  predictionsCount: number;
  exactHits: number;
}

export interface ChatMessage {
  id: string;
  match_id: string;
  user_id: string;
  user_name: string;
  text: string;
  created_at: string;
}

export interface InningsSummary {
  innings: number;
  highlights: string[];
}
