import { useState } from "react";
import { Check } from "lucide-react";
import TLink from "../motion/TLink";
import { useGo } from "../motion/viewTransition";
import { useAuth } from "./AuthContext";
import AuthLayout from "./AuthLayout";

// The same four rules as validate_password in app/schemas/user.py, checked while typing so
// nobody has to guess why the server said no.
const RULES = [
  { label: "8 characters or more", test: (p) => p.length >= 8 },
  { label: "An uppercase letter", test: (p) => /[A-Z]/.test(p) },
  { label: "A lowercase letter", test: (p) => /[a-z]/.test(p) },
  { label: "A symbol such as ! ? @ #", test: (p) => /[!@#$%^&*(),.?":{}|<>]/.test(p) },
];

// Owner: Eyad
export default function Register() {
  const { register } = useAuth();
  const go = useGo();
  const [f, setF] = useState({ username: "", display_name: "", email: "", password: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (key) => (e) => setF((prev) => ({ ...prev, [key]: e.target.value }));

  const passwordOk = RULES.every((r) => r.test(f.password));
  const ready = f.username.trim() && f.display_name.trim() && f.email.includes("@") && passwordOk;

  async function onSubmit(e) {
    e.preventDefault();
    if (!ready) return;
    setError("");
    setBusy(true);
    try {
      await register({
        username: f.username.trim(),
        display_name: f.display_name.trim(),
        email: f.email.trim(),
        password: f.password,
      });
      go("/", { replace: true });
    } catch (err) {
      setError(err.message || "Registration failed");
      setBusy(false);
    }
  }

  return (
    <AuthLayout title="Create your account">
      <form className="auth-form" onSubmit={onSubmit} noValidate>
        <div className="field-pair">
          <label className="field">
            <span className="field-label">Name others see</span>
            <input className="input" value={f.display_name} onChange={set("display_name")} autoComplete="name" required autoFocus />
          </label>
          <label className="field">
            <span className="field-label">Username</span>
            <input
              className="input" value={f.username} onChange={set("username")}
              autoCapitalize="none" autoCorrect="off" autoComplete="username" spellCheck={false} required
            />
          </label>
        </div>
        <label className="field">
          <span className="field-label">Email</span>
          <input className="input" type="email" value={f.email} onChange={set("email")} autoComplete="email" inputMode="email" required />
        </label>
        <label className="field">
          <span className="field-label">Password</span>
          <input className="input" type="password" value={f.password} onChange={set("password")} autoComplete="new-password" required />
        </label>
        <ul className="pw-rules" aria-label="Password rules">
          {RULES.map((r) => {
            const ok = r.test(f.password);
            return (
              <li key={r.label} className={ok ? "is-ok" : ""}>
                <span className="pw-check">{ok && <Check size={11} strokeWidth={3.5} />}</span>
                {r.label}
              </li>
            );
          })}
        </ul>
        {error && <p className="error-text" role="alert">{error}</p>}
        <button className="btn btn-primary btn-block" disabled={busy || !ready}>
          {busy ? <span className="spinner" /> : "Create account"}
        </button>
        <p className="auth-switch">Already have an account? <TLink to="/login">Log in</TLink></p>
      </form>
    </AuthLayout>
  );
}
