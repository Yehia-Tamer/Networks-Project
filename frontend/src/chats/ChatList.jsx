// The chat list: newest conversation first, unread counts, green dots for people online.
// Owner: Gelan
import { useMemo, useState } from "react";
import TLink from "../motion/TLink";
import { useGo } from "../motion/viewTransition";
import { Search, SquarePen } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { useChat } from "../realtime/useChat";
import Avatar from "../ui/Avatar";
import ConnectionBadge from "../ui/ConnectionBadge";
import { displayName } from "../ui/format";
import ChatRow from "./ChatRow";
import { useChats } from "./ChatsContext";
import { useFlipList } from "../motion/hooks";
import UnlockForm from "../crypto/UnlockForm";
import "./chats.css";

export default function ChatList({ activeId }) {
  const { user } = useAuth();
  const { onlineUserIds, keyring, keyVersion } = useChat();
  const locked = keyVersion >= 0 && !keyring.isUnlocked();
  const { chatList, status, error, groupsApiMissing } = useChats();
  const go = useGo();
  const [query, setQuery] = useState("");

  const visibleIds = (v) => v.map((c) => c.id);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return chatList;
    return chatList.filter((c) => c.title.toLowerCase().includes(q)
      || (c.peer?.username ?? "").toLowerCase().includes(q));
  }, [chatList, query]);
  // When a chat jumps to the top, the rows glide to their new places instead of teleporting.
  const flip = useFlipList(visibleIds(visible));

  return (
    <div className="pane chat-list">
      <header className="pane-header">
        <TLink to="/settings" className="me-btn" aria-label="Settings and profile">
          <Avatar name={displayName(user)} colorId={user.user_id} size={34} />
        </TLink>
        <h1 className="pane-title list-title">Chats</h1>
        <ConnectionBadge onClick={() => go("/settings")} />
        <TLink to="/new" className="icon-btn" aria-label="New chat" title="New chat">
          <SquarePen size={21} />
        </TLink>
      </header>

      <div className="list-search">
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search chats</span>
          <input className="input" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
        </label>
      </div>

      <div className="pane-body">
        {locked && <div className="list-unlock"><UnlockForm compact /></div>}
        {groupsApiMissing && (
          <p className="list-note">
            The server doesn't have the chats API yet, so this list is built from the messages on this phone.
          </p>
        )}

        {status === "loading" && !chatList.length && <ListSkeleton />}
        {status === "error" && !chatList.length && <p className="list-note is-error">{error}</p>}

        {status !== "loading" && !chatList.length && status !== "error" && (
          <div className="list-empty">
            <p className="list-empty-title">No chats yet</p>
            <p>Start one with anyone who has an account on this server.</p>
            <TLink to="/new" className="btn btn-you">Start a chat</TLink>
          </div>
        )}

        {query && chatList.length > 0 && !visible.length && (
          <p className="list-note">No chats match "{query}".</p>
        )}

        <ul className="rows flip-rows" role="list">
          {visible.map((c) => (
            <li key={c.id} ref={flip(c.id)}>
              <ChatRow chat={c} active={String(c.id) === String(activeId)} online={c.peerId != null && onlineUserIds.has(c.peerId)} />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ListSkeleton() {
  return (
    <div className="skeleton" aria-hidden="true">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="skeleton-row" style={{ "--i": i }}>
          <span className="skeleton-avatar" />
          <span className="skeleton-lines"><span /><span /></span>
        </div>
      ))}
    </div>
  );
}
