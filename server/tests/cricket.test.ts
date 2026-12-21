import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeInningsScorecard,
  computeRunRate,
  formatOvers,
  getBucketForRuns,
  scorePrediction,
} from '../src/cricket.js';
import { answerMatchQuestion, moderateChatText } from '../src/ai.js';
import type { BallRow, MatchRow } from '../src/db.js';

describe('Cricket scoring engine', () => {
  it('formats overs from legal balls only', () => {
    assert.equal(formatOvers(0), '0.0');
    assert.equal(formatOvers(1), '0.1');
    assert.equal(formatOvers(6), '1.0');
    assert.equal(formatOvers(11), '1.5');
    assert.equal(formatOvers(12), '2.0');
  });

  it('computes run rate accurately', () => {
    assert.equal(computeRunRate(0, 0), 0);
    assert.equal(computeRunRate(12, 6), 12);
    assert.equal(computeRunRate(15, 12), 7.5);
  });

  it('scores prediction buckets with 10 exact, 3 adjacent, 0 far', () => {
    assert.equal(getBucketForRuns(0), '0-5');
    assert.equal(getBucketForRuns(5), '0-5');
    assert.equal(getBucketForRuns(6), '6-10');
    assert.equal(getBucketForRuns(10), '6-10');
    assert.equal(getBucketForRuns(11), '11+');

    assert.equal(scorePrediction('0-5', 4).points, 10);
    assert.equal(scorePrediction('0-5', 8).points, 3);
    assert.equal(scorePrediction('0-5', 14).points, 0);
    assert.equal(scorePrediction('6-10', 3).points, 3);
    assert.equal(scorePrediction('6-10', 12).points, 3);
    assert.equal(scorePrediction('11+', 15).points, 10);
    assert.equal(scorePrediction('11+', 2).points, 0);
  });

  it('ignores wides and no-balls in legal ball count', () => {
    const match: MatchRow = {
      id: 'demo',
      title: 'India vs Australia',
      team_a: 'India',
      team_b: 'Australia',
      status: 'live',
      current_innings: 1,
      current_cycle: 1,
      max_overs: 5,
      last_seq: 3,
      created_at: new Date().toISOString(),
    };
    const balls: BallRow[] = [
      {
        id: 1,
        match_id: 'demo',
        cycle: 1,
        seq: 1,
        innings: 1,
        over_num: 1,
        ball_in_over: 1,
        legal_ball: 1,
        batter: 'Rohit Sharma',
        bowler: 'Mitchell Starc',
        runs_batter: 4,
        runs_extras: 0,
        extra_type: null,
        wicket: 0,
        wicket_kind: null,
        commentary: 'FOUR!',
        created_at: '',
      },
      {
        id: 2,
        match_id: 'demo',
        cycle: 1,
        seq: 2,
        innings: 1,
        over_num: 1,
        ball_in_over: 2,
        legal_ball: 0,
        batter: 'Rohit Sharma',
        bowler: 'Mitchell Starc',
        runs_batter: 0,
        runs_extras: 1,
        extra_type: 'wide',
        wicket: 0,
        wicket_kind: null,
        commentary: 'Wide',
        created_at: '',
      },
      {
        id: 3,
        match_id: 'demo',
        cycle: 1,
        seq: 3,
        innings: 1,
        over_num: 1,
        ball_in_over: 2,
        legal_ball: 1,
        batter: 'Rohit Sharma',
        bowler: 'Mitchell Starc',
        runs_batter: 6,
        runs_extras: 0,
        extra_type: null,
        wicket: 0,
        wicket_kind: null,
        commentary: 'SIX!',
        created_at: '',
      },
    ];

    const inn = computeInningsScorecard(match, 1, balls);
    assert.equal(inn.runs, 11);
    assert.equal(inn.legalBalls, 2);
    assert.equal(inn.overs, '0.2');
    assert.equal(inn.batters[0].runs, 10);
    assert.equal(inn.batters[0].balls, 2);
  });
});

describe('AI grounding & moderation', () => {
  it('blocks abusive chat messages', async () => {
    const clean = await moderateChatText('What a six by Rohit!');
    assert.equal(clean.allowed, true);

    const toxic = await moderateChatText('you are a fucking idiot');
    assert.equal(toxic.allowed, false);
  });

  it('answers grounded questions and refuses out-of-scope questions', async () => {
    const match: MatchRow = {
      id: 'demo',
      title: 'India vs Australia',
      team_a: 'India',
      team_b: 'Australia',
      status: 'live',
      current_innings: 1,
      current_cycle: 1,
      max_overs: 5,
      last_seq: 1,
      created_at: '',
    };
    const balls: BallRow[] = [
      {
        id: 1,
        match_id: 'demo',
        cycle: 1,
        seq: 1,
        innings: 1,
        over_num: 1,
        ball_in_over: 1,
        legal_ball: 1,
        batter: 'Virat Kohli',
        bowler: 'Pat Cummins',
        runs_batter: 6,
        runs_extras: 0,
        extra_type: null,
        wicket: 0,
        wicket_kind: null,
        commentary: 'SIX!',
        created_at: '',
      },
    ];

    const topScorer = await answerMatchQuestion(match, balls, 'Who is the top scorer?');
    assert.match(topScorer, /Virat Kohli/);
    assert.match(topScorer, /6 runs/);

    const refused = await answerMatchQuestion(match, balls, 'What is the weather forecast tomorrow?');
    assert.match(refused, /cannot answer|only contains/i);
  });
});
