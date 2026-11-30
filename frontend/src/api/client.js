// One fetch wrapper for every REST call: adds the token, turns FastAPI errors into readable
// messages and sends the user back to /login on a 401.
// Owner: Eyad
import { API_URL } from "../config";

export { API_URL };

const TOKEN_KEY = "token";
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

// An error that remembers the HTTP status, so callers can tell "404 not built yet" from "403".
export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

function readableDetail(data, fallback) {
  const d = data?.detail;
  if (typeof d === "string") return d;
  // FastAPI validation errors: [{ loc, msg }, ...]
  if (Array.isArray(d)) return d.map((e) => String(e.msg).replace(/^Value error, /, "")).join(". ");
  return d ? JSON.stringify(d) : fallback;
}

export async function api(path, { method = "GET", body, form = false, signal } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;

  let payload;
  if (body !== undefined) {
    if (form) {
      payload = new URLSearchParams(body); // /auth/login expects form data (OAuth2 password flow)
      headers["Content-Type"] = "application/x-www-form-urlencoded";
    } else {
      payload = JSON.stringify(body);
      headers["Content-Type"] = "application/json";
    }
  }

  let res;
  try {
    res = await fetch(`${API_URL}${path}`, { method, headers, body: payload, signal });
  } catch (err) {
    if (err.name === "AbortError") throw err;
    // fetch only throws when no HTTP response came back at all: wrong IP, firewall, server down.
    throw new ApiError(`Can't reach the server at ${API_URL}`, 0);
  }

  if (res.status === 401 && !path.startsWith("/auth/")) {
    clearToken();
    if (window.location.pathname !== "/login") window.location.assign("/login");
    throw new ApiError("Your session expired. Log in again.", 401);
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    throw new ApiError(readableDetail(data, res.statusText || `HTTP ${res.status}`), res.status);
  }
  return res.status === 204 ? null : res.json();
}

// Used by the login screen to show whether the laptop is reachable before anyone types.
export async function pingServer(timeoutMs = 3000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const started = performance.now();
  try {
    const res = await fetch(`${API_URL}/`, { signal: ctrl.signal, cache: "no-store" });
    return { ok: res.ok, ms: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, ms: null };
  } finally {
    clearTimeout(timer);
  }
}
