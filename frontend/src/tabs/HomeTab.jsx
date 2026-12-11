import { useEffect, useMemo, useRef, useState } from 'react';
import Icon, { SEVERITY } from '../components/Icon';
import { ago, duration } from '../lib/format';
import { loadJSON } from '../lib/prefs';
import { tipFor } from '../lib/tips';
import { TIERS, postureOf, tierOf } from '../postures';

const ABSENT = new Set(['empty', 'no_contact', 'empty_seat']);
const QUALITY_ORDER = ['good', 'warning', 'serious', 'critical'];

const scoreColor = (s) =>
  s == null ? 'var(--text-light)' : s >= 75 ? 'var(--good)' : s >= 55 ? 'var(--warning)' : s >= 40 ? 'var(--serious)' : 'var(--critical)';

const greeting = () => {
  const h = new Date().getHours();
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
};

/** How long the current posture has been held, updated every second. */
function useHeldFor(posture) {
  const since = useRef({ key: posture, at: Date.now() });
  const [, tick] = useState(0);
  if (since.current.key !== posture) since.current = { key: posture, at: Date.now() };
  useEffect(() => { const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, []);
  return (Date.now() - since.current.at) / 1000;
}

export default function HomeTab({ data, status, history, alerts, connected, onTab, onSnooze, onTare }) {
  const posture = data?.posture ?? null;
  const p = postureOf(posture);
  const tier = tierOf(posture);
  const present = posture && !ABSENT.has(posture);
  const held = useHeldFor(posture);
  const score = present ? data?.score : null;
  const mode = data?.mode ?? status?.mode ?? 'dual';
  const desc = p[mode] || p.dual || p.seat || '';

  const s = data?.session;
  const uprightPct = s?.sitSeconds ? Math.round((100 * s.goodSeconds) / s.sitSeconds) : null;

  const todayAlerts = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    return alerts.filter((a) => a.at >= start.getTime() && a.kind !== 'test');
  }, [alerts]);
  const latest = alerts.find((a) => a.kind !== 'test');

  const mix = useMemo(() => {
    const by = s?.byPosture ?? {};
    const t = Object.fromEntries(QUALITY_ORDER.map((q) => [q, 0]));
    for (const [k, v] of Object.entries(by)) {
      if (ABSENT.has(k)) continue;
      const q = postureOf(k).tier;
      if (q in t) t[q] += v;
    }
    const total = Object.values(t).reduce((a, b) => a + b, 0);
    return { total, parts: QUALITY_ORDER.map((q) => ({ q, sec: t[q], pct: total ? (100 * t[q]) / total : 0 })) };
  }, [s]);

  const avgScore = useMemo(() => {
    const v = history.filter((h) => h.sitting && h.score != null).map((h) => h.score);
    return v.length ? Math.round(v.reduce((a, b) => a + b, 0) / v.length) : null;
  }, [history]);

  const analysis = loadJSON('pg.lastAnalysis');
  const snoozedUntil = status?.alerts?.snoozedUntil;

  return (
    <div className="tab-page home">
      <div className="home-greet">
        <div>
          <div className="home-hello">{greeting()}</div>
          <div className="home-sub">
            {connected ? (present ? 'Tracking your posture live' : 'Waiting for you to sit down') : 'Connecting to the backend…'}
          </div>
        </div>
        <span className={`live-dot ${connected && data ? 'on' : ''}`}>{connected && data ? 'Live' : 'Offline'}</span>
      </div>

      {/* Hero: score ring + posture */}
      <div className="card hero" style={{ '--tier': tier.color }}>
        <ScoreRing score={score} />
        <div className="hero-main">
          <div className="hero-kicker">
            <span className="tier-chip" style={{ '--sev': tier.color }}>{TIERS[p.tier]?.label ?? 'Away'}</span>
            {present && <span className="muted small"><Icon name="clock" size={13} /> {duration(held)}</span>}
          </div>
          <div className="hero-posture"><span className="hero-icon">{p.icon}</span>{posture ? p.name : 'Waiting…'}</div>
          {desc && <p className="hero-desc">{desc}</p>}
          <div className="hero-tip"><Icon name="spark" size={15} /><span>{tipFor(posture)}</span></div>
        </div>
      </div>

      <div className="quick-stats">
        <Stat icon="clock" label="Seated" value={duration(s?.sitSeconds)} />
        <Stat icon="check" label="Upright" value={uprightPct == null ? '—' : `${uprightPct}%`} color={scoreColor(uprightPct)} />
        <Stat icon="stats" label="Avg score · 30 s" value={avgScore ?? '—'} color={scoreColor(avgScore)} />
        <Stat icon="bell" label="Alerts today" value={todayAlerts.length} onClick={() => onTab('alerts')} />
      </div>

      <div className="home-grid">
        <div className="card">
          <div className="card-head">
            <div>
              <div className="card-title">Score trend</div>
              <div className="card-subtitle">Last 30 seconds</div>
            </div>
            <button className="link-btn" onClick={() => onTab('live')}>Live view <Icon name="chevron" size={14} /></button>
          </div>
          <Sparkline points={history} />
        </div>

        <div className="card">
          <div className="card-title">Posture mix</div>
          <div className="card-subtitle">This session, by quality</div>
          {mix.total < 1 ? <div className="muted small">Nothing recorded yet.</div> : (
            <>
              <div className="mix-bar">
                {mix.parts.filter((x) => x.pct > 0).map((x) => (
                  <span key={x.q} style={{ width: `${x.pct}%`, background: TIERS[x.q].color }} title={`${TIERS[x.q].label} ${Math.round(x.pct)}%`} />
                ))}
              </div>
              <div className="mix-legend">
                {mix.parts.map((x) => (
                  <div key={x.q}>
                    <span className="sev-dot" style={{ '--sev': TIERS[x.q].color }} />
                    <span>{TIERS[x.q].label}</span>
                    <strong>{Math.round(x.pct)}%</strong>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

        <button className="card card-link" onClick={() => onTab('alerts')}>
          <div className="card-head">
            <div className="card-title">Latest alert</div>
            <Icon name="chevron" size={16} className="muted" />
          </div>
          {latest ? (
            <div className="latest-alert" style={{ '--sev': (SEVERITY[latest.severity] ?? SEVERITY.info).color }}>
              <span className="alert-icon"><Icon name={(SEVERITY[latest.severity] ?? SEVERITY.info).icon} size={16} /></span>
              <div>
                <div className="alert-title">{latest.title}</div>
                <div className="alert-text">{ago(latest.at)}</div>
              </div>
            </div>
          ) : <div className="muted small">No alerts yet. Nice!</div>}
        </button>

        <button className="card card-link coach-teaser" onClick={() => onTab('coach')}>
          <div className="card-head">
            <div className="card-title"><Icon name="spark" size={16} /> AI coach</div>
            <Icon name="chevron" size={16} className="muted" />
          </div>
          {analysis?.analysis ? (
            <>
              <div className="teaser-headline">{analysis.analysis.headline}</div>
              {analysis.analysis.goal && <div className="muted small">Goal: {analysis.analysis.goal}</div>}
            </>
          ) : (
            <div className="muted small">Get a personal report on this session, with fixes and stretches.</div>
          )}
        </button>
      </div>

      <div className="card">
        <div className="card-title">Quick actions</div>
        <div className="actions-grid">
          <Action icon="moon" label={snoozedUntil ? 'Resume alerts' : 'Snooze 30 min'} onClick={() => onSnooze(snoozedUntil ? 0 : 30)} />
          <Action icon="spark" label="AI report" onClick={() => onTab('coach')} />
          <Action icon="zero" label="Zero mat" onClick={onTare} />
          <Action icon="sliders" label="Configure" onClick={() => onTab('settings')} />
        </div>
      </div>
    </div>
  );
}

function ScoreRing({ score }) {
  const r = 46, c = 2 * Math.PI * r;
  const v = score == null ? 0 : Math.max(0, Math.min(100, score));
  return (
    <div className="ring" style={{ '--ring': scoreColor(score) }}>
      <svg viewBox="0 0 110 110" aria-hidden="true">
        <circle cx="55" cy="55" r={r} className="ring-track" />
        <circle cx="55" cy="55" r={r} className="ring-value" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} />
      </svg>
      <div className="ring-label">
        <span className="ring-num">{score ?? '—'}</span>
        <span className="ring-unit">score</span>
      </div>
    </div>
  );
}

function Stat({ icon, label, value, color, onClick }) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag className={`card qstat ${onClick ? 'card-link' : ''}`} onClick={onClick}>
      <span className="qstat-icon"><Icon name={icon} size={16} /></span>
      <span className="qstat-value" style={color ? { color } : undefined}>{value}</span>
      <span className="qstat-label">{label}</span>
    </Tag>
  );
}

function Action({ icon, label, onClick }) {
  return (
    <button className="action" onClick={onClick}>
      <span className="action-icon"><Icon name={icon} size={20} /></span>
      <span>{label}</span>
    </button>
  );
}

function Sparkline({ points }) {
  const W = 300, H = 90;
  const pts = points.filter((p) => p.score != null);
  if (pts.length < 2) return <div className="spark-empty muted small">Collecting data…</div>;
  const x = (i) => (i / (pts.length - 1)) * W;
  const y = (v) => H - 6 - (v / 100) * (H - 12);
  const line = pts.map((p, i) => `${x(i).toFixed(1)},${y(p.score).toFixed(1)}`).join(' ');
  const last = pts.at(-1).score;
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ '--c': scoreColor(last) }}>
      <defs>
        <linearGradient id="spark-fill" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="currentColor" stopOpacity="0.22" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      {[25, 50, 75].map((g) => <line key={g} x1="0" x2={W} y1={y(g)} y2={y(g)} className="spark-grid" />)}
      <polygon points={`0,${H} ${line} ${W},${H}`} fill="url(#spark-fill)" />
      <polyline points={line} className="spark-line" />
      <circle cx={x(pts.length - 1)} cy={y(last)} r="3.5" className="spark-dot" />
    </svg>
  );
}
