import { useMemo, useState } from 'react';
import Icon from './Icon';
import { postureOf, TIERS } from '../postures';
import { RANGES, fetchLog, exportCSV, exportPDF, summarize } from '../lib/report';

const SHOWN = 120;   // rows rendered in the table; exports cover the whole range

const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const num = (v, d = 1) => (v == null ? '—' : Number(v).toFixed(d));
const signed = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(1)}`);

export default function DataLog({ rows, alerts, mode, source }) {
  const [paused, setPaused] = useState(null);       // a frozen copy of the rows while paused
  const [minutes, setMinutes] = useState(30);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);

  const list = paused ?? rows;
  const shown = useMemo(() => list.slice(-SHOWN).reverse(), [list]);
  const recent = useMemo(() => {
    const since = (list.at(-1)?.t ?? 0) - minutes * 60_000;
    return summarize(list.filter((r) => r.t >= since));
  }, [list, minutes]);

  const run = async (kind) => {
    setBusy(kind); setErr(null);
    try {
      const log = await fetchLog(minutes, rows, alerts);
      if (kind === 'csv') exportCSV(log.rows, minutes);
      else await exportPDF({ rows: log.rows, alerts: log.alerts, minutes, mode: log.mode ?? mode, source: log.source ?? source });
    } catch (e) {
      setErr(e.message || 'Export failed');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="card datalog-card">
      <div className="card-head datalog-head">
        <div>
          <div className="card-title">
            Data log {!paused && rows.length > 0 && <span className="datalog-live">Live</span>}
          </div>
          <div className="card-subtitle">
            One row per second from the mat. {rows.length ? `${rows.length} rows kept here` : 'Waiting for data…'}
            {recent.rows > 0 && <> · last {minutes} min: {recent.uprightPct == null ? 'not seated' : `${recent.uprightPct.toFixed(0)}% upright`}, avg score {num(recent.avgScore, 0)}</>}
          </div>
        </div>
        <button className={`chip ${paused ? 'on' : ''}`} onClick={() => setPaused(paused ? null : rows)}>
          {paused ? "Resume" : "Pause"}
        </button>
      </div>

      <div className="datalog-tools">
        <div className="seg" role="radiogroup" aria-label="Export range">
          {RANGES.map((m) => (
            <button key={m} className={minutes === m ? 'on' : ''} onClick={() => setMinutes(m)}>{m} min</button>
          ))}
        </div>
        <div className="datalog-actions">
          <button className="btn" disabled={!!busy} onClick={() => run('csv')}>
            <Icon name="download" size={15} /> {busy === 'csv' ? 'Saving…' : 'CSV'}
          </button>
          <button className="btn primary" disabled={!!busy} onClick={() => run('pdf')}>
            <Icon name="download" size={15} /> {busy === 'pdf' ? 'Building…' : 'PDF report'}
          </button>
        </div>
      </div>
      {err && <div className="datalog-error">{err}</div>}

      <div className="datalog-scroll">
        <table className="datalog-table">
          <thead>
            <tr>
              <th>Time</th><th>Posture</th><th className="n">Score</th><th className="n">Conf.</th>
              <th className="n">L/R %</th><th className="n">F/B %</th><th className="n">Load</th><th className="n">Back</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={8} className="datalog-empty">No rows yet. They appear here every second while the mat is streaming.</td></tr>
            )}
            {shown.map((r) => {
              const p = postureOf(r.posture);
              const tier = r.sitting ? p.tier : 'idle';
              return (
                <tr key={r.t} className={r.sitting ? '' : 'away'}>
                  <td className="mono">{time(r.t)}</td>
                  <td>
                    <span className="tier-dot" style={{ background: TIERS[tier].color }} />
                    {r.sitting ? p.name : 'Not seated'}
                  </td>
                  <td className="n mono">{r.sitting ? num(r.score, 0) : '—'}</td>
                  <td className="n mono">{r.sitting && r.confidence != null ? `${(r.confidence * 100).toFixed(0)}%` : '—'}</td>
                  <td className="n mono">{r.sitting ? signed(r.balanceLR) : '—'}</td>
                  <td className="n mono">{r.sitting ? signed(r.balanceFB) : '—'}</td>
                  <td className="n mono">{num(r.total, 0)}</td>
                  <td className="n mono">{r.backTotal == null ? '—' : r.backTouching ? 'on' : 'off'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {list.length > SHOWN && <div className="datalog-foot">Showing the latest {SHOWN} rows. Exports include the full {minutes} minutes.</div>}
    </div>
  );
}
