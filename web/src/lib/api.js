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
  if (res.status === 401 && !['/login', '/me'].includes(path)) window.dispatchEvent(new Event('hostdeck:signed-out'));
  if (!res.ok) throw new ApiError(res.status, data.error || `The server answered with status ${res.status}`);
  return data;
}
export const post = (path, body) => api(path, { method: 'POST', body });
export const del = (path) => api(path, { method: 'DELETE' });

export const patch = (path, body) => api(path, { method: 'PATCH', body });
export const put = (path, body) => api(path, { method: 'PUT', body });

const EMPTY = { path: null, data: null, error: null };
/** Loads data and refreshes it every `interval` milliseconds while the tab is visible. A path of null loads nothing. */
export function useApi(path, interval = 0) {
  const [state, setState] = useState(EMPTY);
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return;
    const ticket = ++latest.current; // ignore answers that arrive after a newer request
    try {
      const data = await api(path);
      if (ticket === latest.current) setState({ path, data, error: null });
    } catch (error) {
      if (ticket === latest.current) setState((s) => ({ path, data: s.path === path ? s.data : null, error }));
    }
  }, [path]);
  useEffect(() => {
    reload();
    const timer = interval && setInterval(() => { if (!document.hidden) reload(); }, interval);
    return () => {
      latest.current++;
      clearInterval(timer);
    };
  }, [reload, interval]);
  // Never hand out the data of the previous path while the new one is loading.
  const { data, error } = state.path === path ? state : EMPTY;
  return { data, error, reload };
}
