import type { BallRow, MatchRow } from './db.js';
import { computeMatchScorecard, type MatchScorecard } from './cricket.js';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash';

async function callGemini(systemPrompt: string, userPrompt: string, timeoutMs = 4000): Promise<string | null> {
  if (!GEMINI_API_KEY) return null;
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
    if (!res.ok) return null;
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function buildDeterministicCommentary(ball: {
  over_num: number;
  ball_in_over: number;
  batter: string;
  bowler: string;
  runs_batter: number;
  runs_extras: number;
  extra_type: string | null;
  wicket: number;
  wicket_kind: string | null;
}): string {
  const overLabel = `${ball.over_num - 1}.${ball.ball_in_over}`;
  if (ball.wicket) {
    return `${overLabel} OUT! ${ball.bowler} gets ${ball.batter} (${ball.wicket_kind ?? 'out'}) — massive breakthrough!`;
  }
  if (ball.extra_type === 'wide') {
    return `${overLabel} Wide down the leg side by ${ball.bowler}, ${ball.runs_extras} extra run(s) added.`;
  }
  if (ball.extra_type === 'noball') {
    return `${overLabel} No-ball from ${ball.bowler}! ${ball.batter} takes ${ball.runs_batter} off it.`;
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

export async function generateAiBallCommentary(ball: BallRow): Promise<string> {
  const fallback = buildDeterministicCommentary(ball);
  if (!GEMINI_API_KEY) return fallback;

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

  const aiLine = await callGemini(
    'You are a crisp cricket commentator. Write exactly ONE vivid sentence of commentary using ONLY the provided ball JSON. Do not invent any score, over total, or player not in the JSON.',
    ballFact,
    3000,
  );
  return aiLine ? aiLine.replace(/\s+/g, ' ').slice(0, 220) : fallback;
}

const BLOCKED_PATTERNS: RegExp[] = [
  /\b(fuck\w*|shit\w*|bitch\w*|asshole\w*|bastard\w*|dick\w*|cunt\w*|slut\w*|whore\w*|motherfucker\w*)\b/i,
  /\b(kill\s+yourself|kys|die\s+bitch|i\s+will\s+kill|rape|terrorist)\b/i,
  /\b(nigger\w*|faggot\w*|chink\w*|retard\w*)\b/i,
  /\b(stupid\s+idiot|scam\s+link|buy\s+crypto\s+now)\b/i,
];

export async function moderateChatText(text: string): Promise<{ allowed: boolean; reason?: string }> {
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
    const verdict = await callGemini(
      'You are a strict chat moderator for a family-friendly cricket match chat. Reply ONLY with "ALLOW" or "BLOCK: <short reason>". Block hate speech, slurs, harassment, threats, explicit profanity, or spam.',
      trimmed,
      2500,
    );
    if (verdict && verdict.toUpperCase().startsWith('BLOCK')) {
      return {
        allowed: false,
        reason: verdict.replace(/^BLOCK:\s*/i, '').trim() || 'Message blocked by AI moderation',
      };
    }
  }

  return { allowed: true };
}

function answerDeterministically(scorecard: MatchScorecard, cycleBalls: BallRow[], question: string): string {
  const q = question.toLowerCase().trim();

  if (cycleBalls.length === 0) {
    return 'No balls have been bowled yet in this match cycle, so match statistics are not available yet.';
  }

  const allBatters = scorecard.innings.flatMap((inn) =>
    inn.batters.map((b) => ({ ...b, innings: inn.innings, team: inn.battingTeam })),
  );
  const allBowlers = scorecard.innings.flatMap((inn) =>
    inn.bowlers.map((b) => ({ ...b, innings: inn.innings, team: inn.bowlingTeam })),
  );
  const activeInn =
    scorecard.innings.find((i) => i.innings === scorecard.currentInnings) ?? scorecard.innings[0];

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
  if (outOfScopeKeywords.some((kw) => q.includes(kw))) {
    return 'I cannot answer that because the stored match data only contains ball-by-ball deliveries, scores, batting, and bowling statistics for this match.';
  }

  if (q.includes('top scorer') || q.includes('highest run') || q.includes('most runs') || q.includes('leading run')) {
    if (allBatters.length === 0) return 'No batting data is recorded yet.';
    const sorted = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
    const top = sorted[0];
    return `The top scorer so far is ${top.name} (${top.team}, Innings ${top.innings}) with ${top.runs} runs off ${top.balls} balls (${top.fours} fours, ${top.sixes} sixes).`;
  }

  if (q.includes('wicket') && (q.includes('most') || q.includes('top') || q.includes('leading') || q.includes('best bowler'))) {
    if (allBowlers.length === 0) return 'No bowling data is recorded yet.';
    const sorted = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);
    const top = sorted[0];
    return `The leading wicket-taker is ${top.name} (${top.team}, Innings ${top.innings}) with ${top.wickets} wicket${top.wickets === 1 ? '' : 's'} for ${top.runsConceded} runs in ${top.overs} overs.`;
  }

  if (q.includes('score') || q.includes('run rate') || q.includes('overs') || q.includes('status')) {
    const parts = scorecard.innings.map(
      (inn) =>
        `Innings ${inn.innings} (${inn.battingTeam}): ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate})`,
    );
    const targetText = scorecard.target !== null ? ` Target is ${scorecard.target}.` : '';
    return `${parts.join(' | ')}.${targetText}`;
  }

  if (q.includes('six') || q.includes('6s') || q.includes('four') || q.includes('4s') || q.includes('boundar')) {
    const totalFours = allBatters.reduce((sum, b) => sum + b.fours, 0);
    const totalSixes = allBatters.reduce((sum, b) => sum + b.sixes, 0);
    return `There have been ${totalFours} fours and ${totalSixes} sixes hit in this match so far.`;
  }

  if (q.includes('last ball') || q.includes('latest') || q.includes('recent')) {
    const last = cycleBalls[cycleBalls.length - 1];
    return `Latest ball (${last.over_num - 1}.${last.ball_in_over}, Innings ${last.innings}): ${last.commentary ?? buildDeterministicCommentary(last)}`;
  }

  // Check if question mentions a specific batter or bowler in the match
  const matchedBatter = allBatters.find((b) => q.includes(b.name.toLowerCase()));
  if (matchedBatter) {
    return `${matchedBatter.name} (${matchedBatter.team}, Innings ${matchedBatter.innings}) has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes)${matchedBatter.out ? `, dismissed (${matchedBatter.dismissal})` : ', not out'}.`;
  }

  const matchedBowler = allBowlers.find((b) => q.includes(b.name.toLowerCase()));
  if (matchedBowler) {
    return `${matchedBowler.name} (${matchedBowler.team}, Innings ${matchedBowler.innings}) has bowled ${matchedBowler.overs} overs, conceding ${matchedBowler.runsConceded} runs and taking ${matchedBowler.wickets} wicket${matchedBowler.wickets === 1 ? '' : 's'} (Econ ${matchedBowler.economy}).`;
  }

  // If asking about a specific player/fact not present
  if (q.includes('who is') || q.includes('how many') || q.includes('what is')) {
    return `I can only answer from the stored match data. Currently ${activeInn.battingTeam} is ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (RR ${activeInn.runRate}), and I do not have data matching that specific query.`;
  }

  return `${activeInn.battingTeam} is ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (Run Rate ${activeInn.runRate}). Ask me about the score, top scorer, top bowler, boundaries, or a player in the match!`;
}

export async function answerMatchQuestion(
  match: MatchRow,
  cycleBalls: BallRow[],
  question: string,
): Promise<string> {
  const scorecard = computeMatchScorecard(match, cycleBalls);
  const deterministic = answerDeterministically(scorecard, cycleBalls, question);

  if (!GEMINI_API_KEY || cycleBalls.length === 0) {
    return deterministic;
  }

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

  const aiAnswer = await callGemini(
    `You are Krikbuzz Live AI. Answer the user's cricket question using ONLY the JSON match data below.
STRICT RULES:
1. Never invent, guess, or extrapolate any number, player, or event not in the JSON.
2. If the JSON does not contain the information needed to answer, refuse clearly: "I cannot answer that from the stored match data."
3. Keep the answer concise (1-2 sentences).
MATCH DATA: ${contextJson}`,
    question,
    3500,
  );

  if (!aiAnswer) return deterministic;

  // Grounding check: ensure every multi-digit or standalone number in AI answer exists in contextJson
  const allowedNumbers = new Set(contextJson.match(/\d+(?:\.\d+)?/g) ?? []);
  const answerNumbers = aiAnswer.match(/\d+(?:\.\d+)?/g) ?? [];
  const hasInventedNumber = answerNumbers.some((n) => !allowedNumbers.has(n));
  if (hasInventedNumber) {
    return deterministic;
  }

  return aiAnswer;
}

export async function generateInningsSummary(
  match: MatchRow,
  inningsNum: number,
  inningsBalls: BallRow[],
): Promise<string[]> {
  const scorecard = computeMatchScorecard(match, inningsBalls);
  const inn = scorecard.innings.find((i) => i.innings === inningsNum);
  if (!inn) return ['Innings completed.'];

  const topBatter = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
  const topBowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
  const totalSixes = inn.batters.reduce((s, b) => s + b.sixes, 0);
  const totalFours = inn.batters.reduce((s, b) => s + b.fours, 0);

  const highlights: string[] = [
    `${inn.battingTeam} finished on ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`,
    topBatter
      ? `Top batter: ${topBatter.name} scored ${topBatter.runs} off ${topBatter.balls} balls (${topBatter.fours}x4, ${topBatter.sixes}x6).`
      : `Boundary count: ${totalFours} fours and ${totalSixes} sixes.`,
    topBowler
      ? `Top bowler: ${topBowler.name} took ${topBowler.wickets}/${topBowler.runsConceded} in ${topBowler.overs} overs.`
      : `Bowlers claimed ${inn.wickets} wickets.`,
  ];

  if (!GEMINI_API_KEY) return highlights;

  const aiSummary = await callGemini(
    'Summarize this cricket innings into exactly 3 short bullet highlights using ONLY the provided stats. Do not invent any numbers. Return 3 lines separated by newlines.',
    JSON.stringify({
      battingTeam: inn.battingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      topBatter,
      topBowler,
      totalFours,
      totalSixes,
    }),
    3500,
  );
  if (!aiSummary) return highlights;
  const lines = aiSummary
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 3);
  return lines.length === 3 ? lines : highlights;
}
