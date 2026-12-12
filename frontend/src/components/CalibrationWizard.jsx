import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from './Icon';
import PostureModel from './PostureModel';
import { postureOf } from '../postures';

const pct = (v) => (v == null ? '—' : `${Math.round(v * 100)}%`);

/* Guided calibration: zero the mat, copy each posture while a ring fills,
   a second quicker round, then an honest test and save. */
export default function CalibrationWizard({ open, onClose, status, data, frameRef, progress, result, actions, setMode, tare }) {
  const cal = status?.calibration;
  const postures = cal?.postures ?? [];
  const rounds = cal?.rounds ?? { 1: 10, 2: 8 };

  const [step, setStep] = useState('intro');      // intro | zero | pose | break | training | results | saved
  const [plan, setPlan] = useState(null);         // { kind: 'round1'|'round2'|'redo', items: [{label, round}] }
  const [pos, setPos] = useState(0);
  const [phase, setPhase] = useState('ready');    // ready | countdown | recording | review
  const [count, setCount] = useState(3);
  const [take, setTake] = useState(null);
  const [roundsDone, setRoundsDone] = useState([]);
  const [name, setName] = useState('');
  const [confirmExit, setConfirmExit] = useState(false);
  const [zero, setZero] = useState({ state: 'waiting', sentAt: 0 });

  useEffect(() => {
    if (!open) return;
    setStep('intro'); setPlan(null); setPos(0); setPhase('ready'); setTake(null);
    setRoundsDone([]); setName(''); setConfirmExit(false); setZero({ state: 'waiting', sentAt: 0 });
  }, [open]);

  const cur = plan?.items[pos];
  const spec = cur && postures.find((p) => p.label === cur.label);

  // ── zero the mat: wait for an empty seat, then tare ──
  const emptySince = useRef(null);
  useEffect(() => {
    if (step !== 'zero') return;
    const t = setInterval(() => {
      const now = Date.now();
      setZero((z) => {
        if (z.state === 'waiting') {
          if (data && !data.sitting) {
            emptySince.current ??= now;
            if (now - emptySince.current > 1500) { tare(); return { state: 'zeroing', sentAt: now }; }
          } else emptySince.current = null;
          return z;
        }
        if (z.state === 'zeroing' && now - z.sentAt > 1800 && !status?.taring) return { ...z, state: 'done' };
        return z;
      });
    }, 250);
    return () => clearInterval(t);
  }, [step, data, status?.taring, tare]);

  useEffect(() => {
    if (step === 'zero' && zero.state === 'done') {
      const t = setTimeout(() => startPlan('round1'), 1200);
      return () => clearTimeout(t);
    }
  }, [step, zero.state]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── countdown → record ──
  useEffect(() => {
    if (phase !== 'countdown') return;
    if (count <= 0) { actions.calibRecord(cur.label, cur.round); setPhase('recording'); return; }
    const t = setTimeout(() => setCount((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [phase, count]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── take finished ──
  useEffect(() => {
    if (phase === 'recording' && progress?.done && cur && progress.label === cur.label && progress.round === cur.round) {
      setTake(progress);
      setPhase('review');
    }
  }, [progress, phase, cur]);

  // ── training result ──
  useEffect(() => {
    if (step === 'training' && result) setStep(result.ok ? 'results' : 'training');
  }, [result, step]);

  if (!open) return null;

  function startPlan(kind, items) {
    const r = kind === 'round2' ? 2 : 1;
    setPlan({ kind, items: items ?? postures.map((p) => ({ label: p.label, round: r })) });
    setPos(0); setPhase('ready'); setTake(null); setStep('pose');
  }

  function next() {
    if (pos + 1 < plan.items.length) { setPos(pos + 1); setPhase('ready'); setTake(null); return; }
    if (plan.kind === 'round1') { setRoundsDone([1]); setStep('break'); return; }
    if (plan.kind === 'round2') setRoundsDone([1, 2]);
    train();
  }

  function train() { setStep('training'); actions.calibTrain(); }

  function redoWeak(labels) {
    const rs = roundsDone.length ? roundsDone : [1];
    startPlan('redo', labels.flatMap((l) => rs.map((r) => ({ label: l, round: r }))));
  }

  function exit() {
    if (step !== 'saved') actions.calibCancel();
    if (phase === 'recording') actions.calibStop();
    onClose();
  }

  const begin = () => { actions.calibBegin(); emptySince.current = null; setZero({ state: 'waiting', sentAt: 0 }); setStep('zero'); };
  const save = () => { actions.calibSave(name || 'My calibration'); setStep('saved'); };

  // overall progress for the header bar
  const perRound = postures.length || 9;
  const overall = step === 'intro' ? 0 : step === 'zero' ? 0.04
    : step === 'pose' ? (plan.kind === 'round1' ? 0.05 + 0.5 * (pos / perRound)
      : plan.kind === 'round2' ? 0.55 + 0.35 * (pos / perRound) : 0.9)
    : step === 'break' ? 0.55 : step === 'training' ? 0.93 : 1;

  return (
    <div className="calib-overlay" role="dialog" aria-modal="true" aria-label="Calibration">
      <div className="calib-panel">
        <header className="calib-head">
          <div className="calib-head-title"><Icon name="target" size={18} /> Calibrate to your body</div>
          <button className="icon-btn" onClick={() => (['intro', 'saved'].includes(step) ? exit() : setConfirmExit(true))} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
          <div className="calib-bar"><span style={{ width: `${overall * 100}%` }} /></div>
        </header>

        {confirmExit && (
          <div className="calib-confirm">
            <span>Stop calibrating? What you recorded so far will be discarded.</span>
            <button className="btn" onClick={() => setConfirmExit(false)}>Keep going</button>
            <button className="btn danger" onClick={exit}>Stop</button>
          </div>
        )}

        <div className="calib-body">
          {step === 'intro' && <Intro status={status} data={data} perRound={perRound} rounds={rounds} onStart={begin} setMode={setMode} />}

          {step === 'zero' && <Zero state={zero.state} data={data} onSkip={() => startPlan('round1')} />}

          {step === 'pose' && spec && (
            <Pose spec={spec} cur={cur} pos={pos} total={plan.items.length} kind={plan.kind} seconds={rounds[cur.round] ?? 8}
              phase={phase} count={count} progress={progress} take={take} data={data} frameRef={frameRef}
              onStart={() => { setCount(3); setPhase('countdown'); }}
              onRedo={() => { setTake(null); setPhase('ready'); }}
              onNext={next}
              onBack={pos > 0 && phase !== 'recording' ? () => { setPos(pos - 1); setPhase('ready'); setTake(null); } : null}
              onCancelTake={() => { actions.calibStop(); setPhase('ready'); }} />
          )}

          {step === 'break' && (
            <div className="calib-center">
              <div className="calib-big-icon ok"><Icon name="check" size={34} /></div>
              <h2>Round 1 done</h2>
              <p className="calib-lead">
                Now <strong>stand up, sit back down</strong>, and do the same postures once more, a bit quicker
                ({rounds[2] ?? 8} seconds each).
              </p>
              <p className="calib-sub">
                The second round is how we test the calibration fairly: it learns from one round and is checked on the other,
                a sitting it hasn’t seen.
              </p>
              <div className="calib-actions">
                <button className="btn primary lg" onClick={() => startPlan('round2')}>Start round 2</button>
                <button className="btn" onClick={train}>Skip and finish</button>
              </div>
            </div>
          )}

          {step === 'training' && (
            <div className="calib-center">
              {result && !result.ok ? (
                <>
                  <div className="calib-big-icon warn"><Icon name="alert" size={30} /></div>
                  <h2>Couldn’t train</h2>
                  <p className="calib-lead">{result.error}</p>
                  <div className="calib-actions"><button className="btn primary" onClick={() => startPlan('round1')}>Record again</button></div>
                </>
              ) : (
                <>
                  <div className="calib-spinner" />
                  <h2>Learning how you sit…</h2>
                  <p className="calib-sub">Testing it on the round it didn’t learn from. This takes a few seconds.</p>
                </>
              )}
            </div>
          )}

          {step === 'results' && result?.report && (
            <Results report={result.report} name={name} setName={setName} onSave={save} onRedo={redoWeak} />
          )}

          {step === 'saved' && (
            <div className="calib-center">
              <div className="calib-big-icon ok"><Icon name="check" size={34} /></div>
              <h2>Calibrated mode is on</h2>
              <p className="calib-lead">
                PostureGuard now uses <strong>your calibration together with the model</strong>. If you do something you
                didn’t calibrate, the model takes over.
              </p>
              <p className="calib-sub">Switch detectors any time under <strong>Detector</strong> (Live tab, or Settings → Device &amp; sensors).</p>
              <div className="calib-actions"><button className="btn primary lg" onClick={onClose}>Done</button></div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── screens ── */

function Intro({ status, data, perRound, rounds, onStart, setMode }) {
  const dual = status?.mode === 'dual';
  const sim = status?.source === 'sim';
  const live = !!data;
  const minutes = Math.round((perRound * ((rounds[1] ?? 10) + (rounds[2] ?? 8) + 10)) / 60);
  return (
    <div className="calib-intro">
      <h2>Teach PostureGuard how <em>you</em> sit</h2>
      <p className="calib-lead">Everyone sits a little differently. A quick calibration makes posture detection fit your body.</p>
      <ol className="calib-steps">
        <li><span className="calib-step-num">1</span><div><strong>Stand up for a moment.</strong> The mat zeroes itself.</div></li>
        <li><span className="calib-step-num">2</span><div><strong>Copy each posture</strong> the figure shows ({perRound} in total) and hold it while the ring fills ({rounds[1] ?? 10} s).</div></li>
        <li><span className="calib-step-num">3</span><div><strong>Do them once more</strong>, a bit quicker. Then see how accurate it is and save it.</div></li>
      </ol>
      <div className="calib-tips">
        <div><Icon name="check" size={15} /> Sit the way you really do. Don’t exaggerate.</div>
        <div><Icon name="check" size={15} /> The ring only fills while you’re in position. It tells you what to fix.</div>
        <div><Icon name="check" size={15} /> You can redo any posture. Takes about {minutes} minutes.</div>
      </div>
      {!dual && (
        <div className="calib-warn">
          <Icon name="alert" size={16} /> <span>Calibration needs both mats.</span> <button className="link-btn" onClick={() => setMode('dual')}>Switch to Seat + back</button>
        </div>
      )}
      {sim && <div className="calib-warn"><Icon name="info" size={16} /> <span>You’re on the simulator. It plays its own script and won’t follow the instructions, so connect the real mat for a real calibration.</span></div>}
      {!live && <div className="calib-warn"><Icon name="plug" size={16} /> <span>No data from the mat yet. Check the connection first.</span></div>}
      <div className="calib-actions">
        <button className="btn primary lg" disabled={!dual || !live} onClick={onStart}>Start calibration</button>
      </div>
    </div>
  );
}

function Zero({ state, data, onSkip }) {
  const seated = !!data?.sitting;
  return (
    <div className="calib-center">
      <div className={`calib-big-icon ${state === 'done' ? 'ok' : ''}`}>
        <Icon name={state === 'done' ? 'check' : 'user'} size={34} />
      </div>
      <h2>{state === 'done' ? 'Mat zeroed' : 'Stand up and keep the seat empty'}</h2>
      <p className="calib-lead">
        {state === 'done' ? 'Great. Now sit down for the first posture.'
          : state === 'zeroing' ? 'Zeroing… keep the seat empty for a second.'
            : seated ? 'Someone is on the seat. Stand up, and it starts by itself.'
              : 'Hold on…'}
      </p>
      <div className={`calib-pill ${seated ? 'bad' : 'good'}`}>{seated ? 'Seat: occupied' : 'Seat: empty'}</div>
      {state !== 'done' && <div className="calib-actions"><button className="btn" onClick={onSkip}>Skip (already zeroed)</button></div>}
    </div>
  );
}

function Ring({ value, children, tone }) {
  const r = 54, c = 2 * Math.PI * r;
  return (
    <div className={`calib-ring ${tone ?? ''}`}>
      <svg viewBox="0 0 128 128">
        <circle className="calib-ring-track" cx="64" cy="64" r={r} />
        <circle className="calib-ring-fill" cx="64" cy="64" r={r} strokeDasharray={c} strokeDashoffset={c * (1 - Math.min(1, value))} />
      </svg>
      <div className="calib-ring-label">{children}</div>
    </div>
  );
}

function Check({ ok, label, neutral }) {
  return (
    <div className={`calib-check ${neutral ? 'neutral' : ok ? 'ok' : 'bad'}`}>
      <Icon name={neutral ? 'info' : ok ? 'check' : 'close'} size={14} /> {label}
    </div>
  );
}

function Pose({ spec, cur, pos, total, kind, seconds, phase, count, progress, take, data, frameRef,
  onStart, onRedo, onNext, onBack, onCancelTake }) {
  const recording = phase === 'recording';
  const live = recording && progress && !progress.done && progress.label === cur.label ? progress : null;
  const seated = live ? live.checks.seated : !!data?.sitting;
  const touching = !!data?.back?.touching;
  const backOk = live ? live.checks.back : spec.back == null || touching === spec.back;
  const steady = live ? live.checks.steady : true;
  const backLabel = spec.back === true ? 'Back on the backrest' : spec.back === false ? 'Back off the backrest' : 'Backrest: either way';
  const kicker = kind === 'redo' ? `Redo · ${pos + 1} of ${total}` : `Round ${cur.round} of 2 · Posture ${pos + 1} of ${total}`;

  return (
    <div className="calib-pose">
      <div className="calib-figure">
        <div className="calib-figure-tag">Copy this posture</div>
        <PostureModel posture={spec.label} mode="dual" frameRef={frameRef} />
      </div>

      <div className="calib-instr">
        <div className="calib-kicker">{kicker}</div>
        <h2>{spec.title}</h2>
        <p className="calib-how">{spec.how}</p>

        {phase !== 'review' && (
          <div className="calib-checks">
            <Check ok={seated} label="Sitting on the seat" />
            <Check ok={backOk} label={backLabel} neutral={spec.back == null} />
            {recording && <Check ok={steady} label="Holding still" />}
          </div>
        )}

        <div className="calib-record">
          {phase === 'ready' && (
            <>
              <Ring value={0}><span className="calib-ring-num">{seconds}s</span><span className="calib-ring-sub">hold</span></Ring>
              <div className="calib-record-side">
                <p className="calib-sub">Get into position, then press start. You’ll have 3 seconds to settle.</p>
                <button className="btn primary lg" onClick={onStart}>I’m in position: start</button>
              </div>
            </>
          )}
          {phase === 'countdown' && (
            <>
              <Ring value={0} tone="wait"><span className="calib-ring-num">{count}</span><span className="calib-ring-sub">get ready</span></Ring>
              <div className="calib-record-side"><p className="calib-lead">Settle into <strong>{spec.title.toLowerCase()}</strong>…</p></div>
            </>
          )}
          {recording && (
            <>
              <Ring value={live?.progress ?? 0} tone={live && !live.recording ? 'paused' : ''}>
                <span className="calib-ring-num">{Math.ceil(live?.left ?? seconds)}</span>
                <span className="calib-ring-sub">{live && !live.recording ? 'paused' : 'seconds'}</span>
              </Ring>
              <div className="calib-record-side">
                <p className={`calib-msg ${live && !live.recording ? 'bad' : ''}`}>{live?.hint ?? 'Hold it…'}</p>
                <button className="btn" onClick={onCancelTake}>Restart this one</button>
              </div>
            </>
          )}
          {phase === 'review' && take && (
            <>
              <Ring value={1} tone={take.ok ? 'done' : 'paused'}>
                <Icon name={take.ok ? 'check' : 'alert'} size={36} />
              </Ring>
              <div className="calib-record-side">
                <p className={`calib-msg ${take.ok ? 'good' : 'bad'}`}>
                  {take.ok ? `Got it (${take.samples} samples)` : take.hint}
                </p>
                <div className="calib-actions left">
                  {take.ok
                    ? <><button className="btn primary lg" onClick={onNext}>Next <Icon name="chevron" size={16} /></button>
                      <button className="btn" onClick={onRedo}>Redo</button></>
                    : <><button className="btn primary lg" onClick={onRedo}>Try again</button>
                      <button className="btn" onClick={onNext}>Skip</button></>}
                </div>
              </div>
            </>
          )}
        </div>

        {onBack && <button className="link-btn calib-back" onClick={onBack}><Icon name="back" size={14} /> Previous posture</button>}
      </div>
    </div>
  );
}

function Results({ report, name, setName, onSave, onRedo }) {
  const weak = report.postures.filter((p) => p.weak);
  const good = report.combined != null && report.combined >= 0.85;
  const bars = [
    { label: 'Calibrated (you + model)', v: report.combined, main: true },
    { label: 'Model only', v: report.modelOnly },
    { label: 'Your calibration only', v: report.calibOnly },
  ];
  return (
    <div className="calib-results">
      <div className="calib-results-head">
        <div className={`calib-big-icon ${good ? 'ok' : 'warn'}`}><Icon name={good ? 'trophy' : 'alert'} size={30} /></div>
        <div>
          <h2>{good ? 'Your calibration is ready' : 'Almost there'}</h2>
          <p className="calib-sub">
            {report.method === 'rounds'
              ? 'Tested on the round it didn’t learn from, so these numbers are honest.'
              : 'Estimated from the end of each hold. Do round 2 next time for a proper test.'}
          </p>
        </div>
      </div>

      <div className="calib-bars">
        {bars.map((b) => (
          <div key={b.label} className={`calib-barrow ${b.main ? 'main' : ''}`}>
            <span className="calib-barlabel">{b.label}</span>
            <span className="calib-bartrack"><span style={{ width: `${(b.v ?? 0) * 100}%` }} /></span>
            <span className="calib-barval">{pct(b.v)}</span>
          </div>
        ))}
      </div>

      <div className="calib-posture-list">
        {report.postures.map((p) => (
          <div key={p.label} className={`calib-prow ${p.weak ? 'weak' : ''}`}>
            <Icon name={p.weak ? 'alert' : 'check'} size={15} />
            <span className="calib-pname">{p.title}</span>
            <span className="calib-pnote">
              {p.weak && p.confusedWith ? `often read as ${postureOf(p.confusedWith).name.toLowerCase()}` : ''}
            </span>
            <span className="calib-pval">{pct(p.accuracy)}</span>
          </div>
        ))}
      </div>

      {weak.length > 0 && (
        <div className="calib-warn">
          <Icon name="refresh" size={16} />
          <span>{weak.length === 1 ? `${weak[0].title} wasn’t recognised reliably.` : `${weak.length} postures weren’t recognised reliably.`}
            {' '}{weak.length === 1 ? 'Redoing it usually fixes this.' : 'Redoing them usually fixes this.'}</span>
          <button className="btn" onClick={() => onRedo(weak.map((p) => p.label))}>Redo {weak.length === 1 ? 'it' : 'them'}</button>
        </div>
      )}

      <div className="calib-save">
        <label className="calib-name">
          <span>Name this calibration</span>
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. your name" maxLength={40} />
        </label>
        <button className="btn primary lg" onClick={onSave}>Save and turn on</button>
      </div>
    </div>
  );
}
