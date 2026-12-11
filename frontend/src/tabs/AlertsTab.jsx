import { useEffect, useMemo, useState } from 'react';
import Icon, { SEVERITY } from '../components/Icon';
import { ago, clock, dayLabel } from '../lib/format';
import SimulateAlerts from '../components/SimulateAlerts';
import { RuleMonitor, SimTimeline, AlertFlow } from '../components/AlertGuide';

const KIND_LABEL = {
  badPosture: 'Poor posture', sideLean: 'Side lean', lowScore: 'Low score', sitBreak: 'Break reminder',
  goodStreak: 'Good streak', sensorOffline: 'Sensor', test: 'Test',
};

export default function AlertsTab({ alerts, status, onSnooze, onClear, onSettings, onSimulate }) {
  const [filter, setFilter] = useState('all');
  const [guideOpen, setGuideOpen] = useState(() => localStorage.getItem('pg.guideSeen') !== '1');
  const toggleGuide = () => { setGuideOpen((o) => !o); localStorage.setItem('pg.guideSeen', '1'); };
  const cfg = status?.alerts?.config ?? {};
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 15000); return () => clearInterval(t); }, []);

  const snoozedUntil = status?.alerts?.snoozedUntil;
  const today = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    const todays = alerts.filter((a) => a.at >= start.getTime());
    const by = (sev) => todays.filter((a) => a.severity === sev).length;
    return { total: todays.length, critical: by('critical'), warning: by('warning'), info: by('info'), success: by('success') };
  }, [alerts]);

  const shown = filter === 'all' ? alerts : alerts.filter((a) => a.severity === filter);
  const groups = useMemo(() => {
    const out = [];
    for (const a of shown) {
      const label = dayLabel(a.at);
      if (out.at(-1)?.label !== label) out.push({ label, items: [] });
      out.at(-1).items.push(a);
    }
    return out;
  }, [shown]);

  return (
    <div className="tab-page">
      <div className="page-head">
        <div>
          <h2>Alerts</h2>
          <p>Real-time nudges while the app is open, with sound and a system notification when it’s in the background.</p>
        </div>
        <button className="btn" onClick={onSettings}><Icon name="gear" size={16} /> Alert settings</button>
      </div>

      <div className="alert-overview">
        <div className="card stat-tile">
          <div className="stat-tile-value">{today.total}</div>
          <div className="stat-tile-label">alerts today</div>
        </div>
        {['critical', 'warning', 'info', 'success'].map((sev) => (
          <div key={sev} className="card stat-tile" style={{ '--sev': SEVERITY[sev].color }}>
            <div className="stat-tile-value"><span className="sev-dot" />{today[sev]}</div>
            <div className="stat-tile-label">{SEVERITY[sev].label.toLowerCase()}</div>
          </div>
        ))}

        <div className="card snooze-card">
          <div className="snooze-head">
            <Icon name="moon" size={18} />
            {snoozedUntil
              ? <span>Snoozed until <strong>{clock(snoozedUntil)}</strong></span>
              : <span>Alerts are <strong>on</strong></span>}
          </div>
          <div className="chip-row">
            {snoozedUntil
              ? <button className="chip on" onClick={() => onSnooze(0)}>Resume now</button>
              : [15, 30, 60].map((m) => (
                <button key={m} className="chip" onClick={() => onSnooze(m)}>
                  Snooze {m < 60 ? `${m} min` : '1 h'}
                </button>
              ))}
          </div>
        </div>
      </div>

      <div className="card live-rules-card">
        <div className="card-head">
          <div>
            <div className="card-title">Live rule monitor</div>
            <div className="card-subtitle">
              Each rule’s timer, updated every second. When a bar fills, the alert fires.
            </div>
          </div>
          {status?.alerts?.progress?.live
            ? <span className="datalog-live">Live</span>
            : <span className="kind-chip">No data</span>}
        </div>
        {status?.sim && <SimTimeline sim={status.sim} cfg={cfg} />}
        <RuleMonitor status={status} />
      </div>

      <div className="card guide-card">
        <button className="guide-toggle" onClick={toggleGuide} aria-expanded={guideOpen}>
          <span className="guide-icon"><Icon name="info" size={18} /></span>
          <span>
            <span className="card-title">How alerts work</span>
            <span className="card-subtitle">What happens from the mat to the pop-up, and the rules behind it</span>
          </span>
          <Icon name="chevron" size={18} className={`guide-chev ${guideOpen ? 'open' : ''}`} />
        </button>
        {guideOpen && <AlertFlow cfg={cfg} />}
      </div>

      <div className="card">
        <div className="card-title">Simulate an alert</div>
        <div className="card-subtitle">Fire a sample of any alert type to try the pop-up, sound and notification. Marked “Demo” in the history.</div>
        <SimulateAlerts onSimulate={onSimulate} />
      </div>

      <div className="card">
        <div className="card-head">
          <div>
            <div className="card-title">History</div>
            <div className="card-subtitle">Newest first · kept while the backend is running</div>
          </div>
          <div className="list-tools">
            <div className="seg">
              {['all', 'critical', 'warning', 'info', 'success'].map((f) => (
                <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
                  {f === 'all' ? 'All' : SEVERITY[f].label}
                </button>
              ))}
            </div>
            {alerts.length > 0 && (
              <button className="icon-btn" onClick={onClear} title="Clear history" aria-label="Clear history">
                <Icon name="trash" size={16} />
              </button>
            )}
          </div>
        </div>

        {groups.length === 0 ? (
          <div className="empty">
            <div className="empty-icon"><Icon name="bell" size={26} /></div>
            <div className="empty-title">{alerts.length ? 'Nothing in this filter' : 'No alerts yet'}</div>
            <div className="empty-text">
              Sit for a while. You’ll be nudged after a minute of poor posture, and reminded to take a break
              after 45 minutes.
            </div>
          </div>
        ) : groups.map((g) => (
          <div key={g.label} className="alert-group">
            <div className="alert-day">{g.label}</div>
            <ul className="alert-list">
              {g.items.map((a) => {
                const sev = SEVERITY[a.severity] ?? SEVERITY.info;
                return (
                  <li key={a.id} className="alert-item" style={{ '--sev': sev.color }}>
                    <span className="alert-icon"><Icon name={a.kind === 'sensorOffline' ? 'plug' : sev.icon} size={16} /></span>
                    <div className="alert-main">
                      <div className="alert-title">{a.title}</div>
                      <div className="alert-text">{a.body}</div>
                    </div>
                    <div className="alert-meta">
                      <span className="chip-pair">
                        {a.simulated && <span className="kind-chip demo">Demo</span>}
                        <span className="kind-chip">{KIND_LABEL[a.kind] ?? a.kind}</span>
                      </span>
                      <span title={new Date(a.at).toLocaleString()}>{clock(a.at)} · {ago(a.at, now)}</span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}
