// Live server metrics (GET /metrics every second) plus what this phone measured itself.
//
//   the network map         every open connection, with frames moving along the links
//   charts                  messages/s, data/s, open connections by protocol (last 2 minutes)
//   connections             who is connected, over what, from which address, how much traffic
//   live feed               what the server just did (connects, saves, catch-ups, ignored resends)
//   timings                 how long saving a message takes, per protocol, and the fan-out after it
//   by protocol             the same totals split by transport (the protocol comparison)
//   encryption, UDP         the two bonus features, seen from the server; the app's UDP option
//                           has a switch that loses packets on purpose, for the demo
//   measured on this phone  time until a message is saved: protocol x encryption
//
// Owner: Eyad
import { useEffect, useMemo, useRef, useState } from "react";
import BackButton from "../motion/BackButton";
import { getMetrics, setSimulatedLoss } from "../api/endpoints";
import Segmented from "../ui/Segmented";
import { API_URL } from "../config";
import { useChat } from "../realtime/useChat";
import { useChats } from "../chats/ChatsContext";
import { formatBytes, formatDuration } from "../ui/format";
import { prefersReducedMotion, useEntrance } from "../motion/hooks";
import Sparkline from "./Sparkline";
import StackedArea from "./StackedArea";
import NetworkMap from "./NetworkMap";
import EventFeed from "./EventFeed";
import ThisPhone from "./ThisPhone";
import { PROTOCOL_NAMES, PROTOCOLS } from "./protocols";
import "./metrics.css";

const REFRESH_MS = 1000;
const FEED_SIZE = 80;

// Server series are running totals, one per second: turn them into "per second".
function perSecond(times, totals) {
  const out = [];
  for (let i = 1; i < totals.length; i += 1) {
    const dt = times[i] - times[i - 1] || 1;
    out.push(Math.max(0, (totals[i] - totals[i - 1]) / dt));
  }
  return out;
}

export default function MetricsPage() {
  const { me } = useChat();
  const { groups } = useChats();
  const [m, setM] = useState(null);
  const [error, setError] = useState("");
  const [updatedAt, setUpdatedAt] = useState(null);
  const [events, setEvents] = useState([]);
  const [names, setNames] = useState({});
  const lastEvent = useRef(0);
  const entrance = useEntrance(900);
  const reducedMotion = useMemo(prefersReducedMotion, []);

  useEffect(() => {
    let alive = true;
    let timer;
    const load = async () => {
      try {
        const d = await getMetrics(lastEvent.current);
        if (!alive) return;
        setM(d);
        setError("");
        setUpdatedAt(Date.now());
        setNames((n) => ({ ...n, ...d.names }));
        if (d.events.length) {
          lastEvent.current = d.events.at(-1).id;
          setEvents((list) => [...[...d.events].reverse(), ...list].slice(0, FEED_SIZE));
        }
      } catch (err) {
        if (alive) setError(err.message);
      }
      if (alive) timer = setTimeout(load, REFRESH_MS);
    };
    load();
    return () => { alive = false; clearTimeout(timer); };
  }, []);

  const rates = useMemo(() => {
    if (!m?.series) return { msgs: [], bytes: [] };
    return { msgs: perSecond(m.series.t, m.series.messages), bytes: perSecond(m.series.t, m.series.bytes) };
  }, [m]);

  const serverLabel = API_URL.replace(/^https?:\/\//, "");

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
            <section className="map-card">
              <div className="map-head">
                <div>
                  <h2 className="map-title">
                    {m.active_connections} open connection{m.active_connections === 1 ? "" : "s"}
                  </h2>
                  <p className="map-sub">
                    {m.online_users} {m.online_users === 1 ? "person" : "people"} online, up for {formatDuration(m.uptime_seconds)},
                    peak {m.connections_peak} at once
                  </p>
                </div>
              </div>
              <NetworkMap connections={m.connections} names={names} me={me} serverLabel={serverLabel} reducedMotion={reducedMotion} />
            </section>

            <div className={`charts ${entrance}`}>
              <Chart label="Messages per second" value={m.messages_per_second?.toFixed(2)} values={rates.msgs} tick={updatedAt} />
              <Chart label="Data per second" value={`${formatBytes(m.bytes_per_second)}/s`} values={rates.bytes} tick={updatedAt} />
              <figure className="chart chart-wide">
                <figcaption>
                  <span className="chart-label">Open connections by protocol</span>
                  <span className="chart-value">{m.active_connections}</span>
                </figcaption>
                <StackedArea series={m.series.connections} />
                <span className="chart-range">Last {m.series.t.length} s</span>
              </figure>
            </div>

            <section>
              <h2 className="group-title">Connections</h2>
              <div className="group table-wrap">
                <table className="conn-table">
                  <thead>
                    <tr><th>Who</th><th>Protocol</th><th>From</th><th>For</th><th className="num">In</th><th className="num">Out</th></tr>
                  </thead>
                  <tbody>
                    {m.connections.map((c) => (
                      <tr key={c.id} className={c.user_id === me ? "is-me" : ""}>
                        <td>{c.user_id === me ? "You" : names[c.user_id] ?? `User ${c.user_id}`}</td>
                        <td><span className={`proto-pill is-${c.protocol}`}>{PROTOCOL_NAMES[c.protocol]}</span></td>
                        <td className="peer">{c.peer}</td>
                        <td>{formatDuration(c.connected_for)}</td>
                        <td className="num">{c.frames_in} <small>{formatBytes(c.bytes_in)}</small></td>
                        <td className="num">{c.frames_out} <small>{formatBytes(c.bytes_out)}</small></td>
                      </tr>
                    ))}
                    {!m.connections.length && <tr><td colSpan={6} className="empty-cell">Nobody is connected.</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="group-note">In and Out count frames, with their bytes underneath.</p>
            </section>

            <div className={`metrics-columns ${entrance}`}>
              <section>
                <h2 className="group-title">Live feed</h2>
                <div className="group feed-wrap">
                  <EventFeed events={events} names={names} groups={groups} />
                </div>
              </section>

              <section>
                <h2 className="group-title">Time to save a message</h2>
                <div className="group">
                  <table className="mini-table">
                    <thead><tr><th>Protocol</th><th className="num">Median</th><th className="num">95%</th><th className="num">Saved</th></tr></thead>
                    <tbody>
                      {PROTOCOLS.map((p) => {
                        const t = m.timings.save_ms[p];
                        return (
                          <tr key={p}>
                            <td><span className={`proto-pill is-${p}`}>{PROTOCOL_NAMES[p]}</span></td>
                            <td className="num">{t ? `${t.p50} ms` : "–"}</td>
                            <td className="num">{t ? `${t.p95} ms` : "–"}</td>
                            <td className="num">{t?.n ?? 0}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                  <Row label="Fan-out to members (median)" value={m.timings.fanout_ms ? `${m.timings.fanout_ms.p50} ms` : "–"} />
                </div>
                <p className="group-note">
                  From the frame arriving to the database commit. The fan-out to every member&apos;s
                  phones only starts after the commit, so a message is never announced before it is safe.
                </p>
              </section>
            </div>

            <section>
              <h2 className="group-title">Traffic by protocol since the server started</h2>
              <div className="group table-wrap">
                <table className="conn-table">
                  <thead>
                    <tr><th>Protocol</th><th className="num">Open</th><th className="num">Messages in</th><th className="num">Frames in / out</th><th className="num">Data in / out</th></tr>
                  </thead>
                  <tbody>
                    {PROTOCOLS.map((p) => {
                      const s = m.by_protocol[p];
                      return (
                        <tr key={p}>
                          <td><span className={`proto-pill is-${p}`}>{PROTOCOL_NAMES[p]}</span></td>
                          <td className="num">{s.active}</td>
                          <td className="num">{s.messages_in}</td>
                          <td className="num">{s.frames_in} / {s.frames_out}</td>
                          <td className="num">{formatBytes(s.bytes_in)} / {formatBytes(s.bytes_out)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="group-note">
                Totals: {m.messages_in} messages received, {m.messages_out} delivered (one per receiving
                connection), {m.typing_in} typing signals, {m.reads_in} read receipts. SSE&apos;s data in
                includes the HTTP headers of every POST.
              </p>
            </section>

            <div className="metrics-columns">
              {m.webrtc && <AppUdpPanel w={m.webrtc} />}
              <GatewayPanel gateway={m.gateway} />
              <EncryptionPanel m={m} />
            </div>
          </>
        )}

        <ThisPhone />
      </div>
    </div>
  );
}

function EncryptionPanel({ m }) {
  const plainCount = m.messages_in - m.encrypted_in;
  const share = m.messages_in ? Math.round((m.encrypted_in / m.messages_in) * 100) : 0;
  return (
    <section>
      <h2 className="group-title">End-to-end encryption, as the server sees it</h2>
      <div className="group">
        <div className="group-row stack">
          <div className="share-head">
            <span>Encrypted messages</span>
            <span className="value is-strong">{m.encrypted_in} of {m.messages_in} ({share}%)</span>
          </div>
          <span className="share-track"><span className="share-bar" style={{ transform: `scaleX(${share / 100})` }} /></span>
        </div>
        <Row label="Average encrypted content" value={m.encrypted_in ? formatBytes(m.encrypted_bytes / m.encrypted_in) : "–"} />
        <Row label="Average plain content" value={plainCount ? formatBytes(m.plain_bytes / plainCount) : "–"} />
      </div>
      <p className="group-note">The server can count and measure encrypted messages, but it never has the key to read them.</p>
    </section>
  );
}

// The app's UDP option, and the switch that loses packets on purpose.
function AppUdpPanel({ w }) {
  const [error, setError] = useState("");
  const options = [0, 0.1, 0.3].map((rate) => ({ value: String(rate), label: rate ? `Lose ${rate * 100}%` : "No loss" }));
  const pick = (value) => {
    setError("");
    setSimulatedLoss(Number(value)).catch((err) => setError(err.message));
  };
  return (
    <section>
      <h2 className="group-title">UDP from the app (WebRTC)</h2>
      <div className="group">
        <Row label="Server ready for UDP" value={w.available ? "Yes" : "No: run pip install aiortc"} strong />
        <Row label="Phones connected over UDP" value={w.peers} />
        <div className="group-row stack loss-control">
          <span>Lose packets on purpose</span>
          <Segmented label="Simulated packet loss" options={options} value={String(w.simulated_loss)} onChange={pick} />
        </div>
        <Row label="Dropped on purpose: to phones / from phones" value={`${w.dropped_out} / ${w.dropped_in}`} />
      </div>
      {error && <p className="group-note error-text">{error}</p>}
      <p className="group-note">
        For the demo: pick 30%, send messages from a phone set to UDP, and every message still
        arrives exactly once. Set it back to No loss afterwards.
      </p>
    </section>
  );
}

function GatewayPanel({ gateway: g }) {
  return (
    <section>
      <h2 className="group-title">Raw TCP and UDP ports</h2>
      <div className="group">
        <Row label="Listening on" value={g.enabled ? `TCP ${g.port} and UDP ${g.port}` : g.error ? "Couldn't open" : "Off"} strong />
        {g.enabled && (
          <>
            <Row label="UDP clients" value={g.udp_sessions} />
            <Row label="UDP datagrams received" value={g.udp_datagrams_in} />
            <Row label="Rejected: not logged in / not JSON" value={`${g.udp_unauthenticated} / ${g.udp_invalid}`} />
            <Row label="UDP clients dropped for silence" value={g.udp_expired} />
          </>
        )}
      </div>
      <p className="group-note">
        For the UDP vs TCP comparison: run <code>python tools/relay_cli.py bench</code> on another
        laptop on the same Wi-Fi.
      </p>
    </section>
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
      <span className="chart-range">Last {values.length} s</span>
    </figure>
  );
}

export function Row({ label, value, strong }) {
  return (
    <div className="group-row">
      <span>{label}</span>
      <span className={`value${strong ? " is-strong" : ""}`}>{value ?? "–"}</span>
    </div>
  );
}

function LiveIndicator({ updatedAt, error }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const stale = !updatedAt || Date.now() - updatedAt > REFRESH_MS * 4;
  return (
    <span className={`live${error || stale ? " is-stale" : ""}`}>
      <span className="live-dot" key={updatedAt} />
      {error ? "No data" : stale ? "Waiting" : "Live"}
    </span>
  );
}
