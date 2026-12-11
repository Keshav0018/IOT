/* System notifications, alert sounds and the app-icon badge. */

export const notifySupported = typeof window !== 'undefined' && 'Notification' in window;

export const notifyPermission = () => (notifySupported ? Notification.permission : 'unsupported');

export async function requestNotifyPermission() {
  if (!notifySupported) return 'unsupported';
  try { return await Notification.requestPermission(); } catch { return Notification.permission; }
}

/** Shows an alert as an OS notification. Prefers the service worker (works
 *  in installed apps and on Android); falls back to the page API. */
export async function showSystemNotification(alert) {
  if (notifyPermission() !== 'granted') return false;
  const opts = {
    body: alert.body,
    tag: alert.kind,              // a newer alert of the same kind replaces the old one
    renotify: true,
    icon: '/icons/icon-192.png?v=5',
    badge: '/icons/badge-96.png?v=5',
    data: { tab: 'alerts', id: alert.id },
    requireInteraction: alert.severity === 'critical',
  };
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (reg) { await reg.showNotification(alert.title, opts); return true; }
  } catch { /* fall through */ }
  try {
    const n = new Notification(alert.title, opts);
    n.onclick = () => { window.focus(); n.close(); };
    return true;
  } catch {
    return false;
  }
}

let audio;
/** Browsers only allow sound after a user gesture; call this from one. */
export function unlockAudio() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
  } catch { /* no audio */ }
}

const TONES = {
  critical: [[740, 0], [554, 0.16], [740, 0.32]],
  warning:  [[660, 0], [880, 0.15]],
  info:     [[523, 0], [659, 0.14]],
  success:  [[523, 0], [659, 0.12], [784, 0.24]],
};

/** A short, soft chime; pitch pattern depends on severity. */
export function chime(severity = 'info') {
  if (!audio || audio.state !== 'running') return;
  const t0 = audio.currentTime + 0.02;
  for (const [freq, at] of TONES[severity] ?? TONES.info) {
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, t0 + at);
    gain.gain.exponentialRampToValueAtTime(0.18, t0 + at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + at + 0.32);
    osc.connect(gain).connect(audio.destination);
    osc.start(t0 + at);
    osc.stop(t0 + at + 0.35);
  }
}

export function vibrate(severity) {
  if (!navigator.vibrate) return;
  navigator.vibrate(severity === 'critical' ? [180, 90, 180] : 120);
}

/** Unread count on the installed app's icon (Chrome/Edge/Safari PWAs). */
export function setAppBadge(n) {
  try {
    if (n > 0) navigator.setAppBadge?.(n)?.catch?.(() => {});
    else navigator.clearAppBadge?.()?.catch?.(() => {});
  } catch { /* unsupported */ }
}
