import { useEffect, useState } from 'react';
import Icon from '../components/Icon';
import { BACKEND_URL } from '../lib/api';
import { notifyPermission, notifySupported, requestNotifyPermission, unlockAudio, chime } from '../lib/notify';
import { MODE_COPY } from '../postures';
import SimulateAlerts from '../components/SimulateAlerts';

/* Each rule: toggle key, label, help text and its number fields. */
const RULES = [
  { key: 'badPosture', label: 'Poor posture', help: 'Slouching, perching or leaning forward without a break.',
    fields: [{ key: 'badPostureS', label: 'after', unit: 's', min: 10, step: 10 }] },
  { key: 'sideLean', label: 'Leaning to one side', help: 'Weight shifted onto one sit bone.',
    fields: [{ key: 'sideLeanS', label: 'after', unit: 's', min: 10, step: 10 }] },
  { key: 'lowScore', label: 'Low posture score', help: 'Your average score stays low.',
    fields: [{ key: 'lowScoreBelow', label: 'below', unit: 'pts', min: 10, step: 5 },
      { key: 'lowScoreMin', label: 'after', unit: 'min', min: 1, step: 1 }] },
  { key: 'sitBreak', label: 'Break reminder', help: 'Stand up and move after sitting continuously.',
    fields: [{ key: 'sitBreakMin', label: 'every', unit: 'min', min: 5, step: 5 }] },
  { key: 'goodStreak', label: 'Good-posture streak', help: 'A positive nudge when you stay upright.',
    fields: [{ key: 'goodStreakMin', label: 'after', unit: 'min', min: 1, step: 1 }] },
  { key: 'sensorOffline', label: 'Sensor offline', help: 'The mat stops sending data for 15 s.', fields: [] },
];

const SOURCES = {
  mqtt: { label: 'MQTT broker', help: 'The ESP32 publishes over the internet' },
  direct: { label: 'Direct Wi-Fi', help: 'This laptop joins the mat’s own Wi-Fi “PostureGuard-Mat”' },
  sim: { label: 'Simulator', help: 'A scripted 7½-minute sitting session with real alerts, no hardware' },
  replay: { label: 'Replay', help: 'Plays back a recorded CSV capture' },
};
const MODE_HELP = {
  dual: 'Seat and backrest mats together, the most accurate',
  seat: 'One 10 × 10 mat on the seat',
  backrest: 'One 10 × 10 mat on the backrest',
};

const SECTIONS = [
  { group: 'Device', items: [
    { id: 'device', title: 'Device & sensors', icon: 'wifi', tint: '#0F766E' },
  ] },
  { group: 'Alerts', items: [
    { id: 'notifications', title: 'Notifications', icon: 'bell', tint: '#4F46E5' },
    { id: 'rules', title: 'Alert rules', icon: 'sliders', tint: '#D97706' },
  ] },
  { group: 'Coach & app', items: [
    { id: 'ai', title: 'AI coach', icon: 'spark', tint: '#7C5CDB' },
    { id: 'app', title: 'Install app', icon: 'phone', tint: '#0891B2' },
  ] },
  { group: 'More', items: [
    { id: 'data', title: 'Session & data', icon: 'database', tint: '#C4775B' },
    { id: 'about', title: 'About', icon: 'info', tint: '#667085' },
  ] },
];
const ALL = SECTIONS.flatMap((g) => g.items);

export default function SettingsTab(props) {
  const { isMobile, status, install, connected } = props;
  const [section, setSection] = useState(isMobile ? null : 'device');
  const [perm, setPerm] = useState(notifyPermission());
  useEffect(() => {
    const t = setInterval(() => setPerm(notifyPermission()), 2000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => { if (!isMobile && !section) setSection('device'); }, [isMobile, section]);

  const cfg = status?.alerts?.config;
  const source = status?.source;
  const summary = {
    device: connected ? `${SOURCES[source]?.label ?? source ?? '…'} · ${MODE_COPY[status?.mode]?.label ?? '…'}` : 'Not connected',
    notifications: perm === 'granted' ? 'On' : perm === 'denied' ? 'Blocked' : perm === 'unsupported' ? 'In-app only' : 'Not enabled',
    rules: cfg ? `${RULES.filter((r) => cfg[r.key]).length} of ${RULES.length} on` : '—',
    ai: status?.ai?.configured ? status.ai.model : 'Not set up',
    app: install.installed ? 'Installed' : 'Not installed',
    data: 'Reset, clear history',
    about: 'Version 2.0',
  };

  const current = ALL.find((s) => s.id === section);
  const detail = current && (
    <div className="settings-detail" key={current.id}>
      {isMobile && (
        <button className="back-btn" onClick={() => setSection(null)}>
          <Icon name="back" size={18} /> Settings
        </button>
      )}
      <div className="detail-head">
        <span className="set-icon lg" style={{ '--tint': current.tint }}><Icon name={current.icon} size={20} /></span>
        <h3>{current.title}</h3>
      </div>
      <Detail id={current.id} {...props} perm={perm} setPerm={setPerm} />
    </div>
  );

  if (isMobile && current) return <div className="tab-page">{detail}</div>;

  return (
    <div className="tab-page">
      <div className="page-head">
        <div>
          <h2>Settings</h2>
          <p>Configure the mat, alerts, the AI coach and the app. Saved on this device.</p>
        </div>
      </div>
      <div className="settings-layout">
        <nav className="settings-menu" aria-label="Settings sections">
          {SECTIONS.map((g) => (
            <div key={g.group} className="set-group">
              <div className="set-group-label">{g.group}</div>
              <div className="set-list">
                {g.items.map((s) => (
                  <button key={s.id} className={`set-row ${section === s.id ? 'on' : ''}`} onClick={() => setSection(s.id)}>
                    <span className="set-icon" style={{ '--tint': s.tint }}><Icon name={s.icon} size={17} /></span>
                    <span className="set-text">
                      <span className="set-title">{s.title}</span>
                      <span className="set-sum">{summary[s.id]}</span>
                    </span>
                    <Icon name="chevron" size={16} className="set-chevron" />
                  </button>
                ))}
              </div>
            </div>
          ))}
        </nav>
        {!isMobile && detail}
      </div>
    </div>
  );
}

function Detail({ id, ...p }) {
  switch (id) {
    case 'device': return <DeviceSettings {...p} />;
    case 'notifications': return <NotificationSettings {...p} />;
    case 'rules': return <RuleSettings {...p} />;
    case 'ai': return <AiSettings {...p} />;
    case 'app': return <AppSettings {...p} />;
    case 'data': return <DataSettings {...p} />;
    case 'about': return <About {...p} />;
    default: return null;
  }
}

/* ── Device & sensors ── */
function DeviceSettings({ status, models, data, connected, setMode, setDualEngine, setSource, tare, setCalibration, onCalibrate, calibUse, calibDelete }) {
  const mode = status?.mode ?? 'dual';
  const source = status?.source;
  const hardware = source === 'mqtt' || source === 'direct';
  const linkUp = connected && !!status?.link?.up;
  const deviceUp = linkUp && !!status?.device?.up;
  const modes = models?.dual ? ['dual', 'seat', 'backrest'] : ['seat', 'backrest'];

  return (
    <>
      <Group title="Connection">
        <StatusRow label="Backend server" detail={BACKEND_URL.replace(/^https?:\/\//, '')} up={connected} />
        <StatusRow label={hardware ? (source === 'mqtt' ? 'MQTT broker' : 'Mat Wi-Fi') : 'Data source'} detail={status?.link?.label} up={linkUp} />
        <StatusRow label={hardware ? 'ESP32 mat' : 'Frames'} detail={deviceUp ? `${data?.fps ?? 0} fps reaching this screen` : 'No frames'} up={deviceUp} />
      </Group>

      <Group title="Data source" note="Where the pressure frames come from.">
        <Options value={source} onChange={setSource}
          options={(status?.availableSources ?? ['mqtt', 'direct', 'sim']).map((s) => ({ value: s, ...(SOURCES[s] ?? { label: s }) }))} />
      </Group>

      <Group title="Mat placement" note="Which mats are fitted. The matching ML model is used.">
        <Options value={mode} onChange={setMode}
          options={modes.map((m) => ({ value: m, label: MODE_COPY[m].label, help: MODE_HELP[m] }))} />
      </Group>

      {mode === 'dual' && models?.dual && (
        <Group title="Posture detector">
          <Options value={status?.dualEngine ?? 'ml'}
            onChange={(e) => (e === 'calibrated' && !status?.calibration?.active ? onCalibrate?.() : setDualEngine(e))}
            options={[
              { value: 'ml', label: 'ML (random forest)', help: 'Trained on 13 people. Works for anyone, no setup.' },
              ...(models?.dual_rule ? [{ value: 'rule', label: 'Rule-based', help: 'Simple thresholds you can explain, never invents back contact' }] : []),
              { value: 'calibrated', label: 'Calibrated (you + model)',
                help: status?.calibration?.active
                  ? `Uses “${status.calibration.activeName}” together with the model. Best for you.`
                  : 'Not set up yet: tap to calibrate (about 4 minutes)' },
            ]} />
        </Group>
      )}

      {mode === 'dual' && models?.dual && (
        <PersonalCalibration calibration={status?.calibration} engine={status?.dualEngine}
          onCalibrate={onCalibrate} calibUse={calibUse} calibDelete={calibDelete} />
      )}

      <Group title="Calibration">
        <div className="set-item">
          <div>
            <div className="rule-label">Zero the mat</div>
            <div className="rule-help">Removes the resting offset. Do it with nobody on the chair.</div>
          </div>
          <button className="btn" onClick={tare} disabled={!connected || status?.taring}>
            <Icon name="zero" size={16} /> {status?.taring ? 'Zeroing…' : 'Zero'}
          </button>
        </div>
        {status?.tareNote && <div className="hint">{status.tareNote}</div>}
        {mode !== 'dual' && (
          <div className="set-item">
            <div>
              <div className="rule-label">Body weight</div>
              <div className="rule-help">Scales the load features for the single-mat models.</div>
            </div>
            <NumberField label="" unit="kg" min={20} step={1} value={status?.weightKg}
              onCommit={(v) => setCalibration({ weightKg: v })} />
          </div>
        )}
      </Group>
    </>
  );
}

/* Saved posture calibrations: one per person. */
function PersonalCalibration({ calibration, engine, onCalibrate, calibUse, calibDelete }) {
  const [confirm, setConfirm] = useState(null);
  const profiles = calibration?.profiles ?? [];
  const active = calibration?.active;
  return (
    <Group title="Personal calibration"
      note="Teach the detector how you sit: copy 9 postures twice while the app records. Saved on this laptop only.">
      {profiles.length === 0 && (
        <div className="set-item">
          <div>
            <div className="rule-label">No calibration yet</div>
            <div className="rule-help">Takes about 4 minutes. Makes detection fit your body and your mat setup.</div>
          </div>
        </div>
      )}
      {profiles.map((pr) => (
        <div key={pr.id} className="set-item calib-profile">
          <div>
            <div className="rule-label">
              {pr.name}{pr.id === active && <span className="calib-active-tag">{engine === 'calibrated' ? 'In use' : 'Selected'}</span>}
            </div>
            <div className="rule-help">
              {pr.accuracy != null ? `${Math.round(pr.accuracy * 100)}% in its test` : 'Not tested'}
              {pr.created ? ` · ${new Date(pr.created * (pr.created < 1e12 ? 1000 : 1)).toLocaleDateString()}` : ''}
            </div>
          </div>
          <div className="calib-profile-actions">
            {confirm === pr.id ? (
              <>
                <button className="btn sm" onClick={() => setConfirm(null)}>Keep</button>
                <button className="btn sm danger" onClick={() => { calibDelete(pr.id); setConfirm(null); }}>Delete</button>
              </>
            ) : (
              <>
                {(pr.id !== active || engine !== 'calibrated') && <button className="btn sm" onClick={() => calibUse(pr.id)}>Use</button>}
                <button className="icon-btn" aria-label={`Delete ${pr.name}`} onClick={() => setConfirm(pr.id)}><Icon name="trash" size={16} /></button>
              </>
            )}
          </div>
        </div>
      ))}
      <div className="set-item">
        <div>
          <div className="rule-label">{profiles.length ? 'Calibrate again' : 'Calibrate now'}</div>
          <div className="rule-help">Guided, step by step. A figure shows each posture to copy.</div>
        </div>
        <button className="btn primary" onClick={onCalibrate}><Icon name="target" size={16} /> Start</button>
      </div>
    </Group>
  );
}

/* ── Notifications ── */
function NotificationSettings({ prefs, setPrefs, perm, setPerm, testAlert, simulateAlert }) {
  const enable = async () => { unlockAudio(); setPerm(await requestNotifyPermission()); };
  return (
    <>
      <Group title="System notifications" note="Shown when the app is open but in the background.">
        <div className="set-item">
          <span className={`perm-pill ${perm}`}>
            {perm === 'granted' ? 'Allowed' : perm === 'denied' ? 'Blocked in browser settings'
              : perm === 'unsupported' ? 'Not available here' : 'Not enabled yet'}
          </span>
          {perm === 'default' && <button className="btn primary" onClick={enable}><Icon name="bell" size={16} /> Enable</button>}
        </div>
        {perm === 'denied' && <div className="hint">Open the site settings (lock icon by the address), set Notifications to Allow, then reload.</div>}
        {!notifySupported && <div className="hint">Phones only allow notifications for installed apps served over HTTPS. Pop-ups and sound still work.</div>}
        <Toggle label="Notify in background" help="When minimised or another window is in front"
          checked={prefs.system} disabled={perm !== 'granted'} onChange={(v) => setPrefs({ system: v })} />
      </Group>

      <Group title="In the app">
        <Toggle label="Pop-up cards" help="Shown in the corner (above the tab bar on phones)"
          checked={prefs.toasts} onChange={(v) => setPrefs({ toasts: v })} />
        <Toggle label="Sound" help="A soft chime; the pattern depends on severity" checked={prefs.sound}
          onChange={(v) => { unlockAudio(); setPrefs({ sound: v }); if (v) chime('info'); }} />
        <Toggle label="Vibrate" help="On phones that support it" checked={prefs.vibrate !== false}
          onChange={(v) => setPrefs({ vibrate: v })} />
      </Group>

      <Group title="Simulate alerts" note="Fires a sample of each type, marked “Demo” in the history.">
        <div className="set-pad"><SimulateAlerts onSimulate={simulateAlert} compact /></div>
      </Group>

      <button className="btn wide" onClick={() => { unlockAudio(); testAlert(); }}>
        <Icon name="send" size={16} /> Send a test alert
      </button>
    </>
  );
}

/* ── Alert rules ── */
function RuleSettings({ status, setAlertConfig }) {
  const cfg = status?.alerts?.config;
  if (!cfg) return <div className="hint">Connect to the backend to edit alert rules.</div>;
  return (
    <>
      <Group title="When to nudge you" note="Applied by the backend, for every open screen.">
        {RULES.map((r) => (
          <div key={r.key} className={`rule ${cfg[r.key] ? '' : 'off'}`}>
            <div className="rule-top">
              <div className="rule-main">
                <div className="rule-label">{r.label}</div>
                <div className="rule-help">{r.help}</div>
              </div>
              <Switch checked={!!cfg[r.key]} onChange={(v) => setAlertConfig({ [r.key]: v })} label={r.label} />
            </div>
            {r.fields.length > 0 && (
              <div className="rule-fields">
                {r.fields.map((f) => (
                  <NumberField key={f.key} {...f} value={cfg[f.key]} disabled={!cfg[r.key]}
                    onCommit={(v) => setAlertConfig({ [f.key]: v })} />
                ))}
              </div>
            )}
          </div>
        ))}
      </Group>
      <Group title="Repeats">
        <div className="set-item">
          <div>
            <div className="rule-label">Remind again</div>
            <div className="rule-help">While a posture is still held. 0 means only once.</div>
          </div>
          <NumberField label="every" unit="min" min={0} step={1} value={cfg.repeatMin}
            onCommit={(v) => setAlertConfig({ repeatMin: v })} />
        </div>
      </Group>
    </>
  );
}

/* ── AI coach ── */
function AiSettings({ status, onTab }) {
  const ai = status?.ai;
  return (
    <>
      <Group title="Groq">
        <div className="set-item">
          <div>
            <div className="rule-label">API key</div>
            <div className="rule-help">Read from <code>backend/.env</code>, never sent to the browser</div>
          </div>
          <span className={`perm-pill ${ai?.configured ? 'granted' : 'default'}`}>{ai?.configured ? 'Found' : 'Missing'}</span>
        </div>
        <div className="set-item">
          <div>
            <div className="rule-label">Model</div>
            <div className="rule-help">Change with <code>GROQ_MODEL</code></div>
          </div>
          <span className="muted small">{ai?.model ?? '—'}</span>
        </div>
      </Group>
      <Group title="Privacy">
        <div className="hint">
          Only session totals are sent to Groq: time in each posture, score trend and alert counts. Raw sensor
          frames never leave this machine.
        </div>
      </Group>
      <button className="btn primary wide" onClick={() => onTab('coach')}><Icon name="spark" size={16} /> Open AI coach</button>
    </>
  );
}

/* ── Install ── */
function AppSettings({ install }) {
  return (
    <>
      <Group title="This device">
        {install.installed ? (
          <div className="set-item"><span className="perm-pill granted"><Icon name="check" size={14} /> Installed, running as an app</span></div>
        ) : install.canInstall ? (
          <div className="set-item">
            <div>
              <div className="rule-label">Install PostureGuard</div>
              <div className="rule-help">Its own window and icon, opens straight to your posture</div>
            </div>
            <button className="btn primary" onClick={install.install}><Icon name="download" size={16} /> Install</button>
          </div>
        ) : (
          <div className="hint">
            {install.iosHint
              ? <>In Safari, tap <strong>Share</strong> → <strong>Add to Home Screen</strong>.</>
              : <>Use the install icon in the address bar, or the browser menu → <strong>Install PostureGuard</strong>.</>}
          </div>
        )}
      </Group>
      <Group title="On a phone">
        <ol className="num-list steps">
          <li>Connect the phone to the same Wi-Fi as the laptop running the backend.</li>
          <li>Open <code>http://&lt;laptop-ip&gt;:3000</code> in the phone’s browser.</li>
          <li>Install needs HTTPS on phones. Over plain Wi-Fi, use it in the browser: pop-ups and sound still work.</li>
        </ol>
      </Group>
    </>
  );
}

/* ── Session & data ── */
function DataSettings({ resetSession, clearAlerts }) {
  const [done, setDone] = useState(null);
  const flash = (what) => { setDone(what); setTimeout(() => setDone(null), 2000); };
  return (
    <Group title="Session & data">
      <ActionRow label="Reset session" help="Start time, scores and posture totals from zero"
        button="Reset" done={done === 'reset'} onClick={() => { resetSession(); flash('reset'); }} />
      <ActionRow label="Clear alert history" help="Removes past alerts on every screen"
        button="Clear" done={done === 'alerts'} onClick={() => { clearAlerts(); flash('alerts'); }} />
      <ActionRow label="Clear AI report & chat" help="Stored on this device only"
        button="Clear" done={done === 'ai'}
        onClick={() => { localStorage.removeItem('pg.lastAnalysis'); localStorage.removeItem('pg.chat'); flash('ai'); }} />
    </Group>
  );
}

function About({ models }) {
  return (
    <>
      <Group title="PostureGuard">
        <div className="set-item"><span className="rule-label">Version</span><span className="muted small">2.0</span></div>
        <div className="set-item"><span className="rule-label">Backend</span><span className="muted small">{BACKEND_URL}</span></div>
      </Group>
      {models && (
        <Group title="Models loaded">
          {Object.entries(models).map(([k, m]) => (
            <div key={k} className="set-item">
              <div>
                <div className="rule-label">{m?.name ?? k}</div>
                <div className="rule-help">{MODE_COPY[k]?.label ?? (k === 'dual_rule' ? 'Seat + back · rules' : k)}</div>
              </div>
              {m?.file && <span className="file-chip">{m.file}</span>}
            </div>
          ))}
        </Group>
      )}
    </>
  );
}

/* ── building blocks ── */
function Group({ title, note, children }) {
  return (
    <section className="set-section">
      <div className="set-group-label">{title}</div>
      <div className="set-card">{children}</div>
      {note && <div className="set-note">{note}</div>}
    </section>
  );
}

function StatusRow({ label, detail, up }) {
  return (
    <div className="set-item">
      <div>
        <div className="rule-label">{label}</div>
        {detail && <div className="rule-help">{detail}</div>}
      </div>
      <span className={`status-pill ${up ? 'up' : ''}`}><span className="link-dot" />{up ? 'Connected' : 'Waiting'}</span>
    </div>
  );
}

function Options({ value, onChange, options }) {
  return (
    <div className="options" role="radiogroup">
      {options.map((o) => (
        <button key={o.value} role="radio" aria-checked={value === o.value}
          className={`option ${value === o.value ? 'on' : ''}`} onClick={() => onChange(o.value)}>
          <span className="option-text">
            <span className="rule-label">{o.label}</span>
            {o.help && <span className="rule-help">{o.help}</span>}
          </span>
          <span className="radio" />
        </button>
      ))}
    </div>
  );
}

function ActionRow({ label, help, button, onClick, done }) {
  return (
    <div className="set-item">
      <div>
        <div className="rule-label">{label}</div>
        <div className="rule-help">{help}</div>
      </div>
      <button className="btn" onClick={onClick}>{done ? <><Icon name="check" size={15} /> Done</> : button}</button>
    </div>
  );
}

function Toggle({ label, help, checked, onChange, disabled }) {
  return (
    <div className={`set-item ${disabled ? 'disabled' : ''}`}>
      <div>
        <div className="rule-label">{label}</div>
        <div className="rule-help">{help}</div>
      </div>
      <Switch checked={checked && !disabled} onChange={onChange} disabled={disabled} label={label} />
    </div>
  );
}

function Switch({ checked, onChange, disabled, label }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      className={`switch ${checked ? 'on' : ''}`} onClick={(e) => { e.preventDefault(); onChange(!checked); }}>
      <span />
    </button>
  );
}

/** Edits locally; sends on blur or Enter so typing doesn't spam the server. */
function NumberField({ label, unit, value, min = 0, step = 1, disabled, onCommit }) {
  const [v, setV] = useState(value ?? '');
  useEffect(() => { setV(value ?? ''); }, [value]);
  const commit = () => {
    const n = Number(v);
    if (v !== '' && Number.isFinite(n) && n >= min && n !== value) onCommit(n);
    else setV(value ?? '');
  };
  return (
    <label className="num-field">
      {label && <span>{label}</span>}
      <input type="number" inputMode="decimal" value={v} min={min} step={step} disabled={disabled}
        onChange={(e) => setV(e.target.value)} onBlur={commit}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
      <span>{unit}</span>
    </label>
  );
}
