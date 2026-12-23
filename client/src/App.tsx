import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ballChipClass, ballLabel, MatchBoard } from './MatchBoard';
import { apiUrl, webSocketUrl } from './api';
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

export default function App() {
  const [activeTab, setActiveTab] = useState<TabId>('feed');
  const [scoreView, setScoreView] = useState(false);
  const [feedFilter, setFeedFilter] = useState('All balls');
  const [user, setUser] = useState<User | null>(() => {
    try {
      const raw = localStorage.getItem(STORAGE_USER);
      return raw ? (JSON.parse(raw) as User) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState<string | null>(() => {
    try { return localStorage.getItem(STORAGE_TOKEN); } catch { return null; }
  });

  const [scorecard, setScorecard] = useState<MatchScorecard | null>(() => {
    try {
      const cached = localStorage.getItem(STORAGE_SCORECARD);
      const saved = cached ? JSON.parse(cached) as MatchScorecard : null;
      return saved?.matchId === 'demo' && Array.isArray(saved.innings) && saved.innings.every(
        inn => inn && typeof inn.runRate === 'number' && Array.isArray(inn.batters) && Array.isArray(inn.bowlers),
      ) ? saved : null;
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
  const [alertMessage, setAlertMessage] = useState('');

  // Auth modal
  const [authOpen, setAuthOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [authMode, setAuthMode] = useState<'login' | 'signup'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authName, setAuthName] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [simError, setSimError] = useState<string | null>(null);

  // Predictions
  const [predMessage, setPredMessage] = useState<string | null>(null);
  const [pendingPick, setPendingPick] = useState(false);

  // Chat
  const [chatInput, setChatInput] = useState('');
  const [chatError, setChatError] = useState<string | null>(null);

  // Ask
  const [askInput, setAskInput] = useState('');
  const [askAnswer, setAskAnswer] = useState<string | null>(null);
  const [askLoading, setAskLoading] = useState(false);
  const [listening, setListening] = useState(false);

  const lastSeqRef = useRef<number>(0);
  const refreshId = useRef(0);
  const appliedRefresh = useRef(0);
  const leaderboardRevision = useRef(0);
  const chatRevision = useRef(0);
  const predictionRequest = useRef(0);
  useEffect(() => {
    if (!authOpen) return;
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, [authOpen]);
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
    const id = ++refreshId.current;
    try {
      const matchRes = await fetch(apiUrl('/api/matches/demo'));
      if (!matchRes.ok) throw new Error('Failed to load match');
      const matchData = (await matchRes.json()) as {
        scorecard: MatchScorecard;
        summaries: InningsSummary[];
      };
      if (id < appliedRefresh.current) return;
      appliedRefresh.current = id;
      setScorecard(matchData.scorecard);
      setSummaries(matchData.summaries ?? []);
      try { localStorage.setItem(STORAGE_SCORECARD, JSON.stringify(matchData.scorecard)); } catch { /* Storage is optional. */ }
      setLoadError(null);
    } catch {
      if (id === refreshId.current) setLoadError(navigator.onLine ? 'Score update unavailable.' : 'You are offline. Live updates are paused.');
    } finally {
      setLoading(false);
    }
  }, []);

  const refreshSocial = useCallback(() => {
    const leaderboardId = ++leaderboardRevision.current;
    const chatId = ++chatRevision.current;
    void fetch(apiUrl('/api/matches/demo/leaderboard')).then(async res => {
      if (!res.ok) return;
      const { leaderboard } = await res.json();
      if (leaderboardId === leaderboardRevision.current) setLeaderboard(leaderboard);
    }).catch(() => undefined);
    void fetch(apiUrl('/api/matches/demo/chat')).then(async res => {
      if (!res.ok) return;
      const { messages } = await res.json() as { messages: ChatMessage[] };
      if (chatId !== chatRevision.current) return;
      setChatMessages(prev => {
        const merged = new Map([...messages, ...prev].map(message => [message.id, message]));
        return [...merged.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)).slice(-50);
      });
    }).catch(() => undefined);
  }, []);

  const refreshMyPredictions = useCallback(async () => {
    const request = ++predictionRequest.current;
    if (!token) {
      setMyPredictions([]);
      return;
    }
    try {
      const res = await fetch(apiUrl('/api/matches/demo/predictions'), {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = (await res.json()) as { predictions: Prediction[] };
        if (request === predictionRequest.current) setMyPredictions(data.predictions ?? []);
      }
    } catch {
      // ignore
    }
  }, [token]);

  useEffect(() => {
    void refreshMatchState();
    refreshSocial();
  }, [refreshMatchState, refreshSocial]);

  useEffect(() => {
    setMyPredictions([]);
    setPredMessage(null);
    void refreshMyPredictions();
    return () => { predictionRequest.current++; };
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
    if (!isOnline) return;
    setWsState('connecting');
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const since = lastSeqRef.current;
      const wsUrl = webSocketUrl('/ws', {
        matchId: 'demo',
        ...(since > 0 ? { since: String(since) } : {}),
      });
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;
      let synced = false;

      ws.onmessage = (event) => {
        if (unmounted) return;
        try {
          const msg = JSON.parse(event.data as string);
          if (msg.type === 'replay_reset') {
            lastSeqRef.current = 0;
            setBalls([]);
          } else if (msg.type === 'ball') {
            const ball = msg as BallEvent;
            if (ball.seq <= lastSeqRef.current) return;
            lastSeqRef.current = ball.seq;
            setBalls((prev) => {
              return prev.length && prev[prev.length - 1].cycle === ball.cycle ? [...prev, ball] : [ball];
            });
            if (synced && ball.wicket && wicketAlertsRef.current && 'Notification' in window && Notification.permission === 'granted') {
              try {
                new Notification('WICKET on Krikbuzz Live!', { body: `${ball.batter} is out (${ball.wicketKind ?? 'out'}).` });
              } catch { setAlertMessage('Wicket notifications are unavailable in this browser.'); }
            }
            if (synced) {
              void refreshMatchState();
              void refreshMyPredictions();
            }
          } else if (msg.type === 'synced' || msg.type === 'innings_changed') {
            if (msg.type === 'synced') refreshSocial();
            synced = true;
            setWsState('live');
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
            leaderboardRevision.current++;
            setLeaderboard(msg.leaderboard as LeaderboardEntry[]);
            void refreshMyPredictions();
          } else if (msg.type === 'innings_summary') {
            void refreshMatchState();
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
  }, [isOnline, refreshMatchState, refreshMyPredictions, refreshSocial]);

  const toggleWicketAlerts = async () => {
    setAlertMessage('');
    if (!('Notification' in window)) {
      setAlertMessage('Wicket notifications are unavailable in this browser.');
      return;
    }
    if (wicketAlerts) {
      setWicketAlerts(false);
      return;
    }
    try {
      const perm = await Notification.requestPermission();
      if (perm === 'granted') setWicketAlerts(true);
      else setAlertMessage('Allow notifications in your browser settings to receive wicket alerts.');
    } catch {
      setAlertMessage('Your browser could not enable wicket notifications.');
    }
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
      const res = await fetch(apiUrl(endpoint), {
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
    if (!scorecard?.nextPredictableOver || pendingPick) return;
    setPendingPick(true);
    setPredMessage(null);
    const { innings, over } = scorecard.nextPredictableOver;
    try {
      const res = await fetch(apiUrl('/api/matches/demo/predictions'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ cycle: scorecard.currentCycle, innings, over, bucket }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredMessage(data.error ?? 'Could not submit prediction');
        return;
      }
      setPredMessage(`Locked in "${bucket}" for Innings ${innings}, Over ${over}!`);
      await refreshMyPredictions();
    } catch {
      setPredMessage('Network error submitting prediction');
    } finally {
      setPendingPick(false);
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
      const res = await fetch(apiUrl('/api/matches/demo/chat'), {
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
      const res = await fetch(apiUrl('/api/matches/demo/ask'), {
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
    rec.onerror = () => {
      setListening(false);
      setAskAnswer('Voice input failed. You can type your question instead.');
    };
    rec.onend = () => setListening(false);
    try { rec.start(); } catch {
      setListening(false);
      setAskAnswer('Voice input could not start. You can type your question instead.');
    }
  };

  const triggerAdminSim = async (payload: Record<string, unknown>) => {
    if (!token) return;
    setSimError(null);
    try {
      const response = await fetch(apiUrl('/api/matches/demo/simulate'), {
        method: 'POST', headers: authHeaders, body: JSON.stringify(payload),
      });
      if (!response.ok) setSimError((await response.json()).error ?? 'The simulator rejected this delivery.');
    } catch {
      setSimError('Could not confirm the delivery. Check the scoreboard before trying again.');
    }
  };

  const activeInn =
    scorecard?.innings.find((i) => i.innings === scorecard.currentInnings) ?? scorecard?.innings[0];
  const currentCycleBalls = balls.filter((b) => !scorecard || b.cycle === scorecard.currentCycle);
  const visibleBalls = currentCycleBalls.filter(b =>
    feedFilter === 'All balls' || (feedFilter === 'Wickets' ? b.wicket : b.runsBatter === 4 || b.runsBatter === 6)
  ).reverse();
  const nextOver = scorecard?.nextPredictableOver;
  const currentPicks = myPredictions.filter(p => p.cycle === scorecard?.currentCycle);
  const alreadyPredictedNext = Boolean(
    nextOver && currentPicks.some(p => p.innings === nextOver.innings && p.over_num === nextOver.over),
  );

  return (
    <div className="app-shell">
      <header className="top-bar">
        <div className="top-bar-row">
          <div className="brand">
            <span className="brand-dot" aria-hidden="true" />
            <span>Krikbuzz<span className="brand-live">Live</span></span>
          </div>
          <div className="status-pills">
            <span
              className={`pill ${wsState === 'live' && isOnline ? 'live' : wsState === 'offline' || !isOnline ? 'danger' : 'warn'}`}
              aria-live="polite"
            >
              {!isOnline ? 'Offline' : wsState === 'live' ? 'Connected' : wsState === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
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
      {alertMessage && <div className="banner" role="status">{alertMessage}</div>}

      <div className="match-heading">
        <div><div className="eyebrow"><i aria-hidden="true" /> Match centre</div>
          <h1>{scorecard ? <>{scorecard.teamA} <em>vs</em> {scorecard.teamB}</> : 'Match centre'}</h1>
        </div>
        <span className="match-format">Simulated match{scorecard && ` · ${scorecard.maxOvers} ${scorecard.maxOvers === 1 ? 'over' : 'overs'} per side`}</span>
      </div>
      {scorecard && activeInn ? (
        <MatchBoard score={scorecard} innings={activeInn}
          deliveries={scorecard.recentDeliveries ?? currentCycleBalls.filter(ball => ball.seq <= scorecard.lastSeq)} />
      ) : <div className="banner">{loading ? 'Loading the scoreboard…' : 'No scorecard available yet.'}</div>}

      {loadError && <div className="banner" role="status">{loadError} <button className="chip-btn" onClick={() => void refreshMatchState()}>Retry</button></div>}

      {summaries.length > 0 && (
        <details className="banner summary">
          <summary>Innings {summaries[summaries.length - 1].innings} highlights</summary>
          <ul>{summaries[summaries.length - 1].highlights.map((h, i) => <li key={i}>{h}</li>)}</ul>
        </details>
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
          {simError && <span role="alert">{simError}</span>}
        </section>
      )}

      <main className="main-content">
        {/* Left column on desktop: Feed & Scorecard */}
        <div className={activeTab === 'feed' ? '' : 'panel-hidden-mobile'}>
          <div className="view-switch" role="group" aria-label="Match view">
            <button aria-pressed={!scoreView} onClick={() => setScoreView(false)}>Commentary</button>
            <button aria-pressed={scoreView} onClick={() => setScoreView(true)}>Scorecard</button>
          </div>
          {!scoreView && (
          <section className="card" aria-label="Ball-by-ball commentary">
            <h2 className="card-title">
              <span>Ball by ball</span>
              <span className="info-text">Newest first</span>
            </h2>
            <div className="chip-row filter-row" role="group" aria-label="Filter commentary">
              {['All balls', 'Boundaries', 'Wickets'].map(label => (
                <button key={label} className="chip-btn" aria-pressed={feedFilter === label} onClick={() => setFeedFilter(label)}>{label}</button>
              ))}
            </div>
            <div className="feed-list">
              {visibleBalls.length === 0 ? (
                <p className="info-text">{feedFilter === 'All balls' ? 'Waiting for deliveries.' : `No ${feedFilter.toLowerCase()} in the feed yet.`}</p>
              ) : (
                visibleBalls.map((b) => (
                  <article key={b.seq} className="feed-item">
                    <span className={ballChipClass(b)}>{ballLabel(b)}</span>
                    <div>
                      <div className="feed-over">
                        Inn {b.innings} · Over {b.over - 1}.{b.ballInOver}
                      </div>
                      <div className="feed-commentary">{b.commentary}</div>
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>)}

          {scoreView && !scorecard && <p className="card">Waiting for the scorecard.</p>}
          {scoreView && scorecard?.innings.map(inn => (
            <section key={inn.innings} className="card full-score" aria-label={`${inn.battingTeam} batting and bowling figures`}>
              <h2 className="card-title">{inn.battingTeam} <span>{inn.runs}/{inn.wickets} <small>({inn.overs} ov)</small></span></h2>
              {inn.batters.length === 0 && <p className="info-text">Awaiting the first delivery.</p>}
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
                  {inn.batters.map((bat) => (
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
                  {inn.bowlers.map((bowl) => (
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
          ))}
        </div>

        {/* Right column on desktop: Predict, Chat, Ask */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className={`card ${activeTab === 'predict' ? '' : 'panel-hidden-mobile'}`} aria-label="Over Predictions and Leaderboard">
            <h2 className="card-title">
              <span>Predict the over</span>
              {nextOver && <span className="pill">Inn {nextOver.innings} • Over {nextOver.over}</span>}
            </h2>
            <p className="info-text" style={{ margin: '0 0 8px' }}>
              Pick a run range before the over starts. Earn 10 points for an exact pick or 3 for an adjacent range.
            </p>
            {nextOver ? (
              <div className="bucket-grid">
                {(['0-5', '6-10', '11+'] as const).map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    className="bucket-btn"
                    disabled={alreadyPredictedNext || pendingPick}
                    onClick={() => submitPrediction(bucket)}
                  >
                    {bucket} runs
                  </button>
                ))}
              </div>
            ) : (
              <p className="info-text">All overs in this innings have started.</p>
            )}
            {predMessage && <p className="info-text" role="status">{predMessage}</p>}
            {currentPicks.length > 0 && (
              <div style={{ marginTop: 8 }}>
                <strong style={{ fontSize: '0.8rem' }}>Your Predictions:</strong>
                <div className="chip-row" style={{ marginTop: 6 }}>
                  {currentPicks.slice(0, 5).map((p) => (
                    <span key={p.id} className="pill">
                      Inn{p.innings} Ov{p.over_num}: {p.bucket}
                      {p.settled ? (p.points === null ? ' (over not played)' : ` → ${p.points}pts`) : ' (pending)'}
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
              <span>Ask the match</span>
            </h2>
            <div className="chip-row">
              {['Who is the top scorer?', 'What is the current score?', 'Who has the most wickets?'].map((q) => (
                <button
                  key={q}
                  type="button"
                  className="chip-btn"
                  disabled={askLoading}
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
                disabled={listening || askLoading}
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
        <dialog ref={dialogRef} className="modal-card" aria-label="Sign in or Sign up" onCancel={() => setAuthOpen(false)}>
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
                  aria-label="Your name"
                  autoComplete="name"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  required
                />
              )}
              <input
                className="input"
                type="email"
                placeholder="Email"
                aria-label="Email address"
                autoComplete="email"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                required
              />
              <input
                className="input"
                type="password"
                placeholder="Password (min 6 chars)"
                aria-label="Password"
                autoComplete={authMode === 'login' ? 'current-password' : 'new-password'}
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
        </dialog>
      )}
    </div>
  );
}
