import { memo } from "react";
import TLink from "../motion/TLink";
import { useChat } from "../realtime/useChat";
import Avatar from "../ui/Avatar";
import Ticks from "../ui/Ticks";
import { firstName, formatListTime, groupColorId } from "../ui/format";
import { useChats } from "./ChatsContext";
import { hero, markHero } from "../motion/hero";

// One line in the chat list. Owner: Gelan
function ChatRow({ chat, active, online }) {
  const { me } = useChat();
  const { users } = useChats();
  const last = chat.last;
  const mine = last && last.sender_id === me;
  const group = !chat.isDirect && chat.peerId == null;

  let prefix = "";
  if (last && !mine && group) prefix = `${firstName(users[last.sender_id])}: `;

  return (
    <TLink
      to={`/chat/${chat.id}`}
      className={`chat-row${active ? " is-active" : ""}`}
      aria-current={active ? "page" : undefined}
      data-hero={hero.chatId === chat.id ? "" : undefined}
      onClick={(e) => markHero(e.currentTarget, chat.id)}
    >
      <Avatar name={chat.title} colorId={chat.peerId ?? groupColorId(chat.id)} group={group} online={online} size={52} />
      <div className="chat-row-main">
        <div className="chat-row-top">
          <span className="chat-row-title">{chat.title}</span>
          <time className={`chat-row-time${chat.unread ? " is-unread" : ""}`}>{formatListTime(chat.lastTime)}</time>
        </div>
        <div className="chat-row-bottom">
          <span className="chat-row-preview">
            {mine && <Ticks state={last.state ?? "sent"} size={15} />}
            {last ? (
              <span className="preview-text">
                {prefix && <span className="preview-sender">{prefix}</span>}
                {last.content}
              </span>
            ) : (
              <span className="preview-text is-empty">{chat.description || "No messages yet"}</span>
            )}
          </span>
          {/* keyed by the count, so it pops again each time a new message lands */}
          {chat.unread > 0 && <span className="badge" key={chat.unread}>{chat.unread > 99 ? "99+" : chat.unread}</span>}
        </div>
      </div>
    </TLink>
  );
}

export default memo(ChatRow);
