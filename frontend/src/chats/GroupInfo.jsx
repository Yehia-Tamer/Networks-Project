
// Who is in a chat. Groups: add and remove people, leave. Direct chats: the other person.
// Owner: Gelan
import { useEffect, useMemo, useState } from "react";
import { useGo } from "../motion/viewTransition";
import { LogOut, Search, UserPlus, X } from "lucide-react";
import { useChat } from "../realtime/useChat";
import Avatar from "../ui/Avatar";
import { displayName, formatLastSeen, groupColorId } from "../ui/format";
import { useChats } from "./ChatsContext";
import PersonRow from "./PersonRow";
import { useUserSearch } from "./useUserSearch";
import { useEntrance } from "../motion/hooks";
import "./chats.css";

export default function GroupInfo({ chat, onClose }) {
  const { me, onlineUserIds } = useChat();
  const { users, loadGroup, addMember, removeMember, groupsApiMissing } = useChats();
  const go = useGo();

  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState("");
  const entrance = useEntrance(900);

  useEffect(() => {
    loadGroup(chat.id, { force: true }).catch(() => {});
  }, [chat.id, loadGroup]);

  const isGroup = !chat.isDirect && chat.peerId == null;

  const members = useMemo(() => {
    const list = chat.members ??
      (chat.memberIds ?? []).map((id) => users[id] ?? { user_id: id });

    return [...list].sort((a, b) =>
      (b.user_id === me) - (a.user_id === me) ||
      Number(onlineUserIds.has(b.user_id)) - Number(onlineUserIds.has(a.user_id)) ||
      displayName(a).localeCompare(displayName(b))
    );
  }, [chat.members, chat.memberIds, users, me, onlineUserIds]);

  const onlineCount = members.filter((m) => onlineUserIds.has(m.user_id)).length;

  async function run(userId, fn) {
    setBusy(userId);
    setError("");

    try {
      await fn();
    } catch (err) {
      setError(err.message || "Something went wrong.");
    } finally {
      setBusy(null);
      setConfirming(null);
    }
  }

  const remove = (userId) =>
    run(userId, () => removeMember(chat.id, userId));

  const add = (userId) =>
    run(userId, async () => {
      await addMember(chat.id, userId);
      setAdding(false);
    });

  const leave = () =>
    run(me, async () => {
      await removeMember(chat.id, me);
      go("/", { replace: true });
    });

  const peer = chat.peer
    ? { ...chat.peer, ...users[chat.peerId] }
    : users[chat.peerId];

  return (
    <aside className="info-panel" aria-label="Chat info">
      <header className="pane-header">
        <button
          type="button"
          className="icon-btn"
          onClick={onClose}
          aria-label="Close info"
        >
          <X size={22} />
        </button>
        <h2 className="pane-title">
          {isGroup ? "Group info" : "Contact info"}
        </h2>
      </header>

      <div className="pane-body is-grouped">
        <div className="info-hero">
          <Avatar
            name={chat.title}
            colorId={chat.peerId ?? groupColorId(chat.id)}
            group={isGroup}
            size={88}
            online={!isGroup && onlineUserIds.has(chat.peerId)}
            ring="var(--wall)"
          />

          <h3 className="info-name">{chat.title}</h3>

          <p className="info-sub">
            {isGroup
              ? `${members.length} members${onlineCount ? `, ${onlineCount} online` : ""}`
              : onlineUserIds.has(chat.peerId)
                ? "online"
                : formatLastSeen(peer?.last_seen_at) || `@${peer?.username ?? ""}`}
          </p>

          {chat.description && (
            <p className="info-desc">{chat.description}</p>
          )}
        </div>

        {!isGroup && peer && (
          <div className="group">
            <div className="group-row">
              <span>Username</span>
              <span className="value">@{peer.username}</span>
            </div>

            {peer.email && (
              <div className="group-row">
                <span>Email</span>
                <span className="value">{peer.email}</span>
              </div>
            )}
          </div>
        )}

        {isGroup && (
          <>
            <h4 className="group-title">Members</h4>

            <div className={`group members ${entrance}`}>
              {!groupsApiMissing && (
                <button
                  type="button"
                  className="row action-row"
                  onClick={() => setAdding((v) => !v)}
                  aria-expanded={adding}
                >
                  <span className="action-icon">
                    <UserPlus size={19} />
                  </span>
                  <span className="row-main">
                    <span className="row-title">Add people</span>
                  </span>
                </button>
              )}

              {adding && (
                <AddPeople
                  exclude={members.map((m) => m.user_id)}
                  onPick={add}
                  busyId={busy}
                />
              )}

              {members.map((m) => (
                <PersonRow
                  key={m.user_id}
                  person={{ ...users[m.user_id], ...m }}
                  trailing={
                    m.user_id !== me && !groupsApiMissing ? (
                      confirming === m.user_id ? (
                        <button
                          type="button"
                          className="remove-btn is-confirm"
                          onClick={() => remove(m.user_id)}
                          disabled={busy != null}
                        >
                          {busy === m.user_id
                            ? <span className="spinner" />
                            : "Remove"}
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="icon-btn remove-btn"
                          aria-label={`Remove ${displayName(m)}`}
                          onClick={() => setConfirming(m.user_id)}
                          disabled={busy != null}
                        >
                          <X size={18} />
                        </button>
                      )
                    ) : null
                  }
                />
              ))}
            </div>

            {error && (
              <p className="group-note error-text" role="alert">{error}</p>
            )}

            {!groupsApiMissing && (
              <div className="group danger-group">
                <button
                  type="button"
                  className="group-row danger"
                  onClick={leave}
                  disabled={busy != null}
                >
                  <span>Leave group</span>
                  {busy === me
                    ? <span className="spinner" />
                    : <LogOut size={18} />}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

function AddPeople({ exclude, onPick, busyId }) {
  const { me } = useChat();
  const [text, setText] = useState("");
  const { results, loading, error } = useUserSearch(text, me);

  const candidates = results.filter(
    (u) => !exclude.includes(u.user_id)
  );

  return (
    <div className="add-people">
      <label className="search">
        <Search size={17} />
        <span className="sr-only">Search people to add</span>
        <input
          className="input"
          placeholder="Search people to add"
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoFocus
          autoCapitalize="none"
          autoCorrect="off"
        />
      </label>

      {error && <p className="list-note is-error">{error}</p>}

      {loading && !results.length && (
        <p className="list-note"><span className="spinner" /></p>
      )}

      {candidates.map((p) => (
        <PersonRow
          key={p.user_id}
          person={p}
          onClick={() => onPick(p.user_id)}
          disabled={busyId != null}
          trailing={
            busyId === p.user_id
              ? <span className="spinner" />
              : <UserPlus size={18} className="muted" />
          }
        />
      ))}

      {!loading && !error && !candidates.length && (
        <p className="list-note">
          {results.length
            ? "Everyone you searched for is already here."
            : text.trim()
              ? "Nobody found."
              : "Nobody else has an account yet."}
        </p>
      )}
    </div>
  );
}
