import { useCallback, useEffect, useRef, useState } from 'react';
import Icon, { SEVERITY } from './Icon';

const LIFETIME = { critical: 14000, warning: 10000, info: 9000, success: 7000 };
const EXIT_MS = 240;

/** Alerts that arrive while the app is open, shown as notification banners
    that drop in from the top of the screen. Newest first; swipe up to dismiss. */
export default function Toasts({ toasts, onDismiss, onSnooze, onOpen }) {
  return (
    <div className="toasts" role="region" aria-label="Alerts" aria-live="polite">
      {toasts.slice(0, 3).map((t) => (
        <Toast key={t.id} alert={t} onDismiss={onDismiss} onSnooze={onSnooze} onOpen={onOpen} />
      ))}
    </div>
  );
}

function Toast({ alert, onDismiss, onSnooze, onOpen }) {
  const sev = SEVERITY[alert.severity] ?? SEVERITY.info;
  const life = LIFETIME[alert.severity] ?? 9000;
  const [leaving, setLeaving] = useState(false);
  const [dragY, setDragY] = useState(0);
  const drag = useRef(null);

  const close = useCallback(() => {
    setLeaving(true);
    setTimeout(() => onDismiss(alert.id), EXIT_MS);
  }, [alert.id, onDismiss]);

  useEffect(() => {
    const t = setTimeout(close, life);
    return () => clearTimeout(t);
  }, [close, life]);

  // Swipe up (or flick) to dismiss, like a phone notification.
  const onPointerDown = (e) => {
    if (e.target.closest('button')) return;
    drag.current = { y: e.clientY, id: e.pointerId };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const onPointerMove = (e) => {
    if (!drag.current) return;
    const dy = e.clientY - drag.current.y;
    setDragY(dy < 0 ? dy : dy * 0.2);          // resists pulling down
  };
  const onPointerUp = () => {
    if (!drag.current) return;
    drag.current = null;
    if (dragY < -40) close();
    else setDragY(0);
  };

  return (
    <div
      className={`toast sev-${alert.severity} ${leaving ? 'leaving' : ''} ${dragY ? 'dragging' : ''}`}
      style={{ '--sev': sev.color, '--life': `${life}ms`, transform: dragY ? `translateY(${dragY}px)` : undefined,
        opacity: dragY < 0 ? Math.max(0.2, 1 + dragY / 160) : undefined }}
      role={alert.severity === 'critical' ? 'alert' : 'status'}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
    >
      <div className="toast-app">
        <img src="/icons/favicon-32.png?v=5" alt="" />
        <span className="toast-app-name">PostureGuard</span>
        <span className="toast-when">now</span>
        <span className="toast-sev"><Icon name={sev.icon} size={12} /> {sev.label}</span>
        <button className="toast-close" onClick={close} aria-label="Dismiss">
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="toast-title">{alert.title}</div>
      <div className="toast-text">{alert.body}</div>
      <div className="toast-actions">
        <button onClick={() => { onOpen(); close(); }}>View</button>
        {alert.kind !== 'test' && alert.severity !== 'success' && (
          <button onClick={() => { onSnooze(30); close(); }}>Snooze 30 min</button>
        )}
      </div>
      <span className="toast-timer" />
    </div>
  );
}
