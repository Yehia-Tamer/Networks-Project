// A banner that slides down when a message arrives in a chat that is not on screen:
// who sent it, where, and the start of it. Tap to open that chat; it hides by itself after a few
// seconds. In the open chat, nothing pops up: only a quieter sound.
import { useEffect, useRef, useState } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { X } from "lucide-react";
import { useChat } from "../realtime/useChat";
import { useChats } from "../chats/ChatsContext";
import { useGo } from "../motion/viewTransition";
import Avatar from "./Avatar";
import { displayName, firstName, groupColorId, previewText } from "./format";
import { playBlip } from "./sound";

const SHOW_MS = 4500;

export default function Toaster() {
  const { lastIncoming, decodeOne, me, keyVersion } = useChat();
  const { groups, describe, users, ensureUser } = useChats();
  const { pathname } = useLocation();
  const go = useGo();
  const [toast, setToast] = useState(null); // { seq, message }
  const timer = useRef(null);
  const openId = Number(matchPath("/chat/:groupId/*", pathname)?.params.groupId);

  useEffect(() => {
    if (!lastIncoming) return;
    const { message } = lastIncoming;
    if (document.visibilityState !== "visible") return;
    if (message.group_id === openId) { playBlip({ quiet: true }); return; }
    ensureUser(message.sender_id);
    playBlip();
    navigator.vibrate?.(15);
    setToast(lastIncoming);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setToast(null), SHOW_MS);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastIncoming]);

  useEffect(() => () => clearTimeout(timer.current), []);
  // Opening that chat some other way makes the banner pointless.
  useEffect(() => { if (toast && toast.message.group_id === openId) setToast(null); }, [openId, toast]);

  if (!toast) return null;
  const m = toast.message;
  const g = groups[m.group_id];
  const chat = g ? describe(g) : null;
  const isGroup = chat ? !chat.isDirect && chat.peerId == null : false;
  const sender = users[m.sender_id];
  const title = isGroup ? `${firstName(sender)} in ${chat.title}` : displayName(sender);
  // keyVersion is read so the text updates if the key arrives while the banner is up.
  const text = keyVersion >= 0 ? previewText(decodeOne(m), me, users) : "";

  return (
    <div className="toaster" role="status" aria-live="polite">
      <div className="toast" key={toast.seq}>
        <button type="button" className="toast-main" onClick={() => { setToast(null); go(`/chat/${m.group_id}`); }}>
          <Avatar name={isGroup ? chat.title : displayName(sender)} colorId={isGroup ? groupColorId(m.group_id) : m.sender_id}
            group={isGroup} size={40} />
          <span className="toast-text">
            <span className="toast-title">{title}</span>
            <span className="toast-body">{text}</span>
          </span>
        </button>
        <button type="button" className="icon-btn toast-close" onClick={() => setToast(null)} aria-label="Dismiss">
          <X size={18} />
        </button>
      </div>
    </div>
  );
}
