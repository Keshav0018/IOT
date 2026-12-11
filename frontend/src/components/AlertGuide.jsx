import { useEffect, useState } from 'react';
import Icon, { SEVERITY } from './Icon';
import { postureOf, TIERS } from '../postures';

const mmss = (s) => {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export const RULES = {
  badPosture: { name: 'Poor posture', icon: 'alert', sev: 'critical', what: 'A poor posture (slouching, perching, leaning forward) held without a break.' },
  sideLean: { name: 'Side lean', icon: 'alert', sev: 'warning', what: 'Leaning or slouching to one side for a long stretch.' },
  lowScore: { name: 'Low average score', icon: 'stats', sev: 'warning', what: 'Your posture score, averaged over about a minute, stays low.' },
  sitBreak: { name: 'Break reminder', icon: 'clock', sev: 'info', what: 'Sitting without standing up for a while.' },
  goodStreak: { name: 'Good streak', icon: 'trophy', sev: 'success', what: 'A long run of upright sitting. Positive feedback.' },
};

/* ── Live: how close each rule is to firing ── */
function RuleRow({ id, p, cfg }) {
  const r = RULES[id];
  const sev = SEVERITY[r.sev];
  let pct = 0, state, hot = false;
  if (!p?.on) {
    state = 'Off in Settings';
  } else if (id === 'lowScore') {
    const sat = Math.min(1, p.sat / p.needSat);
    if (!p.active || p.score == null) state = 'Waiting for someone to sit';
    else if (sat < 1) { pct = sat * 50; state = `Avg score ${p.score}. Can fire after ${mmss(p.needSat)} seated (${mmss(p.sat)} so far)`; }
    else {
      pct = 50 + Math.max(0, Math.min(1, (100 - p.score) / (100 - p.below))) * 50;
      hot = p.score < p.below + 8;
      state = p.again != null ? `Avg score ${p.score}. Alerted; can remind again in ${mmss(p.again)}`
        : p.score < p.below ? `Avg score ${p.score}, below ${p.below}: alert now` : `Avg score ${p.score}. Alerts below ${p.below}`;
    }
  } else if (!p.active) {
    state = id === 'goodStreak' ? 'Not upright right now' : id === 'sitBreak' ? 'Not seated' : 'Not happening now';
  } else {
    pct = Math.min(100, (p.held / p.need) * 100);
    const left = p.need - p.held;
    const what = p.posture ? postureOf(p.posture).name : '';
    if (p.again != null) state = `Alerted. Reminds again in ${mmss(p.again)} if still held`;
    else if (left > 0) { state = `${what ? `${what}: ` : ''}${mmss(p.held)} of ${mmss(p.need)}. Alert in ${mmss(left)}`; hot = left < 15; }
    else state = `${what ? `${what}: ` : ''}held ${mmss(p.held)}`;
  }
  return (
    <div className={`rule-row ${p?.on ? '' : 'off'} ${hot ? 'hot' : ''}`} style={{ '--sev': sev.color }}>
      <span className="rule-icon"><Icon name={r.icon} size={15} /></span>
      <div className="rule-main">
        <div className="rule-name">{r.name}<span className="rule-sev">{sev.label}</span></div>
        <div className="rule-bar"><span style={{ width: `${pct}%` }} /></div>
        <div className="rule-state">{state}</div>
      </div>
    </div>
  );
}

export function RuleMonitor({ status }) {
  const prog = status?.alerts?.progress;
  const cfg = status?.alerts?.config ?? {};
  return (
    <div className="rule-monitor">
      {Object.keys(RULES).map((id) => <RuleRow key={id} id={id} p={prog?.[id]} cfg={cfg} />)}
    </div>
  );
}

/* ── Simulator: the scripted session and where we are in it ── */
export function SimTimeline({ sim, cfg }) {
  // Interpolate between the 1 Hz status updates so the playhead glides.
  const [, setTick] = useState(0);
  const [base, setBase] = useState({ at: Date.now(), sim });
  useEffect(() => { setBase({ at: Date.now(), sim }); }, [sim]);
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 250); return () => clearInterval(t); }, []);
  if (!sim?.steps?.length) return null;

  const { steps, loopS } = sim;
  const step = steps[sim.step] ?? steps[0];
  const pos = Math.min(loopS, step.start + Math.min(step.seconds, sim.elapsed + (Date.now() - base.at) / 1000));
  const expected = steps.flatMap((s) => s.expect.map((e) => ({ ...e, t: s.start + e.at, step: s })));
  const upcoming = expected
    .map((e) => ({ ...e, in: (e.t - pos + loopS) % loopS }))
    .filter((e) => e.in > 0.5)
    .sort((a, b) => a.in - b.in)
    .slice(0, 3);
  const custom = (cfg.badPostureS ?? 60) !== 60 || (cfg.sideLeanS ?? 120) !== 120;
  const left = step.seconds - (pos - step.start);

  return (
    <div className="sim-timeline">
      <div className="sim-now">
        <span className="sim-badge">Simulator</span>
        <div className="sim-now-main">
          <div className="sim-now-title">
            <span className="tier-dot" style={{ background: TIERS[postureOf(step.label).tier]?.color }} />
            {postureOf(step.label).name}
            <span className="muted"> · step {sim.step + 1} of {steps.length} · {mmss(left)} left</span>
          </div>
          <div className="sim-now-text">{step.caption}</div>
        </div>
        <div className="sim-clock">{mmss(pos)}<span>/ {mmss(loopS)}</span></div>
      </div>

      <div className="sim-track" role="img" aria-label="Simulated session timeline">
        {steps.map((s, i) => (
          <span key={i} className={`sim-seg ${i === sim.step ? 'on' : ''}`} title={`${postureOf(s.label).name} · ${s.seconds}s`}
            style={{ left: `${(s.start / loopS) * 100}%`, width: `${(s.seconds / loopS) * 100}%`,
              background: TIERS[postureOf(s.label).tier]?.color }} />
        ))}
        {expected.map((e, i) => (
          <span key={i} className="sim-mark" title={`${RULES[e.kind]?.name ?? e.kind} at ${mmss(e.t)}`}
            style={{ left: `${(e.t / loopS) * 100}%`, '--sev': SEVERITY[RULES[e.kind]?.sev ?? 'info'].color }}>
            <Icon name="bell" size={11} />
          </span>
        ))}
        <span className="sim-head" style={{ left: `${(pos / loopS) * 100}%` }} />
      </div>
      <div className="sim-axis"><span>0:00</span><span>{mmss(loopS / 2)}</span><span>{mmss(loopS)} · then repeats</span></div>

      <div className="sim-next">
        <div className="mini-title">Next alerts in this script</div>
        {upcoming.map((e, i) => (
          <div key={i} className="sim-next-row" style={{ '--sev': SEVERITY[RULES[e.kind]?.sev ?? 'info'].color }}>
            <span className="sev-dot" />
            <strong>{RULES[e.kind]?.name}</strong>
            <span className="muted">while {postureOf(e.step.label).name.toLowerCase()}</span>
            <span className="sim-in">in {mmss(e.in)}</span>
          </div>
        ))}
        {custom && <div className="sim-note">You changed the alert thresholds in Settings, so the real alerts won’t line up with these markers.</div>}
      </div>
    </div>
  );
}

/* ── Static: what happens, step by step ── */
const FLOW = [
  { icon: 'grid', title: 'The mat streams pressure', text: 'About 25 frames a second from the seat (and backrest) mat. In simulator mode a scripted session stands in for a real person.' },
  { icon: 'brain', title: 'The model names the posture', text: 'Each frame is classified. A new posture must lead for half a second before it counts, so a brief wobble never starts a timer.' },
  { icon: 'clock', title: 'Rules time how long it’s held', text: 'Every rule has a timer. Sitting up straight resets the poor-posture and side-lean timers to zero.' },
  { icon: 'bell', title: 'The alert fires', text: 'You see a pop-up in the app with a fix-it tip, hear a short chime and (on phones) feel a vibration. If the app is in the background you get a system notification. The Alerts tab shows a badge, and the alert is saved to the history.' },
  { icon: 'refresh', title: 'Then it waits', text: 'Holding the same posture reminds you again every 5 minutes. If you correct it and slip back, a new alert can come after 90 seconds. Snooze silences everything except good-streak news.' },
];

export function AlertFlow({ cfg }) {
  const rows = [
    ['badPosture', `${cfg.badPostureS ?? 60} s`],
    ['sideLean', `${Math.round((cfg.sideLeanS ?? 120) / 60 * 10) / 10} min`],
    ['lowScore', `avg < ${cfg.lowScoreBelow ?? 45} after ${cfg.lowScoreMin ?? 3} min`],
    ['sitBreak', `${cfg.sitBreakMin ?? 45} min`],
    ['goodStreak', `${cfg.goodStreakMin ?? 20} min`],
  ];
  return (
    <div className="alert-flow">
      <ol className="flow-steps">
        {FLOW.map((f, i) => (
          <li key={i}>
            <span className="flow-num"><Icon name={f.icon} size={16} /></span>
            <div>
              <div className="flow-title">{i + 1}. {f.title}</div>
              <div className="flow-text">{f.text}</div>
            </div>
          </li>
        ))}
      </ol>
      <div className="flow-rules">
        <div className="mini-title">The rules (your current thresholds)</div>
        {rows.map(([id, when]) => {
          const r = RULES[id], sev = SEVERITY[r.sev];
          return (
            <div key={id} className="flow-rule" style={{ '--sev': sev.color }}>
              <span className="sev-dot" />
              <div>
                <div className="flow-rule-name">{r.name} <span className="flow-when">{when}</span></div>
                <div className="flow-text">{r.what}</div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
