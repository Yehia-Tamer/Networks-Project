// Where messages are typed. Enter sends on a keyboard; on phones Enter is a new line and the
// button sends. Unsent drafts are kept per chat while the app is open.
// While the user types, the others see "… is typing" (useChat().typing sends it, throttled).
// Replying: a bar above the field shows which message this answers; X cancels.
// Owner: Maryam
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUp, Lock, X } from "lucide-react";
import { MAX_MESSAGE_LENGTH } from "../config";
import { colorVars, firstName, previewText } from "../ui/format";

const drafts = new Map(); // groupId -> text, survives switching chats
const MAX_ROWS_PX = 140;

export default function Composer({ groupId, onSend, onTyping, replyTo, onCancelReply, users, me, encrypted }) {
  const [text, setText] = useState(() => drafts.get(groupId) ?? "");
  const field = useRef(null);
  const touch = useRef(window.matchMedia("(pointer: coarse)").matches);

  useEffect(() => { drafts.set(groupId, text); }, [groupId, text]);

  // Grow with the text up to ~6 lines, then scroll inside.
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, MAX_ROWS_PX)}px`;
  }, [text]);

  // Desktop: focus the field when a chat opens. Phones: don't pop the keyboard uninvited.
  useEffect(() => { if (!touch.current) field.current?.focus(); }, [groupId]);
  // Picking "Reply" focuses the field, on phones too: they chose to write.
  useEffect(() => { if (replyTo) field.current?.focus(); }, [replyTo]);

  const tooLong = text.length > MAX_MESSAGE_LENGTH;
  const canSend = text.trim().length > 0 && !tooLong;

  function submit(e) {
    e?.preventDefault();
    if (!canSend) return;
    onSend(text);
    setText("");
    field.current?.focus();
  }

  function onKeyDown(e) {
    if (e.key === "Escape" && replyTo) onCancelReply();
    if (e.key === "Enter" && !e.shiftKey && !touch.current && !e.nativeEvent.isComposing) submit(e);
  }

  function onChange(e) {
    setText(e.target.value);
    if (e.target.value.trim()) onTyping();
  }

  return (
    <div className="composer-wrap">
      {replyTo && (
        <div className="reply-bar" style={colorVars(replyTo.sender_id)} key={replyTo.message_id}>
          <div className="reply-bar-text">
            <span className="quote-name">Replying to {replyTo.sender_id === me ? "yourself" : firstName(users[replyTo.sender_id])}</span>
            <span className="quote-text">{previewText(replyTo, me, users)}</span>
          </div>
          <button type="button" className="icon-btn" onClick={onCancelReply} aria-label="Cancel reply">
            <X size={18} />
          </button>
        </div>
      )}
      <form className="composer" onSubmit={submit}>
        <div className="composer-field">
          <label htmlFor={`composer-${groupId}`} className="sr-only">Message</label>
          {encrypted && <Lock size={14} className="composer-lock" aria-hidden="true" />}
          <textarea
            id={`composer-${groupId}`}
            ref={field}
            rows={1}
            value={text}
            onChange={onChange}
            onKeyDown={onKeyDown}
            placeholder={encrypted ? "Encrypted message" : "Message"}
            enterKeyHint={touch.current ? "enter" : "send"}
            className={encrypted ? "has-lock" : ""}
          />
          {text.length > MAX_MESSAGE_LENGTH - 500 && (
            <span className={`composer-count${tooLong ? " is-over" : ""}`}>{MAX_MESSAGE_LENGTH - text.length}</span>
          )}
        </div>
        <button
          type="submit"
          className={`send-btn${canSend ? " is-ready" : ""}`}
          disabled={!canSend}
          aria-label="Send message"
          // Keep the phone keyboard open when tapping send.
          onMouseDown={(e) => e.preventDefault()}
        >
          <ArrowUp size={22} strokeWidth={2.6} />
        </button>
      </form>
    </div>
  );
}
