
// Create a group chat: a name, an optional description, and who is in it (POST /groups).
// Owner: Gelan
import { useState } from "react";
import BackButton from "../motion/BackButton";
import { useGo } from "../motion/viewTransition";
import { Search, X } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import Avatar from "../ui/Avatar";
import { displayName, firstName } from "../ui/format";
import { useChats } from "./ChatsContext";
import PersonRow from "./PersonRow";
import { useUserSearch } from "./useUserSearch";
import { useEntrance } from "../motion/hooks";
import "./chats.css";

export default function CreateGroup() {
  const { user } = useAuth();
  const { createGroup } = useChats();
  const go = useGo();

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [picked, setPicked] = useState([]);
  const [text, setText] = useState("");
  const { results, loading, error: searchError } = useUserSearch(text, user.user_id);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const entrance = useEntrance(900);

  const isPicked = (id) => picked.some((p) => p.user_id === id);

  function toggle(person) {
    setPicked((prev) =>
      prev.some((p) => p.user_id === person.user_id)
        ? prev.filter((p) => p.user_id !== person.user_id)
        : [...prev, person]
    );
  }

  const ready = name.trim().length > 0 && picked.length > 0;

  async function onCreate(e) {
    e.preventDefault();
    if (!ready || busy) return;

    setBusy(true);
    setError("");

    try {
      const g = await createGroup({
        name: name.trim(),
        description: description.trim() || null,
        member_ids: picked.map((p) => p.user_id),
      });

      go(`/chat/${g.id}`, { replace: true });
    } catch (err) {
      setError(err.status === 404 || err.status === 405
        ? "Creating groups isn't available on this server yet."
        : err.message || "Couldn't create the group.");
      setBusy(false);
    }
  }

  return (
    <form className="pane is-pushed" onSubmit={onCreate}>
      <header className="pane-header">
        <BackButton fallback="/new" label="Back" />
        <h1 className="pane-title">New group</h1>
      </header>

      <div className="pane-body">
        <div className="group-form">
          <Avatar name={name || "?"} colorId={name.length} group size={56} />
          <div className="group-form-fields">
            <input
              className="input"
              placeholder="Group name"
              value={name}
              maxLength={100}
              onChange={(e) => setName(e.target.value)}
              autoFocus
            />
            <input
              className="input"
              placeholder="What's it for? (optional)"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>
        </div>

        <h2 className="section-label">
          {picked.length
            ? `${picked.length} ${picked.length === 1 ? "person" : "people"} added, plus you`
            : "Add people"}
        </h2>

        {picked.length > 0 && (
          <ul className="chips" role="list">
            {picked.map((p) => (
              <li key={p.user_id}>
                <button
                  type="button"
                  className="chip"
                  onClick={() => toggle(p)}
                  aria-label={`Remove ${displayName(p)}`}
                >
                  <Avatar name={displayName(p)} colorId={p.user_id} size={24} />
                  {firstName(p)}
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="list-search is-inline">
          <label className="search">
            <Search size={17} />
            <span className="sr-only">Search people</span>
            <input
              className="input"
              placeholder="Search people"
              value={text}
              onChange={(e) => setText(e.target.value)}
              autoCapitalize="none"
              autoCorrect="off"
            />
          </label>
        </div>

        {searchError && (
          <p className="list-note is-error">{searchError}</p>
        )}

        {loading && !results.length && (
          <p className="list-note"><span className="spinner" /></p>
        )}

        {!loading && !searchError && !results.length && (
          <p className="list-note">
            {text.trim()
              ? `Nobody called "${text.trim()}".`
              : "Nobody else has an account yet."}
          </p>
        )}

        <ul className={`rows ${entrance}`} role="list">
          {results.map((p) => (
            <li key={p.user_id}>
              <PersonRow
                person={p}
                selected={isPicked(p.user_id)}
                onClick={() => toggle(p)}
              />
            </li>
          ))}
        </ul>
      </div>

      <footer className="pane-footer">
        {error && <p className="error-text" role="alert">{error}</p>}
        <button
          type="submit"
          className="btn btn-primary btn-block"
          disabled={!ready || busy}
        >
          {busy ? <span className="spinner" /> : "Create group"}
        </button>
      </footer>
    </form>
  );
}
