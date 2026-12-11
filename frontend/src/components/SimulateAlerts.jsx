import { unlockAudio } from '../lib/notify';
import Icon, { SEVERITY } from './Icon';

const KINDS = [
  { kind: 'badPosture', label: 'Slouching', severity: 'critical' },
  { kind: 'sideLean', label: 'Side lean', severity: 'warning' },
  { kind: 'lowScore', label: 'Low score', severity: 'warning' },
  { kind: 'sitBreak', label: 'Take a break', severity: 'info' },
  { kind: 'goodStreak', label: 'Good streak', severity: 'success' },
  { kind: 'sensorOffline', label: 'Sensor offline', severity: 'warning', icon: 'plug' },
];

/** Buttons that fire a sample of each alert type: for demos and for checking
 *  pop-ups, sound and notifications without waiting for a real posture. */
export default function SimulateAlerts({ onSimulate, compact }) {
  return (
    <div className={`simulate ${compact ? 'compact' : ''}`}>
      {KINDS.map((k) => {
        const sev = SEVERITY[k.severity];
        return (
          <button key={k.kind} className="sim-btn" style={{ '--sev': sev.color }}
            onClick={() => { unlockAudio(); onSimulate(k.kind); }}>
            <span className="sim-icon"><Icon name={k.icon ?? sev.icon} size={16} /></span>
            <span className="sim-text">
              <span className="sim-label">{k.label}</span>
              <span className="sim-sev">{sev.label}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
