// What the server just did, newest first: connects, messages saved, catch-ups, resends it
// ignored, group changes. Comes from the server's event log (GET /metrics?after_event=N), which
// never contains message text.
// Owner: Eyad
import { PROTOCOL_NAMES } from "./protocols";
import { formatBytes } from "../ui/format";

const clock = (t) => new Date(t * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

function describe(e, name, chatName) {
  const who = name(e.user_id);
  const via = PROTOCOL_NAMES[e.protocol] ?? e.protocol;
  switch (e.type) {
    case "connect":
      return `${who} connected over ${via} from ${e.peer || "?"}`;
    case "disconnect":
      return `${who} disconnected (${via}, after ${Math.round(e.seconds)} s)`;
    case "message":
      if (e.kind === "reaction") return `${who} reacted in ${chatName(e.group_id)} over ${via}, saved in ${e.save_ms} ms`;
      return `${who} sent ${formatBytes(e.bytes)} to ${chatName(e.group_id)} over ${via}${e.e2e ? ", encrypted" : ""}, saved in ${e.save_ms} ms`;
    case "duplicate":
      return `${who} resent message ${e.message_id}: already saved, so no copy was stored`;
    case "sync":
      return `Sent ${who} ${e.count} missed message${e.count === 1 ? "" : "s"} after id ${e.after_id} (catch-up)`;
    case "group":
      return `${who} changed ${chatName(e.group_id)} (${e.event})`;
    case "udp_timeout":
      return `${who}'s UDP client at ${e.peer} went silent, session dropped`;
    case "error":
      return `A ${e.frame} frame from ${who} failed on the server`;
    default:
      return e.type;
  }
}

export default function EventFeed({ events, names, groups }) {
  const name = (id) => names[id] ?? `user ${id}`;
  const chatName = (gid) => {
    const g = groups[gid];
    return g?.name ? `"${g.name}"` : `chat ${gid}`;
  };
  return (
    <ol className="feed" aria-live="off">
      {!events.length && <li className="feed-empty">Nothing yet. Send a message and watch it appear here.</li>}
      {events.map((e) => (
        <li key={e.id} className={`feed-item is-${e.type}${e.protocol ? ` via-${e.protocol}` : ""}`}>
          <time>{clock(e.t)}</time>
          <span className="feed-dot" aria-hidden="true" />
          <span className="feed-text">{describe(e, name, chatName)}</span>
        </li>
      ))}
    </ol>
  );
}
