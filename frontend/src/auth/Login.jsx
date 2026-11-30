import { useState } from "react";
import { useLocation } from "react-router-dom";
import TLink from "../motion/TLink";
import { useGo } from "../motion/viewTransition";
import { useAuth } from "./AuthContext";
import AuthLayout from "./AuthLayout";

// Owner: Eyad
export default function Login() {
  const { login } = useAuth();
  const go = useGo();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      await login(username.trim(), password);
      go(location.state?.from || "/", { replace: true });
    } catch (err) {
      setError(err.message || "Login failed");
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Log in">
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <label className="field">
          <span className="field-label">Username</span>
          <input
            className="input" value={username} onChange={(e) => setUsername(e.target.value)}
            autoCapitalize="none" autoCorrect="off" autoComplete="username" spellCheck={false} required autoFocus
          />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input
            className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password" required
          />
        </label>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy || !username.trim() || !password}>
          {busy ? <span className="spinner" /> : "Log in"}
        </button>
        <p className="auth-switch">New here? <TLink to="/register">Create an account</TLink></p>
      </form>
    </AuthLayout>
  );
}
