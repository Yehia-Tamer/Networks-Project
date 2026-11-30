// Live server metrics (GET /metrics every 2 s) plus what this phone measured itself:
// how long the server takes to confirm a message, per protocol. That last part is the
// WebSocket vs SSE comparison for the report.
// Owner: Eyad
import { useEffect, useRef, useState } from "react";
import BackButton from "../motion/BackButton";
import { getMetrics } from "../api/endpoints";
import { API_URL } from "../config";
import { useChat } from "../realtime/useChat";
import { PROTOCOL_LABEL } from "../ui/ConnectionBadge";
import { formatBytes, formatDuration } from "../ui/format";
import Sparkline from "./Sparkline";
import { useEntrance } from "../motion/hooks";
import "./metrics.css";

const REFRESH_MS = 2000;
const HISTORY = 60; // 60 samples x 2 s = the last 2 minutes

export default function MetricsPage() {
  const [m, setM] = useState(null);
  const [error, setError] = useState("");
  const [series, setSeries] = useState({ msgs: [], bytes: [], conns: [] });
  const [updatedAt, setUpdatedAt] = useState(null);
  const entrance = useEntrance(900);

  useEffect(() => {
    let alive = true;
    let timer;
    const load = async () => {
      try {
        const d = await getMetrics();
        if (!alive) return;
        setM(d);
        setError("");
        setUpdatedAt(Date.now());
        setSeries((s) => ({
          msgs: [...s.msgs, d.messages_per_second ?? 0].slice(-HISTORY),
          bytes: [...s.bytes, d.bytes_per_second ?? 0].slice(-HISTORY),
          conns: [...s.conns, d.active_connections ?? 0].slice(-HISTORY),
        }));
      } catch (err) {
        if (alive) setError(err.message);
      }
      if (alive) timer = setTimeout(load, REFRESH_MS);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  return (
    <div className="metrics-page">
      <header className="pane-header metrics-header">
        <BackButton fallback="/settings" label="Back" />
        <h1 className="pane-title">Server metrics</h1>
        <LiveIndicator updatedAt={updatedAt} error={!!error} />
      </header>

      <div className="metrics-body">
        {error && <p className="metrics-error">{error}</p>}
        {!m && !error && <p className="muted metrics-loading"><span className="spinner" /> Asking the server…</p>}

        {m && (
          <>
            <div className={`charts ${entrance}`}>
              <Chart
                label="Messages per second"
                value={m.messages_per_second?.toFixed(2)}
                values={series.msgs}
                tick={updatedAt}
              />
              <Chart
                label="Data per second"
                value={`${formatBytes(m.bytes_per_second)}/s`}
                values={series.bytes}
                tick={updatedAt}
              />
            </div>

            <div className={`metrics-columns ${entrance}`}>
              <section>
                <h2 className="group-title">Connections</h2>
                <div className="group">
                  <Row label="Open connections" value={m.active_connections} strong />
                  <Row label="Over WebSocket" value={m.active_websocket} />
                  <Row label="Over SSE" value={m.active_sse} />
                  <Row label="People online" value={m.online_users} />
                </div>

                <h2 className="group-title">Server</h2>
                <div className="group">
                  <Row label="Up for" value={formatDuration(m.uptime_seconds)} />
                  <Row label="Address" value={API_URL.replace(/^https?:\/\//, "")} />
                </div>
              </section>

              <section>
                <h2 className="group-title">Traffic since the server started</h2>
                <div className="group">
                  <Row label="Messages received" value={m.messages_in} />
                  <Row label="Messages delivered" value={m.messages_out} />
                  <Row label="Frames in" value={m.frames_in} />
                  <Row label="Frames out" value={m.frames_out} />
                  <Row label="Data in" value={formatBytes(m.bytes_in)} />
                  <Row label="Data out" value={formatBytes(m.bytes_out)} />
                </div>
                <p className="group-note">
                  A message to a group is delivered once per open connection of each member, so
                  delivered is usually higher than received.
                </p>
              </section>
            </div>
          </>
        )}

        <ThisPhone />
      </div>
    </div>
  );
}

function Chart({ label, value, values, tick }) {
  return (
    <figure className="chart">
      <figcaption>
        <span className="chart-label">{label}</span>
        <span className="chart-value">{value}</span>
      </figcaption>
      <Sparkline values={values} label={label} tick={tick} />
      <span className="chart-range">Last {Math.round((values.length * REFRESH_MS) / 1000)} s</span>
    </figure>
  );
}

function Row({ label, value, strong }) {
  return (
    <div className="group-row">
      <span>{label}</span>
      <span className={`value${strong ? " is-strong" : ""}`}>{value ?? "–"}</span>
    </div>
  );
}

// Time from sending a message until the server confirmed it was saved, measured on this phone.
function ThisPhone() {
  const { protocol, rtt, status, latency, resetLatency } = useChat();
  const stats = (list) => {
    if (!list?.length) return null;
    const sorted = [...list].sort((a, b) => a - b);
    return {
      n: list.length,
      avg: Math.round(list.reduce((a, b) => a + b, 0) / list.length),
      median: sorted[Math.floor(sorted.length / 2)],
    };
  };
  const ws = stats(latency.ws);
  const sse = stats(latency.sse);
  const max = Math.max(ws?.avg ?? 0, sse?.avg ?? 0, 1);

  return (
    <section className="this-phone">
      <h2 className="group-title">Measured on this phone</h2>
      <div className="group">
        <Row label="Sending over" value={PROTOCOL_LABEL[protocol]} />
        <Row label="Round trip to the server" value={status === "online" && rtt != null ? `${rtt} ms` : "–"} />
        <div className="group-row stack">
          <span>Time until a message is saved</span>
          {[["ws", ws], ["sse", sse]].map(([key, s]) => (
            <div key={key} className="compare">
              <span className="compare-name">{PROTOCOL_LABEL[key]}</span>
              <span className="compare-track">
                <span className={`compare-bar is-${key}`} style={{ transform: `scaleX(${s ? s.avg / max : 0})` }} />
              </span>
              <span className="compare-value">
                {s ? `${s.avg} ms` : "no data"}
                {s && <small>median {s.median}, {s.n} sent</small>}
              </span>
            </div>
          ))}
        </div>
      </div>
      <p className="group-note">
        Send a few messages, switch the protocol in Settings, send a few more, then compare.
        {(ws || sse) && <> <button type="button" className="link-btn" onClick={resetLatency}>Clear measurements</button></>}
      </p>
    </section>
  );
}

function LiveIndicator({ updatedAt, error }) {
  const [, tick] = useState(0);
  const ref = useRef(null);
  useEffect(() => {
    ref.current = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(ref.current);
  }, []);
  const stale = !updatedAt || Date.now() - updatedAt > REFRESH_MS * 3;
  return (
    <span className={`live${error || stale ? " is-stale" : ""}`}>
      <span className="live-dot" key={updatedAt} />
      {error ? "No data" : stale ? "Waiting" : "Live"}
    </span>
  );
}
