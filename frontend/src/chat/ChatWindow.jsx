// One conversation: header, messages, composer.
// Messages come only from useChat() (live + synced); older pages come over REST on scroll-up.
// Owner: Maryam
import { useCallback, useEffect, useMemo } from "react";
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
  const { loadGroup, describe, groups, users } = chats;

  const info = useMemo(
    () => describe(groups[groupId] ?? { id: groupId, name: "", isDirect: false, members: null, memberIds: null }),
    [describe, groups, groupId],
  );
  const messages = chat.messagesByGroup[groupId] ?? [];
  const isGroup = !info.isDirect && info.peerId == null;

  // Members (names, read positions) when the chat opens.
  useEffect(() => { loadGroup(groupId).catch(() => {}); }, [groupId, loadGroup]);

  // The server does not push read receipts, so refresh the members' read positions when
  // something suggests they changed: they wrote to us, or we came back to this tab.
  const lastIncoming = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].sender_id !== chat.me) return messages[i].message_id;
    return null;
  }, [messages, chat.me]);
  useEffect(() => {
    if (lastIncoming == null) return undefined;
    // Wait a moment so a burst of messages costs one request, not one each.
    const t = setTimeout(() => loadGroup(groupId, { force: true }).catch(() => {}), 800);
    return () => clearTimeout(t);
  }, [lastIncoming, groupId, loadGroup]);
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && loadGroup(groupId, { force: true }).catch(() => {});
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [groupId, loadGroup]);

  const send = useCallback((text) => chat.send(groupId, text), [chat, groupId]);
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
    <section className="chat" aria-label={`Chat with ${info.title}`}>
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

      <Composer groupId={groupId} onSend={send} />

      {infoOpen && <GroupInfo chat={info} onClose={closeInfo} />}
    </section>
  );
}
