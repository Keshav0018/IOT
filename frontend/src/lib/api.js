// In dev the dashboard runs on Vite (5173) and talks to FastAPI on 3000; when
// FastAPI serves the built dashboard itself, it's the same origin.
export const BACKEND_URL = import.meta.env.VITE_BACKEND_URL
  || (import.meta.env.DEV ? `http://${window.location.hostname}:3000` : window.location.origin);
export const WS_URL = `${BACKEND_URL.replace(/^http/, 'ws')}/ws`;

/** JSON request to the backend; throws an Error carrying the server's message. */
export async function api(path, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(`${BACKEND_URL}${path}`, {
      method,
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error('Can’t reach the backend. Is it running?');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
  return data;
}
