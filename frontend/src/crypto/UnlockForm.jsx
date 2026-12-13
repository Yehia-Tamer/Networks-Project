// "Enter your password to turn on encryption on this phone." Shown when this phone is logged in
// but has no private key: it logged in before end-to-end encryption existed, or its storage was
// cleared. Login is the only other moment we know the password, so we ask for it once here.
// Owner: Yehia
import { useState } from "react";
import { Lock } from "lucide-react";
import { useChat } from "../realtime/useChat";
import "./crypto.css";

export default function UnlockForm({ compact = false }) {
  const { keyring } = useChat();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function submit(e) {
    e.preventDefault();
    if (!password || busy) return;
    setBusy(true);
    setError("");
    try {
      await keyring.unlock(password);
    } catch (err) {
      // A wrong password fails the AES-GCM check on the stored private key.
      setError(err.status ? err.message : "That password didn't unlock your key. Use your login password.");
      setBusy(false);
    }
  }

  return (
    <form className={`unlock${compact ? " is-compact" : ""}`} onSubmit={submit}>
      <div className="unlock-head">
        <span className="unlock-icon"><Lock size={16} /></span>
        <p>
          <strong>Encryption is off on this phone.</strong> Enter your password to read and send
          end-to-end encrypted messages.
        </p>
      </div>
      <div className="unlock-row">
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          placeholder="Password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <button type="submit" className="btn btn-primary" disabled={!password || busy}>
          {busy ? <span className="spinner" /> : "Unlock"}
        </button>
      </div>
      {error && <p className="error-text" role="alert">{error}</p>}
    </form>
  );
}
