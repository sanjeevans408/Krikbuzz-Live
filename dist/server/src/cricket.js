"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.VALID_BUCKETS = void 0;
exports.formatOvers = formatOvers;
exports.computeRunRate = computeRunRate;
exports.getBucketForRuns = getBucketForRuns;
exports.scorePrediction = scorePrediction;
exports.computeInningsScorecard = computeInningsScorecard;
exports.computeMatchScorecard = computeMatchScorecard;
exports.VALID_BUCKETS = ['0-5', '6-10', '11+'];
function formatOvers(legalBalls) {
    const completedOvers = Math.floor(legalBalls / 6);
    const ballsInCurrent = legalBalls % 6;
    return `${completedOvers}.${ballsInCurrent}`;
}
function computeRunRate(runs, legalBalls) {
    if (legalBalls <= 0)
        return 0;
    return Number(((runs * 6) / legalBalls).toFixed(2));
}
function getBucketForRuns(runs) {
    if (runs <= 5)
        return '0-5';
    if (runs <= 10)
        return '6-10';
    return '11+';
}
function scorePrediction(predicted, actualRuns) {
    const actualBucket = getBucketForRuns(actualRuns);
    if (predicted === actualBucket) {
        return { points: 10, actualBucket };
    }
    const idxPred = exports.VALID_BUCKETS.indexOf(predicted);
    const idxAct = exports.VALID_BUCKETS.indexOf(actualBucket);
    if (Math.abs(idxPred - idxAct) === 1) {
        return { points: 3, actualBucket };
    }
    return { points: 0, actualBucket };
}
function computeInningsScorecard(match, inningsNum, balls) {
    const battingTeam = inningsNum === 1 ? match.team_a : match.team_b;
    const bowlingTeam = inningsNum === 1 ? match.team_b : match.team_a;
    let runs = 0;
    let wickets = 0;
    let legalBalls = 0;
    const batterMap = new Map();
    const bowlerMap = new Map();
    for (const b of balls) {
        const ballRuns = b.runs_batter + b.runs_extras;
        runs += ballRuns;
        if (b.legal_ball)
            legalBalls += 1;
        if (b.wicket)
            wickets += 1;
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
        if (b.runs_batter === 4)
            bat.fours += 1;
        if (b.runs_batter === 6)
            bat.sixes += 1;
        if (b.wicket) {
            bat.out = true;
            bat.dismissal = b.wicket_kind ?? 'out';
        }
        let bowl = bowlerMap.get(b.bowler);
        if (!bowl) {
            bowl = { legalBalls: 0, runsConceded: 0, wickets: 0 };
            bowlerMap.set(b.bowler, bowl);
        }
        if (b.legal_ball)
            bowl.legalBalls += 1;
        // Byes/leg-byes don't count against bowler, wides/no-balls/batter runs do
        if (b.extra_type !== 'bye' && b.extra_type !== 'legbye') {
            bowl.runsConceded += ballRuns;
        }
        if (b.wicket && b.wicket_kind !== 'run out') {
            bowl.wickets += 1;
        }
    }
    const bowlers = Array.from(bowlerMap.entries()).map(([name, s]) => ({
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
function computeMatchScorecard(match, cycleBalls) {
    const inn1Balls = cycleBalls.filter((b) => b.innings === 1);
    const inn2Balls = cycleBalls.filter((b) => b.innings === 2);
    const innings = [computeInningsScorecard(match, 1, inn1Balls)];
    if (match.current_innings >= 2 || inn2Balls.length > 0) {
        innings.push(computeInningsScorecard(match, 2, inn2Balls));
    }
    const target = match.current_innings >= 2 && innings[0] ? innings[0].runs + 1 : null;
    // Next predictable over: the next unstarted over in the current innings
    const activeInn = innings.find((i) => i.innings === match.current_innings);
    let nextPredictableOver = null;
    if (match.status === 'live' && activeInn) {
        const startedOvers = new Set(cycleBalls.filter((b) => b.innings === match.current_innings).map((b) => b.over_num));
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
