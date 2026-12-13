// Measured on this phone: time from pressing send until the server confirms the message is
// saved, for each protocol with and without end-to-end encryption, and what encryption costs
// (time to encrypt, extra bytes). These are the numbers for the report's two comparisons.
// Owner: Eyad
import { useChat } from "../realtime/useChat";
import { PROTOCOL_LABEL } from "../ui/ConnectionBadge";

const ROWS = [
  ["ws", "WebSocket", false],
  ["ws+e2e", "WebSocket", true],
  ["sse", "SSE", false],
  ["sse+e2e", "SSE", true],
  ["rtc", "UDP", false],
  ["rtc+e2e", "UDP", true],
];

function stats(list) {
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return {
    n: list.length,
    avg: list.reduce((a, b) => a + b, 0) / list.length,
    median: sorted[Math.floor(sorted.length / 2)],
  };
}

function Row({ label, value }) {
  return (
    <div className="group-row">
      <span>{label}</span>
      <span className="value">{value ?? "–"}</span>
    </div>
  );
}

export default function ThisPhone() {
  const { protocol, rtt, status, latency, cryptoStats, resetLatency, e2e, udpStats } = useChat();
  const rows = ROWS.map(([key, name, encrypted]) => ({ key, name, encrypted, s: stats(latency[key]) }));
  const max = Math.max(...rows.map((r) => r.s?.avg ?? 0), 1);
  const enc = stats(cryptoStats.encryptMs);
  const plain = stats(cryptoStats.plainBytes);
  const wire = stats(cryptoStats.wireBytes);
  const any = rows.some((r) => r.s) || enc;

  return (
    <section className="this-phone">
      <h2 className="group-title">Measured on this phone</h2>
      <div className="group">
        <Row label="Sending over" value={`${PROTOCOL_LABEL[protocol]}, ${e2e ? "encrypted" : "plain text"}`} />
        <Row label="Round trip to the server" value={status === "online" && rtt != null ? `${rtt} ms` : "–"} />
        <div className="group-row stack">
          <span>Time until a message is saved</span>
          {rows.map(({ key, name, encrypted, s }) => (
            <div key={key} className="compare">
              <span className="compare-name">{name}<small>{encrypted ? "encrypted" : "plain"}</small></span>
              <span className="compare-track">
                <span className={`compare-bar is-${key.replace("+", "-")}`} style={{ transform: `scaleX(${s ? s.avg / max : 0})` }} />
              </span>
              <span className="compare-value">
                {s ? `${Math.round(s.avg)} ms` : "no data"}
                {s && <small>median {s.median}, {s.n} sent</small>}
              </span>
            </div>
          ))}
        </div>
        <Row label="Time to encrypt one message" value={enc ? `${(enc.avg * 1000).toFixed(0)} µs (median ${(enc.median * 1000).toFixed(0)})` : "–"} />
        <Row
          label="Size: typed text, then encrypted"
          value={plain && wire ? `${Math.round(plain.avg)} B, then ${Math.round(wire.avg)} B (+${Math.round(wire.avg - plain.avg)} B)` : "–"}
        />
      </div>

      <h2 className="group-title udp-title">What the UDP reliability layer did on this phone</h2>
      <div className="group">
        <Row label="Packets from the server that never arrived" value={Math.max(0, udpStats.lost)} />
        <Row label="Packets that arrived out of order" value={udpStats.late} />
        <Row label="Catch-ups asked for after a gap" value={udpStats.resyncs} />
        <Row label="Messages sent again (no ack in 1.5 s)" value={udpStats.resends} />
        <Row label="Catch-ups asked again (answer lost)" value={udpStats.syncRetries} />
        <Row label="Read receipts sent again" value={udpStats.readResends} />
      </div>
      <p className="group-note">
        Counted while the protocol is UDP, until you clear the measurements. With these, every
        message still arrives exactly once:
        lost ones come back through a catch-up, and resent ones are recognised by their id.
      </p>
      <p className="group-note">
        Send a few messages, change the protocol or encryption in Settings, send a few more, then compare.
        Encryption adds a fixed 12-byte nonce, a 16-byte tag and base64&apos;s third, and only
        microseconds of work.
        {any && <> <button type="button" className="link-btn" onClick={resetLatency}>Clear measurements</button></>}
      </p>
    </section>
  );
}
