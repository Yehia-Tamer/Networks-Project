import { useEffect, useState } from "react";

// The intro conversation plays once; switching between Login and Register doesn't replay it.
let storyPlayed = false;
import { Check, CheckCheck } from "lucide-react";
import { API_URL, pingServer } from "../api/client";
import { APP_NAME } from "../config";
import Logo from "../ui/Logo";
import "./auth.css";

const serverHost = API_URL.replace(/^https?:\/\//, "");
const pageHost = window.location.host;

// Login and Register share this frame: a short conversation that shows what the app does,
// the form, and a live check that the laptop server can be reached from this phone.
export default function AuthLayout({ title, children }) {
  const [replay] = useState(() => storyPlayed);
  useEffect(() => { storyPlayed = true; }, []);
  return (
    <div className={`auth${replay ? " is-replay" : ""}`}>
      <section className="auth-story" aria-hidden="true">
        <div className="auth-brand"><Logo size={30} /> <span>{APP_NAME}</span></div>
        <div className="story-thread">
          <div className="story-bubble them" style={{ "--i": 0 }}>
            Laptop is up. Join the hotspot and open {pageHost}
          </div>
          <div className="story-bubble you" style={{ "--i": 1 }}>
            I'm in, messages are coming through
            <span className="story-ticks">
              <Check size={15} className="tick-one" />
              <CheckCheck size={15} className="tick-two" />
            </span>
          </div>
          <div className="story-bubble them" style={{ "--i": 2 }}>
            Drop off the Wi-Fi and you'll get everything you missed the moment you're back.
          </div>
        </div>
      </section>

      <section className="auth-panel">
        <div className="auth-form-wrap">
          <h1 className="auth-title">{title}</h1>
          {children}
        </div>
        <ServerStatus />
      </section>
    </div>
  );
}

// Answers the first question of every demo: can this phone reach the laptop?
function ServerStatus() {
  const [result, setResult] = useState(null);

  useEffect(() => {
    let alive = true;
    let timer;
    const check = async () => {
      const r = await pingServer();
      if (!alive) return;
      setResult(r);
      timer = setTimeout(check, r.ok ? 15000 : 4000); // retry sooner while it is down
    };
    check();
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  if (!result) {
    return <p className="server-status"><span className="spinner" style={{ "--size": "10px" }} /> Looking for the server at {serverHost}</p>;
  }
  return result.ok ? (
    <p className="server-status is-ok"><span className="status-dot" /> Server at {serverHost} answered in {result.ms} ms</p>
  ) : (
    <p className="server-status is-down">
      <span className="status-dot" /> Can't reach {serverHost}. Check that the laptop is on the same Wi-Fi,
      uvicorn runs with --host 0.0.0.0 and port 8000 is open in the firewall.
    </p>
  );
}
