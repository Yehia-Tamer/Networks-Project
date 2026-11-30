// One message. Mine: yellow, on the right, with delivery ticks. Theirs: on the left; in a
// group the first bubble of a cluster carries the sender's name and the last one their avatar.
// Owner: Maryam
import { memo, Fragment } from "react";
import { RotateCcw, Trash2 } from "lucide-react";
import Avatar from "../ui/Avatar";
import Ticks from "../ui/Ticks";
import { colorVars, displayName, formatClock } from "../ui/format";

// 1 to 3 emoji and nothing else: shown big, without a bubble (like iMessage and Telegram).
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}(?:️|‍|\p{Emoji_Modifier}|\p{Extended_Pictographic})*\s*){1,3}$/u;
const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,:;"')\]!?])/g;

// Turn links into <a> tags; everything else stays plain text (React escapes it, so no HTML injection).
function linkify(text) {
  const parts = text.split(URL_RE);
  return parts.map((part, i) => (i % 2 === 1
    ? <a key={i} href={part} target="_blank" rel="noreferrer noopener">{part}</a>
    : <Fragment key={i}>{part}</Fragment>));
}

function MessageBubble({ message: m, mine, sender, showName, showAvatar, indent, first, last, fresh, onRetry, onDiscard }) {
  const emojiOnly = EMOJI_ONLY.test(m.content.trim());
  const time = formatClock(m.time_sent ?? m.sent_at);
  const failed = m.state === "failed";

  const classes = [
    "msg",
    mine ? "is-mine" : "is-theirs",
    first && "is-first",
    last && "is-last",
    emojiOnly && "is-emoji",
    fresh && "is-fresh",
    indent && "is-indented",
    failed && "is-failed",
  ].filter(Boolean).join(" ");

  return (
    <div className={classes} style={showName || showAvatar ? colorVars(m.sender_id) : undefined}>
      {showAvatar && (
        <span className="msg-avatar"><Avatar name={displayName(sender)} colorId={m.sender_id} size={30} /></span>
      )}
      <div className="bubble">
        {showName && <div className="msg-sender">{displayName(sender)}</div>}
        <div className="msg-text">
          {emojiOnly ? m.content.trim() : linkify(m.content)}
          {/* Invisible spacer the width of the time, so text never runs under it. */}
          <span className="meta-spacer" aria-hidden="true">{time}{mine && <span className="tick-room" />}</span>
        </div>
        <span className="meta">
          <time dateTime={m.time_sent ?? m.sent_at}>{time}</time>
          {mine && <Ticks state={m.state} size={15} />}
        </span>
      </div>
      {failed && mine && (
        <div className="msg-failed">
          <span>{m.permanent ? m.error || "The server refused this message." : "Not sent."}</span>
          {!m.permanent && (
            <button type="button" onClick={() => onRetry(m.client_msg_id)}><RotateCcw size={14} /> Retry</button>
          )}
          <button type="button" onClick={() => onDiscard(m.client_msg_id)}><Trash2 size={14} /> Delete</button>
        </div>
      )}
    </div>
  );
}

export default memo(MessageBubble);
