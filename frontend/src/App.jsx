import React, { useCallback, useEffect, useRef, useState } from 'react';
import { usePostureSocket } from './hooks/usePostureSocket';
import Heatmap from './components/Heatmap';
import PostureModel from './components/PostureModel';
import StatsColumn from './components/StatsColumn';
import LineGraph from './components/LineGraph';
import DataLog from './components/DataLog';
import PostureTimeline from './components/PostureTimeline';
import ModelPanel from './components/ModelPanel';
import FeaturePanel from './components/FeaturePanel';
import Icon from './components/Icon';
import Toasts from './components/Toasts';
import CalibrationWizard from './components/CalibrationWizard';
import AlertsTab from './tabs/AlertsTab';
import CoachTab from './tabs/CoachTab';
import SettingsTab from './tabs/SettingsTab';
import HomeTab from './tabs/HomeTab';
import { useIsMobile } from './lib/useMedia';
import { MODE_COPY, postureOf } from './postures';
import { usePrefs } from './lib/prefs';
import { useInstall } from './lib/install';
import { chime, setAppBadge, showSystemNotification, unlockAudio, vibrate } from './lib/notify';

const SOURCE_LABEL = { mqtt: 'MQTT', direct: 'Direct Wi-Fi', sim: 'Simulator', replay: 'Replay' };
const LINK_NAME = { mqtt: 'Broker', direct: 'ESP Wi-Fi', sim: 'Simulator', replay: 'Capture' };

const TABS = [
  { id: 'home', label: 'Home', icon: 'home', title: 'PostureGuard' },
  { id: 'live', label: 'Live', icon: 'live', title: 'Live view' },
  { id: 'alerts', label: 'Alerts', icon: 'bell', title: 'Alerts' },
  { id: 'coach', label: 'Coach', icon: 'spark', title: 'AI Coach' },
  { id: 'settings', label: 'Settings', icon: 'gear', title: 'Settings' },
];

// On a phone the Live dashboard shows one view at a time.
const LIVE_VIEWS = [
  { id: '3d', label: '3D', icon: 'cube' },
  { id: 'pressure', label: 'Map', icon: 'grid' },
  { id: 'stats', label: 'Stats', icon: 'stats' },
  { id: 'model', label: 'Model', icon: 'brain' },
  { id: 'trend', label: 'Trend', icon: 'chart' },
  { id: 'data', label: 'Data', icon: 'database' },
];
const TITLE = 'PostureGuard — Real-Time Posture Monitor';

const initialTab = () => {
  const t = new URLSearchParams(window.location.search).get('tab');
  if (TABS.some((x) => x.id === t)) return t;
  return window.matchMedia('(max-width: 820px)').matches ? 'home' : 'live';
};

export default function App() {
  const [tab, setTabState] = useState(initialTab);
  const [prefs, setPrefs] = usePrefs();
  const install = useInstall();
  const [toasts, setToasts] = useState([]);
  const [unread, setUnread] = useState(0);
  const [liveView, setLiveView] = useState('3d');
  const isMobile = useIsMobile();

  const tabRef = useRef(tab);
  tabRef.current = tab;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  // Every alert that arrives while the app is open: pop-up, chime, and an OS
  // notification if the window isn't in front.
  const onAlert = useCallback((alert) => {
    const p = prefsRef.current;
    const background = document.visibilityState !== 'visible' || !document.hasFocus();
    if (p.toasts) setToasts((t) => [alert, ...t.filter((x) => x.kind !== alert.kind)].slice(0, 4));
    if (p.sound) chime(alert.severity);
    if (p.vibrate !== false && (alert.severity === 'critical' || alert.severity === 'warning')) vibrate(alert.severity);
    if (background && p.system) showSystemNotification(alert);
    if (background || tabRef.current !== 'alerts') setUnread((n) => n + 1);
  }, []);

  const {
    connected, status, models, data, history, error, alerts, rows, frameRef, trailRef,
    setMode, setDualEngine, setSource, tare, flip, setCalibration, resetSession,
    setAlertConfig, snoozeAlerts, clearAlerts, testAlert, simulateAlert,
    calibProgress, calibResult, calibBegin, calibRecord, calibStop, calibTrain, calibSave, calibCancel, calibUse, calibDelete,
  } = usePostureSocket({ onAlert });
  const calibActions = { calibBegin, calibRecord, calibStop, calibTrain, calibSave, calibCancel };
  const [calibOpen, setCalibOpen] = useState(false);

  const setTab = useCallback((t) => {
    setTabState(t);
    if (t === 'alerts') setUnread(0);
    const url = new URL(window.location.href);
    url.searchParams.set('tab', t);
    url.searchParams.delete('source');
    window.history.replaceState(null, '', url);
    window.scrollTo({ top: 0 });
  }, []);

  useEffect(() => {
    setAppBadge(unread);
    document.title = unread ? `(${unread}) ${TITLE}` : TITLE;
  }, [unread]);

  useEffect(() => {
    // Reading the Alerts tab clears the badge; a notification click opens it.
    const onVisible = () => { if (document.visibilityState === 'visible' && tabRef.current === 'alerts') setUnread(0); };
    const onSwMessage = (e) => { if (e.data?.type === 'open-tab') setTab(e.data.tab); };
    const onFirstGesture = () => unlockAudio();
    document.addEventListener('visibilitychange', onVisible);
    navigator.serviceWorker?.addEventListener('message', onSwMessage);
    window.addEventListener('pointerdown', onFirstGesture, { once: true });
    window.addEventListener('keydown', onFirstGesture, { once: true });
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      navigator.serviceWorker?.removeEventListener('message', onSwMessage);
      window.removeEventListener('pointerdown', onFirstGesture);
      window.removeEventListener('keydown', onFirstGesture);
    };
  }, [setTab]);

  const dismissToast = useCallback((id) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const mode = status?.mode ?? data?.mode ?? 'dual';
  // Seat + back first when the backend has the dual model loaded.
  const modes = models?.dual ? ['dual', 'seat', 'backrest'] : ['seat', 'backrest'];
  const dualEngine = status?.dualEngine ?? 'ml';
  // In dual mode, ML and rule-based read from separate model-meta entries;
  // calibrated uses the active profile's meta, sent with the status.
  const modelsKey = mode === 'dual' && dualEngine === 'rule' ? 'dual_rule' : mode;
  const calibration = status?.calibration;
  const calibrated = mode === 'dual' && dualEngine === 'calibrated';
  const modelMeta = calibrated && calibration?.meta ? calibration.meta : models?.[modelsKey];
  const engines = status?.dualEngines ?? ['ml', 'rule', 'calibrated'];
  const ENGINE_LABEL = { ml: 'ML (forest)', rule: 'Rule-based', calibrated: 'Calibrated' };
  // Picking "Calibrated" with nothing calibrated yet starts the calibration.
  const chooseEngine = (e) => {
    if (e === 'calibrated' && !calibration?.active) { setCalibOpen(true); return; }
    setDualEngine(e);
  };
  const detectorLine = mode !== 'dual' ? 'ML posture detection'
    : dualEngine === 'rule' ? 'Rule-based posture detection'
      : calibrated ? `Calibrated posture detection${calibration?.activeName ? ` (${calibration.activeName})` : ''}`
        : 'ML posture detection';
  const source = status?.source ?? 'mqtt';
  const linkUp = connected && !!status?.link?.up;
  const deviceUp = linkUp && !!status?.device?.up;
  const posture = data?.mode === mode ? data?.posture : null;
  const p = postureOf(posture);
  const idle = !posture || p.tier === 'idle';
  const hardware = source === 'mqtt' || source === 'direct';
  const snoozed = !!status?.alerts?.snoozedUntil;

  const nav = (cls) => (
    <nav className={cls} aria-label="Sections">
      {TABS.map((t) => (
        <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)}
          aria-current={tab === t.id ? 'page' : undefined}>
          <span className="nav-icon">
            <Icon name={t.icon} size={cls === 'bottom-nav' ? 22 : 17} />
            {t.id === 'alerts' && unread > 0 && <span className="nav-badge">{unread > 99 ? '99+' : unread}</span>}
          </span>
          <span className="nav-label">{t.label}</span>
        </button>
      ))}
    </nav>
  );

  return (
    <div className={`dashboard tab-${tab}`}>
      <header className="dashboard-header app-header">
        <div className="brand">
          <img src="/icons/icon-192.png?v=5" alt="" className="brand-mark" />
          {isMobile && tab !== 'home'
            ? <h1 className="page-title">{TABS.find((t) => t.id === tab)?.title}</h1>
            : <h1>Posture<span>Guard</span></h1>}
        </div>

        {nav('top-nav')}

        <div className="header-right">
          {/* Three hops, shown as a chain — you can see *where* the stream broke */}
          <div className="link-chain" title={status?.link?.label ?? ''}>
            <span className={`link-node ${connected ? 'up' : ''}`}>
              <span className="link-dot" /> Server
            </span>
            <span className={`link-wire ${linkUp ? 'up' : ''}`} />
            <span className={`link-node ${linkUp ? 'up' : ''}`}>
              <span className="link-dot" /> {LINK_NAME[source] ?? 'Link'}
            </span>
            <span className={`link-wire ${deviceUp ? 'up' : ''}`} />
            <span className={`link-node ${deviceUp ? 'up' : ''}`}>
              <span className="link-dot" /> {hardware ? 'ESP32' : 'Frames'}
            </span>
          </div>

          {snoozed && (
            <button className="snooze-chip" onClick={() => snoozeAlerts(0)} title="Alerts snoozed. Click to resume.">
              <Icon name="moon" size={14} /> Snoozed
            </button>
          )}

          {install.canInstall && !install.installed && (
            <button className="install-chip" onClick={install.install}>
              <Icon name="download" size={14} /> Install app
            </button>
          )}

          <div className={`posture-label ${idle ? 'idle' : ''}`}>
            <span className="posture-icon">{p.icon}</span>
            {posture ? p.name : 'Waiting…'}
            {data?.score != null && !idle && <span className="posture-score">{data.score}</span>}
          </div>
        </div>
      </header>

      <ConnectionNotice connected={connected} status={status} error={error} source={source} />

      {tab === 'home' && (
        <HomeTab data={data} status={status} history={history} alerts={alerts} connected={connected}
          onTab={setTab} onSnooze={snoozeAlerts} onTare={tare} />
      )}

      {tab === 'live' && isMobile && (
        <div className="tab-page">
          <button className="live-summary" onClick={() => setTab('settings')}>
            <span className={`live-dot ${deviceUp ? 'on' : ''}`}>{deviceUp ? 'Live' : 'Offline'}</span>
            <span>{MODE_COPY[mode]?.label} · {SOURCE_LABEL[source] ?? source} · {data?.fps ?? 0} fps</span>
            <span className="live-summary-cfg"><Icon name="sliders" size={15} /> Configure</span>
          </button>
          <div className="seg lg seg-full" role="group" aria-label="Mat placement">
            {modes.map((m) => (
              <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                {MODE_COPY[m].label}
              </button>
            ))}
          </div>
          {mode === 'dual' && models?.dual && (
            <div className="mobile-detector">
              <div className="seg seg-full" role="group" aria-label="Posture detector">
                {['ml', 'rule', 'calibrated'].filter((e) => e === 'calibrated' || engines.includes(e)).map((e) => (
                  <button key={e} className={dualEngine === e ? 'on' : ''} onClick={() => chooseEngine(e)}>
                    {e === 'ml' ? 'ML' : e === 'rule' ? 'Rules' : ENGINE_LABEL[e]}
                  </button>
                ))}
              </div>
              <button className="btn sm calib-launch" onClick={() => setCalibOpen(true)} aria-label="Calibrate">
                <Icon name="target" size={15} /> {calibration?.active ? 'Recalibrate' : 'Calibrate'}
              </button>
            </div>
          )}
          <div className="view-chips" role="tablist">
            {LIVE_VIEWS.map((v) => (
              <button key={v.id} role="tab" aria-selected={liveView === v.id}
                className={liveView === v.id ? 'on' : ''} onClick={() => setLiveView(v.id)}>
                <Icon name={v.icon} size={17} /><span>{v.label}</span>
              </button>
            ))}
          </div>
          <div className="dashboard-grid mobile-one" key={liveView}>
            {liveView === '3d' && <PostureModel posture={posture} mode={mode} frameRef={frameRef} />}
            {liveView === 'pressure' && <Heatmap frameRef={frameRef} trailRef={trailRef} data={data} mat={mode} onTare={tare} onFlip={flip} />}
            {liveView === 'stats' && <StatsColumn data={data} mode={mode} onReset={resetSession} />}
            {liveView === 'model' && (
              <>
                <ModelPanel data={data} meta={modelMeta} mode={mode} status={status} onCalibrate={setCalibration} />
                <FeaturePanel data={data} meta={modelMeta} mode={mode} />
              </>
            )}
            {liveView === 'trend' && <PostureTimeline rows={rows} alerts={alerts} mode={mode} />}
            {liveView === 'trend' && <LineGraph history={history} data={data} mode={mode} />}
            {liveView === 'data' && <DataLog rows={rows} alerts={alerts} mode={mode} source={source} />}
          </div>
        </div>
      )}

      {tab === 'live' && !isMobile && (
        <>
          <div className="live-toolbar">
            <span className="brand-sub">
              {mode === 'dual' ? '10 × 10 seat + 4 × 4 backrest' : '10 × 10 pressure matrix'} ·{' '}
              {detectorLine}
            </span>
            <div className="toolbar-controls">
              <div className="control-group" role="group" aria-label="Mat placement">
                <span className="control-label">Mat on</span>
                <div className="seg lg">
                  {modes.map((m) => (
                    <button key={m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>
                      {MODE_COPY[m].label}
                    </button>
                  ))}
                </div>
              </div>

              {mode === 'dual' && models?.dual && (
                <div className="control-group" role="group" aria-label="Posture detector">
                  <span className="control-label">Detector</span>
                  <div className="seg">
                    {['ml', 'rule', 'calibrated'].filter((e) => e === 'calibrated' || engines.includes(e)).map((e) => (
                      <button key={e} className={dualEngine === e ? 'on' : ''} onClick={() => chooseEngine(e)}
                        title={e === 'calibrated' && !calibration?.active ? 'Not calibrated yet: click to calibrate' : undefined}>
                        {ENGINE_LABEL[e]}
                      </button>
                    ))}
                  </div>
                  <button className="btn sm calib-launch" onClick={() => setCalibOpen(true)}>
                    <Icon name="target" size={14} /> {calibration?.active ? 'Recalibrate' : 'Calibrate'}
                  </button>
                </div>
              )}

              <div className="control-group" role="group" aria-label="Data source">
                <span className="control-label">Source</span>
                <div className="seg">
                  {(status?.availableSources ?? ['mqtt', 'direct', 'sim']).map((s) => (
                    <button key={s} className={source === s ? 'on' : ''} onClick={() => setSource(s)}>
                      {SOURCE_LABEL[s] ?? s}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rate-chip" title="Frames per second reaching this browser">
                {data?.fps ?? 0} <span>fps</span>
              </div>
            </div>
          </div>

          <PostureTimeline rows={rows} alerts={alerts} mode={mode} />

          <div className="dashboard-grid">
            <Heatmap frameRef={frameRef} trailRef={trailRef} data={data} mat={mode} onTare={tare} onFlip={flip} />
            <PostureModel posture={posture} mode={mode} frameRef={frameRef} />
            <StatsColumn data={data} mode={mode} onReset={resetSession} />
            <ModelPanel data={data} meta={modelMeta} mode={mode} status={status} onCalibrate={setCalibration} />
            <FeaturePanel data={data} meta={modelMeta} mode={mode} />
            <LineGraph history={history} data={data} mode={mode} />
            <DataLog rows={rows} alerts={alerts} mode={mode} source={source} />
          </div>
        </>
      )}

      {tab === 'alerts' && (
        <AlertsTab alerts={alerts} status={status} onSnooze={snoozeAlerts} onClear={clearAlerts}
          onSettings={() => setTab('settings')} onSimulate={simulateAlert} />
      )}
      {tab === 'coach' && <CoachTab data={data} status={status} alerts={alerts} isMobile={isMobile} />}
      {tab === 'settings' && (
        <SettingsTab isMobile={isMobile} status={status} models={models} data={data} connected={connected}
          prefs={prefs} setPrefs={setPrefs} install={install} onTab={setTab}
          setAlertConfig={setAlertConfig} testAlert={testAlert} simulateAlert={simulateAlert} resetSession={resetSession} clearAlerts={clearAlerts}
          setMode={setMode} setDualEngine={setDualEngine} setSource={setSource} tare={tare} setCalibration={setCalibration}
          onCalibrate={() => setCalibOpen(true)} calibUse={calibUse} calibDelete={calibDelete} />
      )}

      {nav('bottom-nav')}

      <CalibrationWizard open={calibOpen} onClose={() => setCalibOpen(false)} status={status} data={data}
        frameRef={frameRef} progress={calibProgress} result={calibResult} actions={calibActions}
        setMode={setMode} tare={tare} />

      <Toasts toasts={toasts} onDismiss={dismissToast} onSnooze={snoozeAlerts} onOpen={() => setTab('alerts')} />
    </div>
  );
}

/** One line under the header saying what's wrong with the link, if anything. */
function ConnectionNotice({ connected, status, error, source }) {
  let msg = null;
  if (!connected) {
    msg = 'Can’t reach the backend — start it with `python -m app` in backend/.';
  } else if (error) {
    msg = error;
  } else if (status?.taring) {
    msg = 'Zeroing the mat — keep it unloaded for a couple of seconds.';
  } else if (status?.tareNote) {
    msg = status.tareNote;
  } else if (source === 'mqtt' && status && !status.link?.up) {
    msg = `Connecting to ${status.link?.label}…`;
  } else if (source === 'mqtt' && status?.link?.up && !status.device?.up) {
    msg = `Broker connected. Waiting for the ESP32 to publish on ${status.device?.topic}.`;
  } else if (source === 'direct' && status && !status.link?.up) {
    msg = status.device?.error
      ?? `Connecting to the ESP32 at ${status.link?.label} — join its Wi-Fi “PostureGuard-Mat” first.`;
  } else if (source === 'direct' && status?.link?.up && !status.device?.up) {
    msg = 'Connected to the ESP32, waiting for frames…';
  }
  if (!msg) return null;
  return <div className="notice" role="status">{msg}</div>;
}
