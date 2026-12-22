"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buildDeterministicCommentary = buildDeterministicCommentary;
exports.generateAiBallCommentary = generateAiBallCommentary;
exports.moderateChatText = moderateChatText;
exports.answerMatchQuestion = answerMatchQuestion;
exports.generateInningsSummary = generateInningsSummary;
const cricket_js_1 = require("./cricket.js");
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash';
async function callGemini(systemPrompt, userPrompt, timeoutMs = 4000) {
    if (!GEMINI_API_KEY)
        return null;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`;
        const res = await fetch(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
                systemInstruction: { parts: [{ text: systemPrompt }] },
                contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
                generationConfig: { temperature: 0.3, maxOutputTokens: 220 },
            }),
        });
        if (!res.ok)
            return null;
        const data = (await res.json());
        const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        return text || null;
    }
    catch {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
function buildDeterministicCommentary(ball) {
    const overLabel = `${ball.over_num - 1}.${ball.ball_in_over}`;
    if (ball.wicket) {
        if (ball.wicket_kind === 'run out')
            return `${overLabel} OUT! ${ball.batter} is run out.`;
        return `${overLabel} OUT! ${ball.bowler} gets ${ball.batter} (${ball.wicket_kind ?? 'out'}) — massive breakthrough!`;
    }
    if (ball.extra_type === 'wide') {
        return `${overLabel} Wide down the leg side by ${ball.bowler}, ${ball.runs_extras} extra run(s) added.`;
    }
    if (ball.extra_type === 'noball') {
        return `${overLabel} No-ball from ${ball.bowler}! ${ball.batter} takes ${ball.runs_batter} off it.`;
    }
    if (ball.extra_type === 'bye' || ball.extra_type === 'legbye') {
        const kind = ball.extra_type === 'bye' ? 'bye' : 'leg bye';
        return `${overLabel} ${ball.runs_extras} ${kind}${ball.runs_extras === 1 ? '' : 's'} added to the total.`;
    }
    if (ball.runs_batter === 6) {
        return `${overLabel} SIX! ${ball.batter} launches ${ball.bowler} high over the ropes!`;
    }
    if (ball.runs_batter === 4) {
        return `${overLabel} FOUR! Crisp boundary by ${ball.batter} off ${ball.bowler}.`;
    }
    if (ball.runs_batter === 0) {
        return `${overLabel} Dot ball! Tight delivery from ${ball.bowler} to ${ball.batter}.`;
    }
    return `${overLabel} ${ball.batter} works ${ball.bowler} for ${ball.runs_batter} run${ball.runs_batter > 1 ? 's' : ''}.`;
}
async function generateAiBallCommentary(ball) {
    const fallback = buildDeterministicCommentary(ball);
    if (!GEMINI_API_KEY)
        return fallback;
    const ballFact = JSON.stringify({
        over: `${ball.over_num - 1}.${ball.ball_in_over}`,
        batter: ball.batter,
        bowler: ball.bowler,
        runsBatter: ball.runs_batter,
        runsExtras: ball.runs_extras,
        extraType: ball.extra_type,
        wicket: Boolean(ball.wicket),
        wicketKind: ball.wicket_kind,
    });
    const aiLine = await callGemini('You are a crisp cricket commentator. Write exactly ONE vivid sentence of commentary using ONLY the provided ball JSON. Do not invent any score, over total, or player not in the JSON.', ballFact, 3000);
    return aiLine ? aiLine.replace(/\s+/g, ' ').slice(0, 220) : fallback;
}
const BLOCKED_PATTERNS = [
    /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|dick\w*|cunt\w*|slut\w*|whore\w*|motherfucker\w*)\b/i,
    /\b(kill\s+yourself|kys|die\s+bitch|i\s+will\s+kill|rape|terrorist)\b/i,
    /\b(nigger\w*|faggot\w*|chink\w*|retard\w*)\b/i,
    /\b(stupid\s+idiot|scam\s+link|buy\s+crypto\s+now)\b/i,
];
async function moderateChatText(text) {
    const trimmed = text.trim();
    if (!trimmed) {
        return { allowed: false, reason: 'Message cannot be empty' };
    }
    if (trimmed.length > 400) {
        return { allowed: false, reason: 'Message exceeds 400 character limit' };
    }
    for (const pattern of BLOCKED_PATTERNS) {
        if (pattern.test(trimmed)) {
            return { allowed: false, reason: 'Message blocked by AI moderation (abusive or toxic language)' };
        }
    }
    if (GEMINI_API_KEY) {
        const verdict = await callGemini('You are a strict chat moderator for a family-friendly cricket match chat. Reply ONLY with "ALLOW" or "BLOCK: <short reason>". Block hate speech, slurs, harassment, threats, explicit profanity, or spam.', trimmed, 2500);
        if (verdict && verdict.toUpperCase().startsWith('BLOCK')) {
            return {
                allowed: false,
                reason: verdict.replace(/^BLOCK:\s*/i, '').trim() || 'Message blocked by AI moderation',
            };
        }
    }
    return { allowed: true };
}
function answerDeterministically(scorecard, cycleBalls, question) {
    const q = question.toLowerCase().trim();
    if (cycleBalls.length === 0) {
        return 'No balls have been bowled yet in this match cycle, so match statistics are not available yet.';
    }
    const allBatters = scorecard.innings.flatMap((inn) => inn.batters.map((b) => ({ ...b, innings: inn.innings, team: inn.battingTeam })));
    const allBowlers = scorecard.innings.flatMap((inn) => inn.bowlers.map((b) => ({ ...b, innings: inn.innings, team: inn.bowlingTeam })));
    const activeInn = scorecard.innings.find((i) => i.innings === scorecard.currentInnings) ?? scorecard.innings[0];
    // Check if user asks about something clearly outside stored match data
    const outOfScopeKeywords = [
        'weather',
        'rain',
        'ticket',
        'price',
        'salary',
        'wife',
        'girlfriend',
        'age',
        'birthday',
        'tomorrow',
        'next match',
        'world cup 2011',
        'umpire name',
        'stadium capacity',
        'pitch report',
        'toss',
    ];
    if (outOfScopeKeywords.some(kw => new RegExp(`\\b${kw}\\b`).test(q))) {
        return 'I cannot answer that because the stored match data only contains ball-by-ball deliveries, scores, batting, and bowling statistics for this match.';
    }
    const namedTeams = [scorecard.teamA, scorecard.teamB].filter(team => q.includes(team.toLowerCase()));
    const team = namedTeams.length === 1 ? namedTeams[0] : null;
    const batters = allBatters.filter(b => !team || b.team === team);
    const bowlers = allBowlers.filter(b => !team || b.team === team);
    const batter = batters.find(b => q.includes(b.name.toLowerCase()));
    const bowler = bowlers.find(b => q.includes(b.name.toLowerCase()));
    const asksBowling = /wicket|bowl|conced|economy/.test(q);
    if (bowler && (asksBowling || !batter)) {
        return `${bowler.name} (${bowler.team}, Innings ${bowler.innings}) has bowled ${bowler.overs} overs, conceding ${bowler.runsConceded} runs and taking ${bowler.wickets} wicket${bowler.wickets === 1 ? '' : 's'} (Econ ${bowler.economy}).`;
    }
    if (batter && !asksBowling) {
        return `${batter.name} (${batter.team}, Innings ${batter.innings}) has scored ${batter.runs} runs off ${batter.balls} balls (${batter.fours} fours, ${batter.sixes} sixes)${batter.out ? `, dismissed (${batter.dismissal})` : ', not out'}.`;
    }
    if (q.includes('top scorer') || q.includes('highest run') || q.includes('most runs') || q.includes('leading run')) {
        if (batters.length === 0)
            return 'No batting data is recorded yet for that side.';
        const sorted = [...batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
        const top = sorted[0];
        const leaders = sorted.filter(b => b.runs === top.runs);
        if (leaders.length > 1)
            return `${leaders.map(b => b.name).join(' and ')} share the lead on ${top.runs} runs each.`;
        return `The top scorer so far is ${top.name} (${top.team}, Innings ${top.innings}) with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`;
    }
    if (q.includes('best bowler') || (q.includes('wicket') && /most|top|leading/.test(q))) {
        if (bowlers.length === 0)
            return 'No bowling data is recorded yet for that side.';
        const sorted = [...bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);
        const top = sorted[0];
        if (top.wickets === 0)
            return 'No bowler has taken a wicket yet.';
        const leaders = sorted.filter(b => b.wickets === top.wickets);
        if (leaders.length > 1)
            return `${leaders.map(b => b.name).join(' and ')} are level on ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} each.`;
        return `The leading wicket-taker is ${top.name} (${top.team}, Innings ${top.innings}) with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runsConceded} runs in ${top.overs} overs.`;
    }
    const remaining = Math.max(0, scorecard.maxOvers * 6 - activeInn.legalBalls);
    if (/target|runs?.*(?:need|required)|(?:need|required).*runs?|to win|required run rate/.test(q)) {
        if (scorecard.target === null)
            return 'The chase target will be set when the first innings ends.';
        const needed = Math.max(0, scorecard.target - activeInn.runs);
        if (!needed)
            return `${activeInn.battingTeam} reached the target of ${scorecard.target}.`;
        if (scorecard.status === 'completed') {
            if (needed === 1)
                return 'The match was tied.';
            return `${activeInn.bowlingTeam} won by ${needed - 1} runs.`;
        }
        const rate = remaining ? ` Required run rate: ${(needed * 6 / remaining).toFixed(2)}.` : '';
        return `Target ${scorecard.target}. ${activeInn.battingTeam} need ${needed} runs from ${remaining} balls.${rate}`;
    }
    if (/balls?.*(left|remain)|(?:left|remaining).*balls?/.test(q)) {
        return `${scorecard.status === 'completed' ? 0 : remaining} legal balls remain in the innings.`;
    }
    if (/\bscore\b|run rate|overs|status/.test(q)) {
        const selected = scorecard.innings.filter(inn => !team || team === inn.battingTeam);
        if (!selected.length)
            return `${team} have yet to bat.`;
        const parts = selected.map((inn) => `Innings ${inn.innings} (${inn.battingTeam}): ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate})`);
        const targetText = scorecard.target !== null ? ` Target is ${scorecard.target}.` : '';
        return `${parts.join(' | ')}.${targetText}`;
    }
    if (q.includes('six') || q.includes('6s') || q.includes('four') || q.includes('4s') || q.includes('boundar')) {
        const totalFours = batters.reduce((sum, b) => sum + b.fours, 0);
        const totalSixes = batters.reduce((sum, b) => sum + b.sixes, 0);
        return `${team ?? 'Both teams combined'}: ${totalFours} fours and ${totalSixes} sixes so far.`;
    }
    if (q.includes('last ball') || q.includes('latest') || q.includes('recent')) {
        const last = cycleBalls[cycleBalls.length - 1];
        return `Latest ball (${last.over_num - 1}.${last.ball_in_over}, Innings ${last.innings}): ${last.commentary ?? buildDeterministicCommentary(last)}`;
    }
    return null;
}
async function answerMatchQuestion(match, cycleBalls, question) {
    const scorecard = (0, cricket_js_1.computeMatchScorecard)(match, cycleBalls);
    const deterministic = answerDeterministically(scorecard, cycleBalls, question);
    if (deterministic !== null)
        return deterministic;
    const unavailable = 'I cannot answer that from the stored match data.';
    if (!GEMINI_API_KEY)
        return unavailable;
    const contextJson = JSON.stringify({
        title: scorecard.title,
        status: scorecard.status,
        currentInnings: scorecard.currentInnings,
        target: scorecard.target,
        innings: scorecard.innings.map((inn) => ({
            innings: inn.innings,
            battingTeam: inn.battingTeam,
            bowlingTeam: inn.bowlingTeam,
            runs: inn.runs,
            wickets: inn.wickets,
            overs: inn.overs,
            runRate: inn.runRate,
            batters: inn.batters,
            bowlers: inn.bowlers,
        })),
        lastBall: cycleBalls[cycleBalls.length - 1]
            ? {
                innings: cycleBalls[cycleBalls.length - 1].innings,
                over: `${cycleBalls[cycleBalls.length - 1].over_num - 1}.${cycleBalls[cycleBalls.length - 1].ball_in_over}`,
                batter: cycleBalls[cycleBalls.length - 1].batter,
                bowler: cycleBalls[cycleBalls.length - 1].bowler,
                runsBatter: cycleBalls[cycleBalls.length - 1].runs_batter,
                wicket: Boolean(cycleBalls[cycleBalls.length - 1].wicket),
            }
            : null,
    });
    const aiAnswer = await callGemini(`You are Krikbuzz Live AI. Answer the user's cricket question using ONLY the JSON match data below.
STRICT RULES:
1. Never invent, guess, or extrapolate any number, player, or event not in the JSON.
2. If the JSON does not contain the information needed to answer, refuse clearly: "I cannot answer that from the stored match data."
3. Keep the answer concise (1-2 sentences).
MATCH DATA: ${contextJson}`, question, 3500);
    if (!aiAnswer)
        return unavailable;
    // Grounding check: ensure every multi-digit or standalone number in AI answer exists in contextJson
    const allowedNumbers = new Set(contextJson.match(/\d+(?:\.\d+)?/g) ?? []);
    const answerNumbers = aiAnswer.match(/\d+(?:\.\d+)?/g) ?? [];
    const hasInventedNumber = answerNumbers.some((n) => !allowedNumbers.has(n));
    if (hasInventedNumber) {
        return unavailable;
    }
    return aiAnswer;
}
async function generateInningsSummary(match, inningsNum, inningsBalls) {
    const scorecard = (0, cricket_js_1.computeMatchScorecard)(match, inningsBalls);
    const inn = scorecard.innings.find((i) => i.innings === inningsNum);
    if (!inn)
        return ['Innings completed.'];
    const topBatter = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
    const topBowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
    const totalSixes = inn.batters.reduce((s, b) => s + b.sixes, 0);
    const totalFours = inn.batters.reduce((s, b) => s + b.fours, 0);
    const highlights = [
        `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
        topBatter
            ? `Top batter: ${topBatter.name} scored ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours}x4, ${topBatter.sixes}x6).`
            : `Boundary count: ${totalFours} fours and ${totalSixes} sixes.`,
        topBowler
            ? `Top bowler: ${topBowler.name} took ${topBowler.wickets}/${topBowler.runsConceded} in ${topBowler.overs} overs.`
            : `Bowlers claimed ${inn.wickets} wickets.`,
    ];
    if (!GEMINI_API_KEY)
        return highlights;
    const aiSummary = await callGemini('Summarize this cricket innings into exactly 3 short bullet highlights using ONLY the provided stats. Do not invent any numbers. Return 3 lines separated by newlines.', JSON.stringify({
        battingTeam: inn.battingTeam,
        runs: inn.runs,
        wickets: inn.wickets,
        overs: inn.overs,
        runRate: inn.runRate,
        topBatter,
        topBowler,
        totalFours,
        totalSixes,
    }), 3500);
    if (!aiSummary)
        return highlights;
    const lines = aiSummary
        .split('\n')
        .map(line => line.trim().replace(/^(?:[-*•]|\d+[.)])\s+/, ''))
        .filter(Boolean)
        .slice(0, 3);
    return lines.length === 3 ? lines : highlights;
}
