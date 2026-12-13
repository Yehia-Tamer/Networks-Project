// Who is logged in. Keeps the JWT in localStorage so a reload keeps you logged in.
// Owner: Eyad
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { clearToken, getToken, setToken } from "../api/client";
import * as endpoints from "../api/endpoints";
import { clearUserData } from "../realtime/storage";
import { setUpKeys } from "../crypto/keyring";

const AuthContext = createContext(null);
export const useAuth = () => useContext(AuthContext);

export function AuthProvider({ children }) {
  const [token, setTokenState] = useState(getToken);
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(() => !!getToken());
  const loadedFor = useRef(null); // the token whose profile login() already fetched

  // Load the profile for the current token (GET /users/me). A bad token logs out.
  useEffect(() => {
    if (!token) { setUser(null); setLoading(false); return; }
    if (loadedFor.current === token) { setLoading(false); return; }
    let alive = true;
    setLoading(true);
    endpoints.getMe()
      .then((me) => alive && setUser(me))
      .catch((err) => {
        if (!alive) return;
        // Only forget the token when the server says it is invalid, not when Wi-Fi is down.
        if (err.status === 401 || err.status === 404) { clearToken(); setTokenState(null); }
      })
      .finally(() => alive && setLoading(false));
    return () => { alive = false; };
  }, [token]);

  const login = useCallback(async (username, password) => {
    const data = await endpoints.login(username, password);
    setToken(data.access_token);
    // Fetch the profile before switching screens, so the app appears complete (no splash).
    const me = await endpoints.getMe();
    // End-to-end encryption: the password is only in memory right now, so this is the moment to
    // unlock (or create) this account's private key. If it fails (server too old, Wi-Fi blip),
    // login still works: chats show "locked" and Settings offers to unlock with the password.
    await setUpKeys(me.user_id, password).catch((err) => console.warn("[e2e] key setup failed:", err));
    loadedFor.current = data.access_token;
    setUser(me);
    setTokenState(data.access_token);
  }, []);

  const register = useCallback(async (fields) => {
    await endpoints.register(fields);
    await login(fields.username, fields.password);
  }, [login]);

  const logout = useCallback(() => {
    clearToken();
    clearUserData(); // cached chats belong to this account only
    setTokenState(null);
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ token, user, loading, login, register, logout }),
    [token, user, loading, login, register, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
