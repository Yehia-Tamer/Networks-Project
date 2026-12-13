// One message. Mine: yellow, on the right, with delivery ticks. Theirs: on the left; in a
// group the first bubble of a cluster carries the sender's name and the last one their avatar.
//
// Ways to act on a message:
//   phones   long-press = reactions + reply + copy; swipe right = reply; double-tap = ❤️
//   desktop  hover shows a react button; right-click opens the same menu
// Reactions hang under the bubble as small pills; tapping one adds or takes back yours.
// Owner: Maryam
import { memo, Fragment, useRef, useState } from "react";
import { Lock, Reply, RotateCcw, SmilePlus, Trash2 } from "lucide-react";
import Avatar from "../ui/Avatar";
import Ticks from "../ui/Ticks";
import { colorVars, displayName, firstName, formatClock, previewText } from "../ui/format";

// 1 to 3 emoji and nothing else: shown big, without a bubble (like iMessage and Telegram).
const EMOJI_ONLY = /^(?:\p{Extended_Pictographic}(?:️|‍|\p{Emoji_Modifier}|\p{Extended_Pictographic})*\s*){1,3}$/u;
const URL_RE = /(https?:\/\/[^\s<]+[^\s<.,:;"')\]!?])/g;
const LONG_PRESS_MS = 420;
const SWIPE_TO_REPLY_PX = 56;
const DOUBLE_TAP_MS = 280;

// Turn links into <a> tags; everything else stays plain text (React escapes it, so no HTML injection).
function linkify(text) {
  const parts = text.split(URL_RE);
  return parts.map((part, i) => (i % 2 === 1
    ? <a key={i} href={part} target="_blank" rel="noreferrer noopener">{part}</a>
    : <Fragment key={i}>{part}</Fragment>));
}

function MessageBubble({
  message: m, mine, sender, users, me, showName, showAvatar, indent, first, last, fresh, highlighted,
  onRetry, onDiscard, onReact, onReply, onActions, onJump,
}) {
  const emojiOnly = !m.locked && !m.replyTo && EMOJI_ONLY.test(m.content.trim());
  const time = formatClock(m.time_sent ?? m.sent_at);
  const failed = m.state === "failed";
  const canAct = m.message_id != null && !m.locked;

  const bubbleRef = useRef(null);
  const gesture = useRef(null);
  const lastTap = useRef(0);
  const [dragX, setDragX] = useState(0);

  // ---- touch gestures (mouse and pen keep normal text selection) ----
  function onPointerDown(e) {
    if (e.pointerType !== "touch" || !canAct) return;
    const g = { x: e.clientX, y: e.clientY, swiping: false, done: false };
    g.timer = setTimeout(() => {
      g.done = true;
      navigator.vibrate?.(10);
      onActions(m, bubbleRef.current?.getBoundingClientRect());
    }, LONG_PRESS_MS);
    gesture.current = g;
  }
  function onPointerMove(e) {
    const g = gesture.current;
    if (!g || g.done) return;
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (Math.abs(dy) > 10 && !g.swiping) { clearTimeout(g.timer); gesture.current = null; return; }
    if (dx > 8 && Math.abs(dx) > Math.abs(dy)) {
      clearTimeout(g.timer);
      g.swiping = true;
      setDragX(Math.min(dx * 0.6, 76));
    }
  }
  function onPointerUp() {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    clearTimeout(g.timer);
    if (g.swiping) {
      if (dragX >= SWIPE_TO_REPLY_PX) { navigator.vibrate?.(8); onReply(m); }
      setDragX(0);
      return;
    }
    if (g.done) return;
    const now = Date.now();
    if (now - lastTap.current < DOUBLE_TAP_MS) { lastTap.current = 0; onReact(m.message_id, "❤️"); }
    else lastTap.current = now;
  }
  function onPointerCancel() {
    if (gesture.current) clearTimeout(gesture.current.timer);
    gesture.current = null;
    setDragX(0);
  }
  function onContextMenu(e) {
    if (!canAct || e.target.closest("a")) return;
    e.preventDefault();
    onActions(m, bubbleRef.current?.getBoundingClientRect());
  }

  const classes = [
    "msg",
    mine ? "is-mine" : "is-theirs",
    first && "is-first",
    last && "is-last",
    emojiOnly && "is-emoji",
    fresh && "is-fresh",
    indent && "is-indented",
    failed && "is-failed",
    m.reactions && "has-reactions",
    highlighted && "is-highlighted",
    dragX > 0 && "is-dragging",
  ].filter(Boolean).join(" ");

  return (
    <div
      className={classes}
      id={m.message_id != null ? `msg-${m.message_id}` : undefined}
      style={showName || showAvatar ? colorVars(m.sender_id) : undefined}
    >
      {showAvatar && (
        <span className="msg-avatar"><Avatar name={displayName(sender)} colorId={m.sender_id} size={30} /></span>
      )}
      <div className="msg-row">
        <div
          className="bubble"
          ref={bubbleRef}
          style={dragX ? { transform: `translateX(${dragX}px)` } : undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onContextMenu={onContextMenu}
        >
          {dragX > 0 && (
            <span className="swipe-hint" style={{ opacity: Math.min(dragX / SWIPE_TO_REPLY_PX, 1) }} aria-hidden="true">
              <Reply size={17} />
            </span>
          )}
          {showName && <div className="msg-sender">{displayName(sender)}</div>}
          {m.replyTo && (
            <button
              type="button"
              className="quote"
              style={colorVars(m.replyTo.sender_id ?? 0)}
              onClick={() => !m.replyTo.missing && onJump(m.replyTo.message_id)}
              disabled={m.replyTo.missing}
            >
              <span className="quote-name">
                {m.replyTo.missing ? "Earlier message" : m.replyTo.sender_id === me ? "You" : firstName(users[m.replyTo.sender_id])}
              </span>
              <span className="quote-text">
                {m.replyTo.missing ? "Scroll up to load it" : previewText(m.replyTo, me, users)}
              </span>
            </button>
          )}
          <div className={`msg-text${m.locked ? " is-locked" : ""}`}>
            {m.locked
              ? <><Lock size={13} /> {m.locked === "pending" ? "Waiting for the key to this message…" : "This message couldn't be decrypted."}</>
              : emojiOnly ? m.content.trim() : linkify(m.content)}
            {/* Invisible spacer the width of the time, so text never runs under it. */}
            <span className="meta-spacer" aria-hidden="true">{m.e2e && <span className="lock-room" />}{time}{mine && <span className="tick-room" />}</span>
          </div>
          <span className="meta">
            {m.e2e && <Lock size={10} strokeWidth={2.75} className="meta-lock" aria-label="End-to-end encrypted" />}
            <time dateTime={m.time_sent ?? m.sent_at}>{time}</time>
            {mine && <Ticks state={m.state} size={15} />}
          </span>
        </div>
        {canAct && (
          <button
            type="button"
            className="react-btn"
            aria-label="React or reply"
            onClick={(e) => onActions(m, e.currentTarget.parentElement.querySelector(".bubble")?.getBoundingClientRect())}
          >
            <SmilePlus size={17} />
          </button>
        )}
      </div>

      {m.reactions && (
        <div className="reactions">
          {m.reactions.map((r) => (
            <button
              key={r.emoji}
              type="button"
              className={`reaction${r.mine ? " is-mine" : ""}`}
              onClick={() => onReact(m.message_id, r.emoji)}
              title={r.users.map((id) => (id === me ? "You" : displayName(users[id]))).join(", ")}
              aria-label={`${r.emoji} ${r.users.length}${r.mine ? ", including you" : ""}`}
            >
              <span className="reaction-emoji" key={r.users.length}>{r.emoji}</span>
              {r.users.length > 1 && <span className="reaction-count">{r.users.length}</span>}
            </button>
          ))}
        </div>
      )}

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
