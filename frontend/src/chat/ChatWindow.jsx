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
import { firstName, formatLastSeen, groupColorId, typingText } from "../ui/format";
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

  // Members (names, read positions) when the chat opens, and this chat's encryption keys, so the
  // first message doesn't wait for them.
  useEffect(() => { reload(); }, [reload]);
  const { keyring } = chat;
  useEffect(() => { keyring.prefetch(groupId); }, [keyring, groupId]);

  // Replying to a message: shown above the composer until sent or cancelled.
  const [replyTo, setReplyTo] = useState(null);
  const startReply = useCallback((m) => setReplyTo(m), []);

  // Direct chat: the other person's full profile (GET /users/{id}) for "last seen". Fetched
  // again when they go offline, since that is when the server updates last_seen_at.
  const peerOnline = info.peerId != null && chat.onlineUserIds.has(info.peerId);
  useEffect(() => {
    if (info.peerId != null && !peerOnline) ensureUser(info.peerId, { force: true });
  }, [info.peerId, peerOnline, ensureUser]);

  // Read receipts arrive live (`read` frames). Coming back to this tab after the phone slept,
  // reload the members once in case some were missed while the socket was down.
  useEffect(() => {
    const onVisible = () => document.visibilityState === "visible" && reload({ force: true });
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [reload]);

  const send = useCallback((text) => {
    chat.send(groupId, text, { replyToId: replyTo?.message_id ?? null });
    setReplyTo(null);
  }, [chat, groupId, replyTo]);
  const sendPlain = useCallback((text) => chat.send(groupId, text), [chat, groupId]);
  const onTyping = useCallback(() => chat.typing(groupId), [chat, groupId]);
  const refused = messages.some((m) => m.state === "failed" && m.permanent && m.sender_id === chat.me);
  useEffect(() => { if (refused) reload({ force: true }); }, [refused, reload]);
  const openInfo = () => go(`/chat/${groupId}/info`);
  const closeInfo = useBack(`/chat/${groupId}`);

  // Subtitle under the name: link status first (it explains why nothing arrives), then who is
  // typing, then presence.
  const typingIds = chat.typingByGroup[groupId] ?? [];
  let subtitle;
  let subtitleClass = "";
  if (chat.status !== "online") {
    subtitle = chat.status === "connecting" ? "Connecting…" : "Offline, retrying…";
    subtitleClass = "is-waiting";
  } else if (typingIds.length) {
    subtitle = `${typingText(typingIds, users, { group: isGroup })}…`;
    subtitleClass = "is-typing";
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
        onSend={sendPlain}
        onReply={startReply}
      />

      {gone ? (
        <div className="chat-gone" role="status">
          {isGroup ? "You're no longer a member of this group." : "This chat isn't available anymore."}
        </div>
      ) : (
        <Composer
          groupId={groupId}
          onSend={send}
          onTyping={onTyping}
          replyTo={replyTo}
          onCancelReply={() => setReplyTo(null)}
          users={users}
          me={chat.me}
          encrypted={chat.e2e && chat.keyring.isUnlocked()}
        />
      )}

      {infoOpen && <GroupInfo chat={info} onClose={closeInfo} />}
    </section>
  );
}
