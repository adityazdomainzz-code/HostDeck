import { useCallback, useEffect, useRef, useState } from 'react';

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

/** Calls the panel API. A 401 tells the app to show the sign-in page. */
export async function api(path, { method = 'GET', body, raw } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: raw ? { 'Content-Type': 'application/octet-stream' } : body ? { 'Content-Type': 'application/json' } : {},
      body: raw || (body && JSON.stringify(body)),
    });
  } catch {
    throw new ApiError(0, 'The panel cannot be reached. Check your connection.');
  }
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== '/login') window.dispatchEvent(new Event('hostdeck:signed-out'));
  if (!res.ok) throw new ApiError(res.status, data.error || `The server answered with status ${res.status}`);
  return data;
}
export const post = (path, body) => api(path, { method: 'POST', body });
export const del = (path) => api(path, { method: 'DELETE' });

/** Loads data and refreshes it every `interval` milliseconds while the tab is visible. */
export function useApi(path, interval = 0) {
  const [state, setState] = useState({ data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const ticket = ++latest.current; // ignore answers that arrive after a newer request
    try {
      const data = await api(path);
      if (ticket === latest.current) setState({ data, error: null });
    } catch (error) {
      if (ticket === latest.current) setState((s) => ({ ...s, error }));
    }
  }, [path]);
  useEffect(() => {
    setState({ data: null, error: null });
    reload();
    const timer = interval && setInterval(() => { if (!document.hidden) reload(); }, interval);
    return () => {
      latest.current++;
      clearInterval(timer);
    };
  }, [reload, interval]);
  return { ...state, reload };
}
