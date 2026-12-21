import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  BallEvent,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchScorecard,
  Prediction,
  User,
} from './types';

type TabId = 'feed' | 'predict' | 'chat' | 'ask';

const STORAGE_TOKEN = 'krikbuzz_token';
const STORAGE_USER = 'krikbuzz_user';
const STORAGE_SCORECARD = 'krikbuzz_cached_scorecard_demo';

function formatBallLabel(b: BallEvent): string {
  if (b.wicket) return 'W';
  if (b.extraType === 'wide') return 'Wd';
  if (b.extraType === 'noball') return 'Nb';
  return String(b.runsBatter + b.runsExtras);
}

function ballChipClass(b: BallEvent): string {
  if (b.wicket) return 'ball-chip wicket';
  if (b.runsBatter === 6) return 'ball-chip six';
  if (b.runsBatter === 4) return 'ball-chip four';
  return 'ball-chip';
}

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('feed');
  const [user, setUser] = useState<User | null>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_USER);
      return raw ? (JSON.parse(raw) as User) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState<string | null>(() => localStorage.getItem(STORAGE_TOKEN));

  const [scorecard, setScorecard] = useState<MatchScorecard | null>(() => {
    try {
      const cached = localStorage.getItem(STORAGE_SCORECARD);
      return cached ? (JSON.parse(cached) as MatchScorecard) : null;
    } catch {
      return null;
    }
  });
  const [balls, setBalls] = useState<BallEvent[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);

  const [wsState, setWsState] = useState<'connecting' | 'live' | 'reconnecting' | 'offline'>('connecting');
  const [isOnline, setIsOnline] = useState<boolean>(navigator.onLine);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Notifications
  const [wicketAlerts, setWicketAlerts] = useState(false);

  // Auth modal
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  // Predictions
  const [predMessage, setPredMessage] = useState<string | null>(null);

  // Chat
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  // Ask
  const [askInput, setAskInput] = useState('');
  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef<number>(0);
  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const wicketAlertsRef = useRef(wicketAlerts);
  wicketAlertsRef.current = wicketAlerts;

  const authHeaders = useMemo<Record<string, string>>(() => {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) h.Authorization = `Bearer ${token}`;
    return h;
  }, [token]);

  const refreshMatchState = useCallback(async () => {
    try {
      const [matchRes, lbRes, chatRes] = await Promise.all([
        fetch('/api/matches/demo'),
        fetch('/api/matches/demo/leaderboard'),
        fetch('/api/matches/demo/chat'),
      ]);
      if (!matchRes.ok) throw new Error('Failed to load match');
      const matchData = (await matchRes.json()) as {
        scorecard: MatchScorecard;
        summaries: InningsSummary[];
      };
      setScorecard(matchData.scorecard);
      setSummaries(matchData.summaries ?? []);
      localStorage.setItem(STORAGE_SCORECARD, JSON.stringify(matchData.scorecard));

      if (lbRes.ok) {
        const lbData = (await lbRes.json()) as { leaderboard: LeaderboardEntry[] };
        setLeaderboard(lbData.leaderboard ?? []);
      }
      if (chatRes.ok) {
        const chatData = (await chatRes.json()) as { messages: ChatMessage[] };
        setChatMessages(chatData.messages ?? []);
      }
      setLoadError(null);
    } catch {
      setLoadError(navigator.onLine ? 'Could not reach server. Retrying...' : 'Offline mode: showing cached scorecard.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshMyPredictions = useCallback(async () => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await fetch('/api/matches/demo/predictions', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { predictions: Prediction[] };
        setMyPredictions(data.predictions ?? []);
      }
    } catch {
      // ignore
    }
  }, [token]);

  useEffect(() => {
    void refreshMatchState();
  }, [refreshMatchState]);

  useEffect(() => {
    void refreshMyPredictions();
  }, [refreshMyPredictions]);

  // Online / Offline listeners
  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => {
      setIsOnline(false);
      setWsState('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // WebSocket connection with automatic reconnect & seq replay
  useEffect(() => {
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const since = lastSeqRef.current;
      const wsUrl = `${proto}//${window.location.host}/ws?matchId=demo${since > 0 ? `&since=${since}` : ''}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!unmounted) setWsState('live');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string);
          if (msg.type === 'ball') {
            const ball = msg as BallEvent;
            if (ball.seq > lastSeqRef.current) {
              lastSeqRef.current = ball.seq;
            }
            setBalls((prev) => {
              if (prev.some((b) => b.seq === ball.seq)) return prev;
              const next = [...prev, ball].sort((a, b) => a.seq - b.seq);
              return next.slice(-60);
            });
            if (ball.wicket && wicketAlertsRef.current && 'Notification' in window && Notification.permission === 'granted') {
              new Notification('WICKET on Krikbuzz Live!', {
                body: `${ball.batter} is OUT (${ball.wicketKind ?? 'out'}) — ${ball.bowler}`,
              });
            }
            void refreshMatchState();
            void refreshMyPredictions();
          } else if (msg.type === 'commentary') {
            setBalls((prev) =>
              prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b)),
            );
          } else if (msg.type === 'chat') {
            setChatMessages((prev) => {
              if (prev.some((m) => m.id === msg.message.id)) return prev;
              return [...prev, msg.message as ChatMessage].slice(-50);
            });
          } else if (msg.type === 'leaderboard') {
            setLeaderboard(msg.leaderboard as LeaderboardEntry[]);
            void refreshMyPredictions();
          } else if (msg.type === 'innings_summary') {
            setSummaries((prev) => {
              const filtered = prev.filter((s) => s.innings !== msg.innings);
              return [...filtered, { innings: msg.innings, highlights: msg.highlights }];
            });
          }
        } catch {
          // ignore
        }
      };

      ws.onclose = () => {
        if (unmounted) return;
        setWsState(navigator.onLine ? 'reconnecting' : 'offline');
        reconnectTimerRef.current = window.setTimeout(connect, 1500);
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      wsRef.current?.close();
    };
  }, [refreshMatchState, refreshMyPredictions]);

  const toggleWicketAlerts = async () => {
    if (!('Notification' in window)) return;
    if (wicketAlerts) {
      setWicketAlerts(false);
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === 'granted') setWicketAlerts(true);
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    const endpoint = authMode === 'login' ? '/api/auth/login' : '/api/auth/signup';
    const body =
      authMode === 'login'
        ? { email: authEmail, password: authPassword }
        : { email: authEmail, password: authPassword, name: authName };

    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error ?? 'Authentication failed');
        return;
      }
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem(STORAGE_TOKEN, data.token);
      localStorage.setItem(STORAGE_USER, JSON.stringify(data.user));
      setAuthOpen(false);
    } catch {
      setAuthError('Network error during authentication');
    }
  };

  const handleLogout = () => {
    setToken(null);
    setUser(null);
    localStorage.removeItem(STORAGE_TOKEN);
    localStorage.removeItem(STORAGE_USER);
  };

  const submitPrediction = async (bucket: '0-5' | '6-10' | '11+') => {
    if (!token) {
      setAuthOpen(true);
      return;
    }
    if (!scorecard?.nextPredictableOver) return;
    setPredMessage(null);
    const { innings, over } = scorecard.nextPredictableOver;
    try {
      const res = await fetch('/api/matches/demo/predictions', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ innings, over, bucket }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredMessage(data.error ?? 'Could not submit prediction');
        return;
      }
      setPredMessage(`Locked in "${bucket}" for Innings ${innings}, Over ${over}!`);
      void refreshMyPredictions();
    } catch {
      setPredMessage('Network error submitting prediction');
    }
  };

  const handleSendChat = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) {
      setAuthOpen(true);
      return;
    }
    if (!chatInput.trim()) return;
    setChatError(null);
    try {
      const res = await fetch('/api/matches/demo/chat', {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ text: chatInput }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.error ?? 'Message rejected');
        return;
      }
      setChatInput('');
    } catch {
      setChatError('Network error sending message');
    }
  };

  const askMatch = async (questionText: string) => {
    if (!questionText.trim()) return;
    setAskLoading(true);
    setAskAnswer(null);
    try {
      const res = await fetch('/api/matches/demo/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: questionText }),
      });
      const data = await res.json();
      setAskAnswer(data.answer ?? data.error ?? 'No answer available');
    } catch {
      setAskAnswer('Could not reach AI assistant while offline.');
    } finally {
      setAskLoading(false);
    }
  };

  const handleVoiceAsk = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
        onerror: () => void;
        onend: () => void;
        start: () => void;
      };
    };
    const Rec = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Rec) {
      setAskAnswer('Voice input is not supported in this browser.');
      return;
    }
    const rec = new Rec();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript ?? '';
      setAskInput(transcript);
      void askMatch(transcript);
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  };

  const triggerAdminSim = async (payload: Record<string, unknown>) => {
    if (!token) return;
    await fetch('/api/matches/demo/simulate', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(payload),
    });
  };

  const activeInn =
    scorecard?.innings.find((i) => i.innings === scorecard.currentInnings) ?? scorecard?.innings[0];
  const currentCycleBalls = balls.filter((b) => !scorecard || b.cycle === scorecard.currentCycle);
  const recentTen = currentCycleBalls.slice(-10);
  const nextOver = scorecard?.nextPredictableOver;
  const alreadyPredictedNext = Boolean(
    nextOver && myPredictions.some((p) => p.innings === nextOver.innings && p.over_num === nextOver.over),
  );

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-bar-row">
          <div className="brand">
            <span className="brand-dot" aria-hidden="true" />
            <span>Krikbuzz Live</span>
          </div>
          <div className="status-pills">
            <span
              className={`pill ${wsState === 'live' && isOnline ? 'live' : wsState === 'offline' || !isOnline ? 'danger' : 'warn'}`}
              aria-live="polite"
            >
              {!isOnline ? 'Offline (Cached)' : wsState === 'live' ? 'WS Live' : 'Reconnecting...'}
            </span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={toggleWicketAlerts}
              aria-pressed={wicketAlerts}
            >
              {wicketAlerts ? 'Wicket Alerts On' : 'Wicket Alerts'}
            </button>
            {user ? (
              <>
                <span className="pill">
                  {user.name} ({user.role})
                </span>
                <button type="button" className="btn btn-sm" onClick={handleLogout}>
                  Log out
                </button>
              </>
            ) : (
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setAuthOpen(true)}>
                Sign in
              </button>
            )}
          </div>
        </div>
      </header>

      <section className="scoreboard-card" aria-label="Live Scoreboard" aria-live="polite">
        {loading && !scorecard ? (
          <p className="info-text">Loading live match...</p>
        ) : scorecard && activeInn ? (
          <>
            <div className="score-main">
              <div>
                <div className="team-label">
                  {scorecard.title} • Innings {activeInn.innings}
                </div>
                <div className="score-big">
                  {activeInn.battingTeam} {activeInn.runs}/{activeInn.wickets}
                  <span className="score-overs">
                    ({activeInn.overs}/{scorecard.maxOvers} ov)
                  </span>
                </div>
              </div>
              <div className="score-meta">
                <span>
                  CRR <strong>{activeInn.runRate.toFixed(2)}</strong>
                </span>
                {scorecard.target !== null && (
                  <span>
                    Target <strong>{scorecard.target}</strong>
                  </span>
                )}
                <span>
                  Seq <strong>#{scorecard.lastSeq}</strong>
                </span>
              </div>
            </div>
            <div className="recent-balls" aria-label="Recent deliveries">
              {recentTen.length === 0 ? (
                <span className="info-text">Waiting for next delivery...</span>
              ) : (
                recentTen.map((b) => (
                  <span key={b.seq} className={ballChipClass(b)} title={b.commentary}>
                    {formatBallLabel(b)}
                  </span>
                ))
              )}
            </div>
          </>
        ) : (
          <p className="error-text">{loadError ?? 'Match unavailable'}</p>
        )}
      </section>

      {loadError && <div className="banner">{loadError}</div>}

      {summaries.length > 0 && (
        <section className="banner summary" aria-label="AI Innings Summary">
          <strong>AI Innings {summaries[summaries.length - 1].innings} Highlights:</strong>
          <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>
            {summaries[summaries.length - 1].highlights.map((h, i) => (
              <li key={i}>{h}</li>
            ))}
          </ul>
        </section>
      )}

      {user?.role === 'admin' && (
        <section className="banner admin" aria-label="Admin Simulator Controls">
          <strong>Admin Controls:</strong>
          <button type="button" className="btn btn-sm" onClick={() => triggerAdminSim({ action: 'step' })}>
            +1 Ball
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => triggerAdminSim({ ball: { runsBatter: 4 } })}
          >
            Force 4
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => triggerAdminSim({ ball: { runsBatter: 6 } })}
          >
            Force 6
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => triggerAdminSim({ ball: { wicket: true, wicketKind: 'bowled' } })}
          >
            Force Wicket
          </button>
        </section>
      )}

      <main className="main-content">
        {/* Left column on desktop: Feed & Scorecard */}
        <div className={activeTab === 'feed' ? '' : 'panel-hidden-mobile'}>
          <section className="card" aria-label="Ball-by-ball commentary">
            <h2 className="card-title">
              <span>Live Ball-by-Ball</span>
              <span className="info-text">{currentCycleBalls.length} balls</span>
            </h2>
            <div className="feed-list" aria-live="polite">
              {currentCycleBalls.length === 0 ? (
                <p className="info-text">No deliveries yet in this cycle.</p>
              ) : (
                [...currentCycleBalls].reverse().map((b) => (
                  <article key={b.seq} className="feed-item">
                    <span className={ballChipClass(b)}>{formatBallLabel(b)}</span>
                    <div>
                      <div className="feed-over">
                        Inn {b.innings} • Ov {b.over - 1}.{b.ballInOver} • #{b.seq}
                      </div>
                      <div className="feed-commentary">{b.commentary}</div>
                      <div className="feed-sub">
                        {b.batter} vs {b.bowler}
                      </div>
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>

          {activeInn && activeInn.batters.length > 0 && (
            <section className="card" style={{ marginTop: 14 }} aria-label="Batting and Bowling Scorecard">
              <h2 className="card-title">Scorecard — {activeInn.battingTeam}</h2>
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>Batter</th>
                    <th>R</th>
                    <th>B</th>
                    <th>4s</th>
                    <th>6s</th>
                  </tr>
                </thead>
                <tbody>
                  {activeInn.batters.map((bat) => (
                    <tr key={bat.name}>
                      <td>
                        {bat.name} {bat.out ? `(${bat.dismissal})` : '*'}
                      </td>
                      <td>
                        <strong>{bat.runs}</strong>
                      </td>
                      <td>{bat.balls}</td>
                      <td>{bat.fours}</td>
                      <td>{bat.sixes}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <table className="mini-table" style={{ marginTop: 12 }}>
                <thead>
                  <tr>
                    <th>Bowler</th>
                    <th>O</th>
                    <th>R</th>
                    <th>W</th>
                    <th>Econ</th>
                  </tr>
                </thead>
                <tbody>
                  {activeInn.bowlers.map((bowl) => (
                    <tr key={bowl.name}>
                      <td>{bowl.name}</td>
                      <td>{bowl.overs}</td>
                      <td>{bowl.runsConceded}</td>
                      <td>
                        <strong>{bowl.wickets}</strong>
                      </td>
                      <td>{bowl.economy.toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </div>

        {/* Right column on desktop: Predict, Chat, Ask */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className={`card ${activeTab === 'predict' ? '' : 'panel-hidden-mobile'}`} aria-label="Over Predictions and Leaderboard">
            <h2 className="card-title">
              <span>Predict Next Over</span>
              {nextOver && <span className="pill">Inn {nextOver.innings} • Over {nextOver.over}</span>}
            </h2>
            <p className="info-text" style={{ margin: '0 0 8px' }}>
              10 pts exact bucket, 3 pts adjacent bucket. Locks when over starts.
            </p>
            {nextOver ? (
              <div className="bucket-grid">
                {(['0-5', '6-10', '11+'] as const).map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    className="bucket-btn"
                    disabled={alreadyPredictedNext}
                    onClick={() => submitPrediction(bucket)}
                  >
                    {bucket} runs
                  </button>
                ))}
              </div>
            ) : (
              <p className="info-text">All overs in this innings have started.</p>
            )}
            {predMessage && <p className="info-text">{predMessage}</p>}
            {myPredictions.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <strong style={{ fontSize: '0.8rem' }}>Your Predictions:</strong>
                <div className="chip-row" style={{ marginTop: 6 }}>
                  {myPredictions.slice(0, 5).map((p) => (
                    <span key={p.id} className="pill">
                      Inn{p.innings} Ov{p.over_num}: {p.bucket}
                      {p.settled ? ` → ${p.points}pts` : ' (live)'}
                    </span>
                  ))}
                </div>
              </div>
            )}

            <h3 className="card-title" style={{ marginTop: 14 }}>
              Leaderboard
            </h3>
            {leaderboard.length === 0 ? (
              <p className="info-text">No predictions scored yet.</p>
            ) : (
              <table className="mini-table">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Fan</th>
                    <th>Pts</th>
                    <th>Exact</th>
                  </tr>
                </thead>
                <tbody>
                  {leaderboard.slice(0, 8).map((entry, idx) => (
                    <tr key={entry.userId}>
                      <td>{idx + 1}</td>
                      <td>{entry.name}</td>
                      <td>
                        <strong>{entry.points}</strong>
                      </td>
                      <td>{entry.exactHits}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className={`card ${activeTab === 'chat' ? '' : 'panel-hidden-mobile'}`} aria-label="Live Fan Chat">
            <h2 className="card-title">
              <span>Fan Chat</span>
              <span className="info-text">AI Moderated • 5/10s</span>
            </h2>
            <div className="chat-log" aria-live="polite">
              {chatMessages.length === 0 ? (
                <p className="info-text">Say hello to fellow fans!</p>
              ) : (
                chatMessages.map((m) => (
                  <div key={m.id} className="chat-msg">
                    <span className="chat-author">{m.user_name}:</span>
                    <span>{m.text}</span>
                  </div>
                ))
              )}
            </div>
            <form className="input-row" onSubmit={handleSendChat}>
              <input
                className="input"
                type="text"
                value={chatInput}
                onChange={(e) => setChatInput(e.target.value)}
                placeholder={user ? 'Cheer for your team...' : 'Sign in to chat...'}
                aria-label="Chat message"
              />
              <button type="submit" className="btn btn-primary">
                Send
              </button>
            </form>
            {chatError && (
              <p className="error-text" role="alert">
                {chatError}
              </p>
            )}
          </section>

          <section className={`card ${activeTab === 'ask' ? '' : 'panel-hidden-mobile'}`} aria-label="Ask the Match AI">
            <h2 className="card-title">
              <span>Ask the Match (Grounded AI)</span>
            </h2>
            <div className="chip-row">
              {['Who is the top scorer?', 'What is the current score?', 'Who has the most wickets?'].map((q) => (
                <button
                  key={q}
                  type="button"
                  className="chip-btn"
                  onClick={() => {
                    setAskInput(q);
                    void askMatch(q);
                  }}
                >
                  {q}
                </button>
              ))}
            </div>
            <form
              className="input-row"
              onSubmit={(e) => {
                e.preventDefault();
                void askMatch(askInput);
              }}
            >
              <input
                className="input"
                type="text"
                value={askInput}
                onChange={(e) => setAskInput(e.target.value)}
                placeholder="Ask about scores, batters, bowlers..."
                aria-label="Ask the match question"
              />
              <button
                type="button"
                className="btn"
                onClick={handleVoiceAsk}
                aria-label="Voice Ask the match"
                title="Voice Ask"
              >
                {listening ? 'Listening...' : 'Mic'}
              </button>
              <button type="submit" className="btn btn-primary" disabled={askLoading}>
                {askLoading ? '...' : 'Ask'}
              </button>
            </form>
            {askAnswer && (
              <div className="answer-box" aria-live="polite">
                {askAnswer}
              </div>
            )}
          </section>
        </div>
      </main>

      <nav className="mobile-tabs" role="tablist" aria-label="Match sections">
        {(
          [
            ['feed', 'Feed'],
            ['predict', 'Predict'],
            ['chat', 'Chat'],
            ['ask', 'Ask AI'],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            className="mobile-tab-btn"
            onClick={() => setActiveTab(id)}
          >
            {label}
          </button>
        ))}
      </nav>

      {authOpen && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Sign in or Sign up">
          <div className="modal-card">
            <div className="card-title">
              <span>{authMode === 'login' ? 'Sign In' : 'Create Fan Account'}</span>
              <button type="button" className="btn btn-sm" onClick={() => setAuthOpen(false)}>
                Close
              </button>
            </div>
            <div className="chip-row">
              <button
                type="button"
                className="chip-btn"
                onClick={() => {
                  setAuthMode('login');
                  setAuthEmail('fan@krikbuzz.live');
                  setAuthPassword('Fan@1234');
                }}
              >
                Demo Fan
              </button>
              <button
                type="button"
                className="chip-btn"
                onClick={() => {
                  setAuthMode('login');
                  setAuthEmail('admin@krikbuzz.live');
                  setAuthPassword('Admin@1234');
                }}
              >
                Demo Admin
              </button>
            </div>
            <form className="form-stack" onSubmit={handleAuthSubmit}>
              {authMode === 'signup' && (
                <input
                  className="input"
                  type="text"
                  placeholder="Your name"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  required
                />
              )}
              <input
                className="input"
                type="email"
                placeholder="Email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                required
              />
              <input
                className="input"
                type="password"
                placeholder="Password (min 6 chars)"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                required
              />
              {authError && (
                <p className="error-text" role="alert">
                  {authError}
                </p>
              )}
              <button type="submit" className="btn btn-primary">
                {authMode === 'login' ? 'Log In' : 'Sign Up'}
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setAuthMode((m) => (m === 'login' ? 'signup' : 'login'))}
              >
                {authMode === 'login' ? 'Need an account? Sign Up' : 'Already have an account? Log In'}
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
