import { useEffect, useMemo, useRef, useState } from 'react';
import Icon, { SEVERITY } from './Icon';
import { postureOf, TIERS } from '../postures';
import { api } from '../lib/api';
import { duration } from '../lib/format';

const RANGES = [
  { id: 'all', label: 'Session', ms: Infinity },
  { id: '60', label: '1 h', ms: 60 * 60_000 },
  { id: '30', label: '30 min', ms: 30 * 60_000 },
  { id: '10', label: '10 min', ms: 10 * 60_000 },
];
const GAP_MS = 5000;          // no rows for longer than this = no data
const TIER_ORDER = ['good', 'warning', 'serious', 'critical', 'idle'];

const hms = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const hm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Cuts the 1 Hz log into runs of one posture (or away / no data). */
function segmentsOf(rows) {
  const out = [];
  let cur = null;
  for (const r of rows) {
    const key = r.sitting && r.posture ? r.posture : 'away';
    if (cur && r.t - cur.last > GAP_MS) {
      out.push(cur);
      out.push({ key: 'nodata', start: cur.end, end: r.t, last: r.t, n: 0 });
      cur = null;
    }
    if (!cur || cur.key !== key) {
      if (cur) { cur.end = r.t; out.push(cur); }
      cur = { key, start: r.t, end: r.t + 1000, last: r.t, n: 0, score: 0, scoreN: 0, conf: 0, confN: 0 };
    }
    cur.n += 1;
    cur.last = r.t;
    cur.end = r.t + 1000;
    if (r.score != null) { cur.score += r.score; cur.scoreN += 1; }
    if (r.confidence != null) { cur.conf += r.confidence; cur.confN += 1; }
  }
  if (cur) out.push(cur);
  return out;
}

const tierKey = (seg) => (seg.key === 'away' || seg.key === 'nodata' ? 'idle' : postureOf(seg.key).tier);

/* How you've sat: one coloured bar per posture run, alerts pinned above it.
   Hover (or touch) a stretch for what it was, when and for how long. */
export default function PostureTimeline({ rows, alerts, mode }) {
  const [older, setOlder] = useState([]);
  const [range, setRange] = useState('all');
  const [hover, setHover] = useState(null);       // { x, seg, t }
  const [, setTick] = useState(0);
  const trackRef = useRef(null);

  // The socket only replays the last few minutes; fetch the rest of the session once.
  const firstLive = rows[0]?.t;
  useEffect(() => {
    let off = false;
    api('/api/log?minutes=120').then((d) => { if (!off) setOlder(d.rows ?? []); }).catch(() => {});
    return () => { off = true; };
  }, [rows.length === 0]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 5000); return () => clearInterval(t); }, []);

  const all = useMemo(() => {
    const before = firstLive == null ? older : older.filter((r) => r.t < firstLive);
    return [...before, ...rows].filter((r) => !mode || !r.mode || r.mode === mode);
  }, [older, rows, firstLive, mode]);

  const now = all.length ? all[all.length - 1].t + 1000 : Date.now();
  const span = RANGES.find((r) => r.id === range)?.ms ?? Infinity;
  const from = all.length ? Math.max(all[0].t, now - span) : now;
  const total = Math.max(now - from, 1000);

  const segs = useMemo(() => segmentsOf(all.filter((r) => r.t >= from - 1000))
    .map((s) => ({ ...s, start: Math.max(s.start, from), end: Math.min(s.end, now) }))
    .filter((s) => s.end > s.start), [all, from, now]);

  const pins = (alerts ?? []).filter((a) => a.at >= from && a.at <= now && a.kind !== 'test');

  // Time per quality tier, of the time someone was on the mat.
  const mix = useMemo(() => {
    const acc = Object.fromEntries(TIER_ORDER.map((k) => [k, 0]));
    let seated = 0, best = 0, changes = 0, prev = null;
    for (const s of segs) {
      if (s.key === 'nodata') continue;
      const d = s.end - s.start, tier = tierKey(s);
      acc[tier] += d;
      if (s.key !== 'away') seated += d;
      if (tier === 'good') best = Math.max(best, d);
      if (s.key !== 'away' && prev && prev !== s.key) changes += 1;
      if (s.key !== 'away') prev = s.key;
    }
    return { acc, seated, best, changes };
  }, [segs]);

  const onMove = (e) => {
    const el = trackRef.current;
    if (!el || !segs.length) return;
    const box = el.getBoundingClientRect();
    const x = Math.min(Math.max(e.clientX - box.left, 0), box.width);
    const t = from + (x / box.width) * total;
    const seg = segs.find((s) => t >= s.start && t < s.end) ?? segs[segs.length - 1];
    const near = pins.filter((a) => a.at >= seg.start - 1000 && a.at <= seg.end + 1000);
    setHover({ x, w: box.width, seg, t, near });
  };

  const tickCount = 4;
  const ticks = Array.from({ length: tickCount + 1 }, (_, i) => from + (total * i) / tickCount);

  return (
    <div className="card timeline-card">
      <div className="card-head timeline-head">
        <div>
          <div className="card-title"><Icon name="clock" size={16} /> Posture timeline</div>
          <div className="card-subtitle">
            How you’ve sat {range === 'all' ? 'this session' : `in the last ${RANGES.find((r) => r.id === range).label}`}.
            Hover or tap a stretch for details.
          </div>
        </div>
        <div className="seg sm" role="group" aria-label="Time range">
          {RANGES.map((r) => (
            <button key={r.id} className={range === r.id ? 'on' : ''} onClick={() => { setRange(r.id); setHover(null); }}>{r.label}</button>
          ))}
        </div>
      </div>

      {!segs.length ? (
        <div className="timeline-empty">Nothing recorded yet. The timeline fills in as you sit.</div>
      ) : (
        <>
          <div className="timeline-wrap">
            <div className="timeline-pins">
              {pins.map((a) => (
                <span key={a.id} className="timeline-pin" title={a.title}
                  style={{ left: `${((a.at - from) / total) * 100}%`, '--sev': SEVERITY[a.severity]?.color ?? 'var(--accent-2)' }}>
                  <Icon name="bell" size={10} />
                </span>
              ))}
            </div>
            <div className="timeline-track" ref={trackRef} role="img"
              aria-label={`Posture timeline, ${duration(total / 1000)}`}
              onPointerMove={onMove} onPointerDown={onMove} onPointerLeave={(e) => e.pointerType === 'mouse' && setHover(null)}>
              {segs.map((s, i) => {
                const tier = tierKey(s);
                return (
                  <span key={i}
                    className={`timeline-seg ${s.key === 'nodata' ? 'nodata' : ''} ${s.key === 'away' ? 'away' : ''} ${hover && hover.seg.start === s.start ? 'on' : ''}`}
                    style={{ left: `${((s.start - from) / total) * 100}%`, width: `${((s.end - s.start) / total) * 100}%`,
                      background: s.key === 'nodata' ? undefined : TIERS[tier].color }} />
                );
              })}
              {hover && <span className="timeline-cursor" style={{ left: hover.x }} />}
            </div>
            {hover && <Tip hover={hover} />}
            <div className="timeline-axis">
              {ticks.map((t, i) => <span key={i}>{i === tickCount ? 'now' : hm(t)}</span>)}
            </div>
          </div>

          <div className="timeline-summary">
            <div className="timeline-mix">
              {TIER_ORDER.filter((k) => mix.acc[k] > 0).map((k) => {
                const base = k === 'idle' ? total : mix.seated || 1;
                return (
                  <span key={k} className="timeline-chip">
                    <span className="tier-dot" style={{ background: TIERS[k].color }} />
                    {TIERS[k].label} <strong>{k === 'idle' ? duration(mix.acc[k] / 1000) : `${Math.round((mix.acc[k] / base) * 100)}%`}</strong>
                  </span>
                );
              })}
            </div>
            <div className="timeline-facts">
              <span>Seated <strong>{duration(mix.seated / 1000)}</strong></span>
              <span>Longest good stretch <strong>{mix.best ? duration(mix.best / 1000) : '—'}</strong></span>
              <span>Posture changes <strong>{mix.changes}</strong></span>
              <span>Alerts <strong>{pins.length}</strong></span>
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Tip({ hover }) {
  const { seg, x, w, near } = hover;
  const p = postureOf(seg.key);
  const tier = TIERS[tierKey(seg)];
  const name = seg.key === 'nodata' ? 'No data' : seg.key === 'away' ? 'Away from the seat' : p.name;
  const score = seg.scoreN ? Math.round(seg.score / seg.scoreN) : null;
  const conf = seg.confN ? Math.round((seg.conf / seg.confN) * 100) : null;
  const left = Math.min(Math.max(x, 130), w - 130);
  return (
    <div className="timeline-tip" style={{ left }}>
      <div className="timeline-tip-title">
        <span className="tier-dot" style={{ background: seg.key === 'nodata' ? 'var(--surface-alt)' : tier.color }} />
        {name}
        {seg.key !== 'nodata' && seg.key !== 'away' && <span className="timeline-tip-tier">{tier.label}</span>}
      </div>
      <div className="timeline-tip-row">{hms(seg.start)} – {hms(seg.end)} · <strong>{duration((seg.end - seg.start) / 1000)}</strong></div>
      {seg.key === 'nodata' && <div className="timeline-tip-row muted">The mat wasn’t sending frames.</div>}
      {(score != null || conf != null) && seg.key !== 'away' && seg.key !== 'nodata' && (
        <div className="timeline-tip-row">
          {score != null && <>Avg score <strong>{score}</strong></>}
          {score != null && conf != null && ' · '}
          {conf != null && <>confidence <strong>{conf}%</strong></>}
        </div>
      )}
      {near.length > 0 && (
        <div className="timeline-tip-alerts">
          {near.slice(0, 3).map((a) => (
            <div key={a.id} style={{ '--sev': SEVERITY[a.severity]?.color }}><span className="sev-dot" /> {a.title} <span className="muted">{hm(a.at)}</span></div>
          ))}
        </div>
      )}
    </div>
  );
}
