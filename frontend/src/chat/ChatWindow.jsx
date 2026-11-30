// One conversation: header, messages, composer.
// Messages come only from useChat() (live + synced); older pages come over REST on scroll-up.
// Owner: Maryam
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import BackButton from "../motion/BackButton";
import { useBack, useGo } from "../motion/viewTransition";
import { useChat } from "../realtime/useChat";
import { useChats } from "../chats/ChatsContext";
import GroupInfo from "../chats/GroupInfo";
import Avatar from "../ui/Avatar";
import { firstName, formatLastSeen, groupColorId } from "../ui/format";
import { useIsWide } from "../ui/hooks";
import Composer from "./Composer";
import MessageList from "./MessageList";
import "./chat.css";

export default function ChatWindow({ groupId, infoOpen }) {
  const chat = useChat();
  const chats = useChats();
  const go = useGo();
  const wide = useIsWide();
  const { loadGroup, describe, groups, users, ensureUser, refresh, groupsApiMissing } = chats;
  // Removed from this chat (403), or it no longer exists (404): close the composer.
  const [gone, setGone] = useState(false);
  const reload = useCallback((opts) => loadGroup(groupId, opts).catch((err) => {
    if (err.status === 403 || (err.status === 404 && !groupsApiMissing)) {
      setGone(true);
      refresh(); // and take it off the chat list
    }
  }), [groupId, loadGroup, refresh, groupsApiMissing]);

  const described = useMemo(
    () => describe(groups[groupId] ?? { id: groupId, name: "", isDirect: false, members: null, memberIds: null }),
    [describe, groups, groupId],
  );
  // After being removed, the chat leaves the list; keep showing what it was (name, group or not).
  const lastKnown = useRef(described);
  if (groups[groupId]) lastKnown.current = described;
  const info = groups[groupId] ? described : lastKnown.current;
  const messages = chat.messagesByGroup[groupId] ?? [];
  const isGroup = !info.isDirect && info.peerId == null;

  // Members (names, read positions) when the chat opens.
  useEffect(() => { reload(); }, [reload]);

  // Direct chat: the other person's full profile (GET /users/{id}) for "last seen". Fetched
  // again when they go offline, since that is when the server updates last_seen_at.
  const peerOnline = info.peerId != null && chat.onlineUserIds.has(info.peerId);
  useEffect(() => {
    if (info.peerId != null && !peerOnline) ensureUser(info.peerId, { force: true });
  }, [info.peerId, peerOnline, ensureUser]);

  // The server does not push read receipts, so refresh the members' read positions when
  // something suggests they changed: they wrote to us, or we came back to this tab.
  const lastIncoming = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].sender_id !== chat.me) return messages[i].message_id;
    return null;
  }, [messages, chat.me]);
  useEffect(() => {
    if (lastIncoming == null) return undefined;
    // Wait a moment so a burst of messages costs one request, not one each.
    const t = setTimeout(() => reload({ force: true }), 800);
    return () => clearTimeout(t);
  }, [lastIncoming, reload]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && reload({ force: true });
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  const send = useCallback((text) => chat.send(groupId, text), [chat, groupId]);
  const refused = messages.some((m) => m.state === "failed" && m.permanent && m.sender_id === chat.me);
  useEffect(() => { if (refused) reload({ force: true }); }, [refused, reload]);
  const openInfo = () => go(`/chat/${groupId}/info`);
  const closeInfo = useBack(`/chat/${groupId}`);

  // Subtitle under the name: link status first (it explains why nothing arrives), then presence.
  let subtitle;
  let subtitleClass = "";
  if (chat.status !== "online") {
    subtitle = chat.status === "connecting" ? "Connecting…" : "Offline, retrying…";
    subtitleClass = "is-waiting";
  } else if (isGroup) {
    const ids = info.memberIds ?? info.otherIds;
    const online = ids.filter((id) => id !== chat.me && chat.onlineUserIds.has(id));
    subtitle = online.length
      ? `${online.map((id) => firstName(users[id])).join(", ")} online`
      : `${ids.length || "–"} members`;
  } else if (info.peerId != null && chat.onlineUserIds.has(info.peerId)) {
    subtitle = "online";
    subtitleClass = "is-online";
  } else {
    const peer = users[info.peerId] ?? info.peer;
    subtitle = formatLastSeen(peer?.last_seen_at) || (peer?.username ? `@${peer.username}` : "");
  }

  return (
    <section className={`chat${infoOpen ? " has-info" : ""}`} aria-label={`Chat with ${info.title}`}>
      <header className="chat-header">
        {!wide && <BackButton fallback="/" label="Back to chats" />}
        <button type="button" className="chat-heading" onClick={openInfo} aria-label={`${info.title}, open info`}>
          <Avatar name={info.title} colorId={info.peerId ?? groupColorId(groupId)} group={isGroup} size={40}
            online={!isGroup && chat.onlineUserIds.has(info.peerId)} />
          <span className="chat-heading-text">
            <span className="chat-name">{info.title}</span>
            <span className={`chat-sub ${subtitleClass}`} key={subtitle}>
              {chat.status === "connecting" && <span className="spinner" style={{ "--size": "10px" }} />}
              {subtitle}
            </span>
          </span>
        </button>
      </header>

      <MessageList
        key={groupId}
        groupId={groupId}
        messages={messages}
        isGroup={isGroup}
        peerName={info.peer ? firstName(info.peer) : null}
        onSend={send}
      />

      {gone ? (
        <div className="chat-gone" role="status">
          {isGroup ? "You're no longer a member of this group." : "This chat isn't available anymore."}
        </div>
      ) : (
        <Composer groupId={groupId} onSend={send} />
      )}

      {infoOpen && <GroupInfo chat={info} onClose={closeInfo} />}
    </section>
  );
}
