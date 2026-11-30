import { Check } from "lucide-react";
import { useChat } from "../realtime/useChat";
import Avatar from "../ui/Avatar";
import { displayName, formatLastSeen } from "../ui/format";

// A person in a list (new chat, new group, members). `selected` turns it into a checkbox row.
export default function PersonRow({ person, onClick, selected, trailing, sub, disabled }) {
  const { onlineUserIds, me } = useChat();
  const online = onlineUserIds.has(person.user_id);
  const subtitle = sub ?? (person.user_id === me
    ? "You"
    : online ? "online" : person.username ? `@${person.username}` : formatLastSeen(person.last_seen_at));

  const content = (
    <>
      <Avatar name={displayName(person)} colorId={person.user_id} size={44} online={online} />
      <span className="row-main">
        <span className="row-title">{displayName(person)}</span>
        <span className={`row-sub${online && !sub ? " is-online" : ""}`}>{subtitle}</span>
      </span>
      {selected !== undefined && (
        <span className={`check${selected ? " is-on" : ""}`} aria-hidden="true">
          {selected && <Check size={14} strokeWidth={3.25} />}
        </span>
      )}
      {trailing}
    </>
  );

  if (!onClick) return <div className="row">{content}</div>;
  return (
    <button type="button" className="row" onClick={onClick} disabled={disabled}
      aria-pressed={selected !== undefined ? selected : undefined}>
      {content}
    </button>
  );
}
