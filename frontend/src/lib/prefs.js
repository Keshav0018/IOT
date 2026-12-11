import { useCallback, useState } from 'react';

const KEY = 'pg.prefs';
const DEFAULTS = { sound: true, system: true, toasts: true, vibrate: true };

const read = (key, fallback) => {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key) || '{}') }; } catch { return { ...fallback }; }
};

/** Per-device preferences, kept in localStorage. */
export function usePrefs() {
  const [prefs, setPrefs] = useState(() => read(KEY, DEFAULTS));
  const update = useCallback((patch) => {
    setPrefs((p) => {
      const next = { ...p, ...patch };
      localStorage.setItem(KEY, JSON.stringify(next));
      return next;
    });
  }, []);
  return [prefs, update];
}

// Alert thresholds chosen on this device; re-sent to the backend on connect.
export const loadAlertConfig = () => read('pg.alertConfig', {});
export const saveAlertConfig = (patch) =>
  localStorage.setItem('pg.alertConfig', JSON.stringify({ ...loadAlertConfig(), ...patch }));

export function loadJSON(key, fallback = null) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
export const saveJSON = (key, v) => localStorage.setItem(key, JSON.stringify(v));
