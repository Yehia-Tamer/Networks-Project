import { useChat } from "../realtime/useChat";

export const PROTOCOL_LABEL = { ws: "WebSocket", sse: "SSE", rtc: "UDP" };

// The live link at a glance: which protocol is carrying messages and how fast the laptop answers.
export default function ConnectionBadge({ onClick }) {
  const { status, protocol, rtt } = useChat();
  const label =
    status === "online"
      ? `${PROTOCOL_LABEL[protocol]}${rtt != null ? ` ${rtt} ms` : ""}`
      : status === "connecting" ? "Connecting" : "Offline";
  return (
    <button
      type="button"
      className={`link-badge is-${status}`}
      onClick={onClick}
      title={`Live connection: ${status}, ${PROTOCOL_LABEL[protocol]}`}
    >
      {/* keyed by status: the dot (and its ripple) replays the moment the link comes back */}
      {status === "connecting"
        ? <span className="spinner" style={{ "--size": "10px" }} />
        : <span className="link-dot" key={status} />}
      <span className="link-label" key={`${status}-${protocol}`}>{label}</span>
    </button>
  );
}
