// The small menu that opens on a message (long-press, right-click or the hover button):
// six quick reactions, Reply and Copy. It floats next to the bubble, above it when there is room.
// Owner: Maryam
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Copy, Reply } from "lucide-react";

export const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];
const MARGIN = 8;
const HEADER_ROOM = 64; // don't open on top of the chat header

// navigator.clipboard only exists on HTTPS / localhost; the phones use plain http://192.168.x.x,
// so fall back to the old select-and-copy trick there.
export function copyText(text) {
  if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:-1000px;opacity:0";
  document.body.appendChild(area);
  area.select();
  try { document.execCommand("copy"); } finally { area.remove(); }
  return Promise.resolve();
}

export default function MessageActions({ message, rect, mine, onReact, onReply, onClose }) {
  const menu = useRef(null);
  const [pos, setPos] = useState(null);
  const [copied, setCopied] = useState(false);

  useLayoutEffect(() => {
    const el = menu.current;
    if (!el || !rect) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let top = rect.top - h - MARGIN;
    let below = false;
    if (top < HEADER_ROOM) { top = rect.bottom + MARGIN; below = true; }
    top = Math.max(MARGIN, Math.min(top, window.innerHeight - h - MARGIN));
    const left = Math.max(MARGIN, Math.min(mine ? rect.right - w : rect.left, window.innerWidth - w - MARGIN));
    setPos({ top, left, below });
  }, [rect, mine]);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    menu.current?.querySelector("button")?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const pick = (emoji) => { onReact(message.message_id, emoji); onClose(); };

  return createPortal(
    <div className="actions-layer" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={menu}
        role="menu"
        aria-label="Message actions"
        className={`actions${pos ? " is-placed" : ""}${pos?.below ? " is-below" : ""}${mine ? " is-mine" : ""}`}
        style={pos ? { top: pos.top, left: pos.left } : { visibility: "hidden" }}
      >
        <div className="actions-emoji">
          {QUICK_REACTIONS.map((emoji, i) => (
            <button
              key={emoji}
              type="button"
              role="menuitem"
              className={message.myReaction === emoji ? "is-picked" : ""}
              style={{ "--i": i }}
              onClick={() => pick(emoji)}
              aria-label={message.myReaction === emoji ? `Remove ${emoji}` : `React ${emoji}`}
            >
              {emoji}
            </button>
          ))}
        </div>
        <div className="actions-list">
          <button type="button" role="menuitem" onClick={() => { onReply(message); onClose(); }}>
            <Reply size={17} /> Reply
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => copyText(message.content).then(() => { setCopied(true); setTimeout(onClose, 450); })}
          >
            <Copy size={17} /> {copied ? "Copied" : "Copy text"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
