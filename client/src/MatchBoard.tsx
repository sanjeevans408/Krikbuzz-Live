import type { BallEvent, InningsScorecard, MatchScorecard } from './types';

export function ballLabel(ball: BallEvent): string {
  const total = ball.runsBatter + ball.runsExtras;
  if (ball.wicket) return total ? `W+${total}` : 'W';
  const extras: Record<string, string> = { wide: 'Wd', noball: 'Nb', bye: 'B', legbye: 'Lb' };
  const extra = ball.extraType && extras[ball.extraType];
  if (extra) return total === 1 ? extra : `${total}${extra}`;
  return String(total);
}

export function ballChipClass(ball: BallEvent): string {
  if (ball.wicket) return 'ball-chip wicket';
  if (ball.runsBatter === 6) return 'ball-chip six';
  if (ball.runsBatter === 4) return 'ball-chip four';
  return 'ball-chip';
}

export function MatchBoard({ score, innings, deliveries }: {
  score: MatchScorecard;
  innings: InningsScorecard;
  deliveries: BallEvent[];
}) {
  const limit = score.maxOvers * 6;
  const remaining = Math.max(0, limit - innings.legalBalls);
  const needed = score.target === null ? null : Math.max(0, score.target - innings.runs);
  const recent = deliveries.filter(ball => ball.innings === innings.innings).slice(-6);
  return (
    <section className="match-board" aria-label="Match scoreboard">
      <div className="scoreboard-card">
        <div className="ball-art" aria-hidden="true"><i /></div>
        <div className="team-label">Innings {innings.innings} <span> / </span> {innings.battingTeam} batting</div>
        <div className="score-big">{innings.runs}<span>/</span>{innings.wickets}</div>
        <div className="overs-line"><strong>{innings.overs}</strong> of {score.maxOvers} {score.maxOvers === 1 ? 'over' : 'overs'}</div>
        <div className="recent-balls">
          <span className="strip-label">Last six<br />deliveries</span>
          {recent.length ? recent.map(ball => (
            <span key={ball.seq} className={ballChipClass(ball)} title={ball.commentary} aria-label={ball.commentary}>{ballLabel(ball)}</span>
          )) : <span>Awaiting deliveries</span>}
        </div>
      </div>
      <div className="innings-card">
        <h2>Innings at a glance</h2>
        <div className="stat-pair">
          <div><span>Current run rate</span><strong>{innings.legalBalls ? innings.runRate.toFixed(2) : '—'}</strong></div>
          <div><span>{score.target === null ? 'Balls remaining' : 'Target'}</span><strong>{score.target ?? remaining}</strong></div>
        </div>
        <progress value={innings.legalBalls} max={limit} aria-label="Innings progress" />
        <div className="progress-label">{innings.legalBalls} of {limit} legal balls bowled</div>
        <div className="innings-foot">{needed === null ? `${innings.bowlingTeam} to bat next` : needed ? `${innings.battingTeam} need ${needed} from ${remaining} balls` : `${innings.battingTeam} reached the target`}</div>
      </div>
    </section>
  );
}
