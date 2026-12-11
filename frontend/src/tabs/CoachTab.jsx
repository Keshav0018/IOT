import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../components/Icon';
import { api } from '../lib/api';
import { ago, duration } from '../lib/format';
import { loadJSON, saveJSON } from '../lib/prefs';
import { postureOf, tierOf } from '../postures';

const RATING = {
  excellent: { label: 'Excellent', color: 'var(--good)' },
  good:      { label: 'Good',      color: 'var(--good)' },
  fair:      { label: 'Fair',      color: 'var(--warning)' },
  poor:      { label: 'Poor',      color: 'var(--critical)' },
};

const SUGGESTIONS = [
  'What should I fix first?',
  'Give me a 2-minute desk stretch routine',
  'Is my sitting time healthy?',
  'Why is leaning to one side bad?',
];

const ABSENT = new Set(['empty', 'no_contact', 'empty_seat']);

export default function CoachTab({ data, status, alerts, isMobile }) {
  const [view, setView] = useState('report');
  const ai = status?.ai;
  const [result, setResult] = useState(() => loadJSON('pg.lastAnalysis'));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const analyse = async () => {
    setBusy(true); setError(null);
    try {
      const r = await api('/api/ai/analyze', { method: 'POST' });
      setResult(r); saveJSON('pg.lastAnalysis', r);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tab-page coach-page">
      <div className="page-head">
        <div>
          <h2>AI Coach</h2>
          <p>Personal feedback on this session from Groq ({ai?.model ?? '…'}).</p>
        </div>
        <button className="btn primary" onClick={analyse} disabled={busy || !ai?.configured}>
          <Icon name={busy ? 'refresh' : 'spark'} size={16} className={busy ? 'spin' : ''} />
          {busy ? 'Analysing…' : result ? 'Analyse again' : 'Analyse my session'}
        </button>
      </div>

      {ai && !ai.configured && (
        <div className="notice">
          The AI coach needs a Groq key. Add <code>GROQ_API_KEY=…</code> to <code>backend/.env</code> and restart the backend.
        </div>
      )}
      {error && <div className="notice error-notice">{error}</div>}

      {isMobile ? (
        <>
          <div className="seg seg-full" role="tablist">
            {[['report', 'Report'], ['chat', 'Ask coach'], ['session', 'Session']].map(([k, label]) => (
              <button key={k} role="tab" aria-selected={view === k} className={view === k ? 'on' : ''} onClick={() => setView(k)}>{label}</button>
            ))}
          </div>
          {view === 'report' && <Analysis result={result} busy={busy} onRun={analyse} canRun={!!ai?.configured} />}
          {view === 'chat' && <Chat enabled={!!ai?.configured} />}
          {view === 'session' && <Snapshot data={data} alerts={alerts} />}
        </>
      ) : (
        <div className="coach-grid">
          <Snapshot data={data} alerts={alerts} />
          <Analysis result={result} busy={busy} onRun={analyse} canRun={!!ai?.configured} />
          <Chat enabled={!!ai?.configured} />
        </div>
      )}
    </div>
  );
}

/** Live numbers for the current session, computed locally. */
function Snapshot({ data, alerts }) {
  const s = data?.session;
  const rows = useMemo(() => {
    const by = s?.byPosture ?? {};
    const seated = Object.entries(by).filter(([k, v]) => !ABSENT.has(k) && v >= 1);
    const total = seated.reduce((a, [, v]) => a + v, 0) || 1;
    return seated.sort((a, b) => b[1] - a[1]).slice(0, 7)
      .map(([k, v]) => ({ key: k, name: postureOf(k).name, sec: v, pct: (100 * v) / total, color: tierOf(k).color }));
  }, [s]);
  const upright = s?.sitSeconds ? Math.round((100 * s.goodSeconds) / s.sitSeconds) : null;
  const since = s?.startedAt;
  const alertCount = since ? alerts.filter((a) => a.at >= since && a.kind !== 'test').length : alerts.length;

  return (
    <div className="card snapshot-card">
      <div className="card-title">This session</div>
      <div className="card-subtitle">What the coach will see: totals only, no raw sensor data</div>
      <div className="snap-stats">
        <div><span className="snap-v">{duration(s?.sitSeconds)}</span><span className="snap-l">seated</span></div>
        <div><span className="snap-v">{upright == null ? '—' : `${upright}%`}</span><span className="snap-l">upright</span></div>
        <div><span className="snap-v">{data?.score ?? '—'}</span><span className="snap-l">score now</span></div>
        <div><span className="snap-v">{alertCount}</span><span className="snap-l">alerts</span></div>
      </div>
      <div className="mini-title">Time in each posture</div>
      {rows.length === 0 ? <div className="muted small">Nothing recorded yet. Sit on the mat to start.</div> : (
        <ul className="breakdown">
          {rows.map((r) => (
            <li key={r.key}>
              <div className="bd-row"><span>{r.name}</span><span className="muted">{duration(r.sec)} · {Math.round(r.pct)}%</span></div>
              <div className="bd-bar"><span style={{ width: `${r.pct}%`, background: r.color }} /></div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Analysis({ result, busy, onRun, canRun }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(t); }, []);

  if (busy && !result) return <div className="card analysis-card"><Skeleton /></div>;
  if (!result) {
    return (
      <div className="card analysis-card">
        <div className="empty">
          <div className="empty-icon accent"><Icon name="spark" size={26} /></div>
          <div className="empty-title">Get your posture report</div>
          <div className="empty-text">
            The coach reads your session (time per posture, score trend, alerts) and gives you a verdict,
            the fixes that matter most, and stretches for what it saw.
          </div>
          <button className="btn primary" onClick={onRun} disabled={!canRun}><Icon name="spark" size={16} /> Analyse my session</button>
        </div>
      </div>
    );
  }

  const a = result.analysis ?? {};
  const rating = RATING[a.rating] ?? null;
  return (
    <div className={`card analysis-card ${busy ? 'is-busy' : ''}`}>
      <div className="analysis-head">
        {rating && <span className="rating-pill" style={{ '--sev': rating.color }}>{rating.label}</span>}
        <span className="muted small">Analysed {ago(result.at)} · {result.model}</span>
      </div>
      <h3 className="analysis-headline">{a.headline}</h3>
      {a.summary && <p className="analysis-summary">{a.summary}</p>}

      <div className="analysis-cols">
        {a.wins?.length > 0 && (
          <section>
            <div className="mini-title">What went well</div>
            <ul className="tick-list">
              {a.wins.map((w, i) => <li key={i}><Icon name="check" size={15} />{w}</li>)}
            </ul>
          </section>
        )}
        {a.improve?.length > 0 && (
          <section>
            <div className="mini-title">Fix next</div>
            <ol className="num-list">{a.improve.map((w, i) => <li key={i}>{w}</li>)}</ol>
          </section>
        )}
      </div>

      {a.exercises?.length > 0 && (
        <>
          <div className="mini-title">Stretches for you</div>
          <div className="exercise-grid">
            {a.exercises.map((x, i) => (
              <div key={i} className="exercise">
                <div className="exercise-head">
                  <Icon name="stretch" size={16} />
                  <strong>{x.name}</strong>
                  {x.duration && <span className="kind-chip">{x.duration}</span>}
                </div>
                <div className="exercise-how">{x.how}</div>
              </div>
            ))}
          </div>
        </>
      )}

      {a.goal && (
        <div className="goal">
          <Icon name="target" size={18} />
          <div><div className="mini-title">Next session goal</div>{a.goal}</div>
        </div>
      )}
    </div>
  );
}

function Skeleton() {
  return (
    <div className="skeleton">
      <span style={{ width: '30%' }} /><span style={{ width: '80%', height: 22 }} />
      <span /><span /><span style={{ width: '60%' }} />
      <div className="skeleton-cols"><span /><span /></div>
    </div>
  );
}

function Chat({ enabled }) {
  const [msgs, setMsgs] = useState(() => loadJSON('pg.chat', []));
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  useEffect(() => { saveJSON('pg.chat', msgs.slice(-20)); endRef.current?.scrollIntoView({ block: 'nearest' }); }, [msgs]);

  const ask = async (q) => {
    const question = (q ?? text).trim();
    if (!question || busy) return;
    setText('');
    const history = msgs.filter((m) => !m.error).map(({ role, content }) => ({ role, content }));
    setMsgs((m) => [...m, { role: 'user', content: question }]);
    setBusy(true);
    try {
      const r = await api('/api/ai/ask', { method: 'POST', body: { question, history } });
      setMsgs((m) => [...m, { role: 'assistant', content: r.answer }]);
    } catch (e) {
      setMsgs((m) => [...m, { role: 'assistant', content: e.message, error: true }]);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card chat-card">
      <div className="card-head">
        <div>
          <div className="card-title">Ask the coach</div>
          <div className="card-subtitle">Questions about your posture, using this session as context</div>
        </div>
        {msgs.length > 0 && <button className="icon-btn" onClick={() => setMsgs([])} title="Clear chat" aria-label="Clear chat"><Icon name="trash" size={16} /></button>}
      </div>

      <div className="chat-log">
        {msgs.length === 0 && (
          <div className="chip-row wrap">
            {SUGGESTIONS.map((s) => <button key={s} className="chip" disabled={!enabled} onClick={() => ask(s)}>{s}</button>)}
          </div>
        )}
        {msgs.map((m, i) => (
          <div key={i} className={`bubble ${m.role} ${m.error ? 'error' : ''}`}>{m.content}</div>
        ))}
        {busy && <div className="bubble assistant typing"><span /><span /><span /></div>}
        <div ref={endRef} />
      </div>

      <form className="chat-input" onSubmit={(e) => { e.preventDefault(); ask(); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} disabled={!enabled}
          placeholder={enabled ? 'Ask anything about your posture…' : 'Add a Groq key to chat'} maxLength={1000} />
        <button className="btn primary" disabled={!enabled || busy || !text.trim()} aria-label="Send"><Icon name="send" size={16} /></button>
      </form>
    </div>
  );
}
