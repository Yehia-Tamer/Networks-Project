// The scrolling list of messages: day separators, "unread" divider, clusters (consecutive
// messages from one person share one tail and one name), load older on scroll up, and a
// jump-to-latest button. Marks messages read while the newest one is on screen.
// Owner: Maryam
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { useChat } from "../realtime/useChat";
import { useChats } from "../chats/ChatsContext";
import { dayKey, formatDayLabel } from "../ui/format";
import MessageBubble from "./MessageBubble";

const CLUSTER_GAP_MS = 5 * 60 * 1000;   // same sender within 5 minutes = one cluster
const NEAR_BOTTOM_PX = 80;
const LOAD_OLDER_PX = 240;

const keyOf = (m) => `${m.sender_id}:${m.client_msg_id}`;
const timeOf = (m) => m.time_sent ?? m.sent_at;

export default function MessageList({ groupId, messages, isGroup, peerName, onSend }) {
  const chat = useChat();
  const { users, ensureUser } = useChats();
  const { me, markRead, loadOlder, historyEnd, retry, discard } = chat;
  const scroller = useRef(null);
  const [atBottom, setAtBottom] = useState(true);
  const [unseen, setUnseen] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderError, setOlderError] = useState("");

  // Where "Unread messages" goes: fixed when the chat opens, so it doesn't jump around.
  const [unreadFrom] = useState(() => chat.readUpTo[groupId] ?? null);
  const firstUnreadKey = useMemo(() => {
    if (unreadFrom == null) return null;
    const m = messages.find((x) => x.message_id > unreadFrom && x.sender_id !== me);
    return m ? keyOf(m) : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [unreadFrom]);

  // Messages that appear after the first render animate in; history and the first paint don't.
  // Walking back from the newest, every message not seen before is new; history pages are
  // added at the top, so they stop the walk and never animate.
  const seen = useRef(null);
  if (seen.current === null) seen.current = new Set(messages.map(keyOf));
  const freshKeys = useMemo(() => {
    const fresh = new Set();
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const k = keyOf(messages[i]);
      if (seen.current.has(k)) break;
      fresh.add(k);
    }
    return fresh;
  }, [messages]);

  // ---- the items to draw ----
  const items = useMemo(() => {
    const out = [];
    let prevDay = null;
    messages.forEach((m, i) => {
      const day = dayKey(timeOf(m));
      if (day !== prevDay) {
        out.push({ type: "day", key: `day-${day}-${i}`, label: formatDayLabel(timeOf(m)) });
        prevDay = day;
      }
      const k = keyOf(m);
      if (k === firstUnreadKey) out.push({ type: "unread", key: "unread" });
      const prev = messages[i - 1];
      const next = messages[i + 1];
      const close = (a, b) => a && b && a.sender_id === b.sender_id
        && dayKey(timeOf(a)) === dayKey(timeOf(b))
        && Math.abs(new Date(timeOf(b)) - new Date(timeOf(a))) < CLUSTER_GAP_MS;
      out.push({
        type: "msg",
        key: k,
        m,
        first: !close(prev, m) || keyOf(m) === firstUnreadKey,
        last: !close(m, next) || (next && keyOf(next) === firstUnreadKey),
      });
    });
    return out;
  }, [messages, firstUnreadKey]);

  // Names for senders we have not met yet (group chats).
  useEffect(() => {
    if (!isGroup) return;
    for (const id of new Set(messages.map((m) => m.sender_id))) if (!users[id]) ensureUser(id);
  }, [isGroup, messages, users, ensureUser]);

  // ---- scrolling ----

  // "Stuck" to the newest message: fonts, emoji and the keyboard change heights after the
  // first paint, so keep the bottom in view whenever the content or the viewport resizes.
  const stuck = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => {
      if (stuck.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const scrollToBottom = useCallback((smooth) => {
    const el = scroller.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
  }, []);

  // First paint: jump to the unread divider if there is one, else to the newest message.
  useLayoutEffect(() => {
    const el = scroller.current;
    const divider = el?.querySelector(".unread-divider");
    if (divider && divider.offsetTop > el.clientHeight * 0.7) {
      el.scrollTop = divider.offsetTop - el.clientHeight * 0.3;
      stuck.current = false;
    } else {
      scrollToBottom(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep the reading position when older messages are added on top.
  const anchor = useRef(null);
  const firstKey = messages.length ? keyOf(messages[0]) : null;
  const lastKey = messages.length ? keyOf(messages.at(-1)) : null;
  const prevEdges = useRef({ firstKey, lastKey, count: messages.length });

  useLayoutEffect(() => {
    const el = scroller.current;
    const prev = prevEdges.current;
    prevEdges.current = { firstKey, lastKey, count: messages.length };
    if (!el) return;

    if (anchor.current && prev.firstKey !== firstKey) {
      el.scrollTop = el.scrollHeight - anchor.current.height + anchor.current.top;
      anchor.current = null;
      return;
    }
    if (prev.lastKey !== lastKey && messages.length > prev.count) {
      const newest = messages.at(-1);
      // My own message, or I was already at the bottom: follow it. Otherwise count it.
      if (newest.sender_id === me || atBottom) { stuck.current = true; scrollToBottom(true); }
      else setUnseen((n) => n + 1);
    }
  }, [firstKey, lastKey, messages, me, atBottom, scrollToBottom]);

  useEffect(() => {
    for (const m of messages) seen.current.add(keyOf(m));
  }, [messages]);

  const fetchOlder = useCallback(async () => {
    const el = scroller.current;
    if (!el || loadingOlder || historyEnd[groupId]) return;
    setLoadingOlder(true);
    setOlderError("");
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    try {
      const n = await loadOlder(groupId);
      if (!n) anchor.current = null;
    } catch (err) {
      anchor.current = null;
      // A crash on the server comes back without CORS headers, so the browser reports it as
      // "unreachable" (status 0) even though the live connection is fine.
      // 403 = removed from the chat: the notice under the messages already says so.
      setOlderError(err.status === 403 ? "" : "Couldn't load older messages.");
    } finally {
      setLoadingOlder(false);
    }
  }, [loadingOlder, historyEnd, groupId, loadOlder]);

  // A chat this phone has (almost) never seen: fetch its recent history right away.
  useEffect(() => {
    if (messages.length < 20 && !historyEnd[groupId]) fetchOlder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupId]);

  function onScroll() {
    const el = scroller.current;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    stuck.current = bottom;
    if (bottom !== atBottom) setAtBottom(bottom);
    if (bottom && unseen) setUnseen(0);
    if (el.scrollTop < LOAD_OLDER_PX) fetchOlder();
  }

  // ---- read receipts: newest message on screen + app visible = read ----
  const newestId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].message_id != null) return messages[i].message_id;
    return null;
  }, [messages]);
  useEffect(() => {
    const mark = () => {
      if (atBottom && newestId != null && document.visibilityState === "visible") markRead(groupId, newestId);
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [atBottom, newestId, groupId, markRead]);

  return (
    <div className="messages-wrap">
      <div className="messages" ref={scroller} onScroll={onScroll} role="log" aria-live="polite" aria-relevant="additions">
        <div className="messages-inner">
          {loadingOlder && <div className="older-status"><span className="spinner" /></div>}
          {olderError && <div className="older-status is-error">{olderError}</div>}
          {historyEnd[groupId] && messages.length > 0 && <div className="history-start">This is the start of the conversation</div>}

          {!messages.length && !loadingOlder && (
            <div className="chat-empty">
              <p>No messages here yet.</p>
              <button type="button" className="btn btn-you" onClick={() => onSend("👋")}>
                Wave{peerName ? ` at ${peerName}` : ""} <span className="wave" aria-hidden="true">👋</span>
              </button>
            </div>
          )}

          {items.map((item) => {
            if (item.type === "day") return <div key={item.key} className="day-sep"><span>{item.label}</span></div>;
            if (item.type === "unread") return <div key="unread" className="unread-divider"><span>Unread messages</span></div>;
            const { m } = item;
            return (
              <MessageBubble
                key={item.key}
                message={m}
                mine={m.sender_id === me}
                sender={users[m.sender_id]}
                showName={isGroup && item.first && m.sender_id !== me}
                showAvatar={isGroup && item.last && m.sender_id !== me}
                indent={isGroup && m.sender_id !== me}
                first={item.first}
                last={item.last}
                fresh={freshKeys.has(item.key)}
                onRetry={retry}
                onDiscard={discard}
              />
            );
          })}
        </div>
      </div>

      <button
        type="button"
        className={`jump${atBottom ? "" : " is-visible"}`}
        onClick={() => { stuck.current = true; scrollToBottom(true); setUnseen(0); }}
        aria-label="Jump to latest message"
        tabIndex={atBottom ? -1 : 0}
      >
        <ChevronDown size={22} />
        {unseen > 0 && <span className="badge">{unseen}</span>}
      </button>
    </div>
  );
}
