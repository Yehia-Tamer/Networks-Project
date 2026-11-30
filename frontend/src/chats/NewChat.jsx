// Find someone and open a 1-to-1 chat (POST /groups/direct/{user_id}).
// Owner: Gelan
import { useState } from "react";
import TLink from "../motion/TLink";
import BackButton from "../motion/BackButton";
import { useGo } from "../motion/viewTransition";
import { Search, Users } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { useChats } from "./ChatsContext";
import PersonRow from "./PersonRow";
import { useUserSearch } from "./useUserSearch";
import { useEntrance } from "../motion/hooks";
import "./chats.css";

export default function NewChat() {
  const { user } = useAuth();
  const { openDirect } = useChats();
  const go = useGo();
  const [text, setText] = useState("");
  const { results, loading, error } = useUserSearch(text, user.user_id);
  const [opening, setOpening] = useState(null);
  const [openError, setOpenError] = useState("");
  const entrance = useEntrance(900); // people arrive from the server a moment after the screen

  async function start(person) {
    setOpening(person.user_id);
    setOpenError("");
    try {
      const g = await openDirect(person.user_id);
      go(`/chat/${g.id}`, { replace: true });
    } catch (err) {
      setOpenError(err.status === 404 || err.status === 405
        ? "Starting chats isn't available on this server yet."
        : err.message);
      setOpening(null);
    }
  }

  return (
    <div className="pane is-pushed">
      <header className="pane-header">
        <BackButton fallback="/" label="Back to chats" />
        <h1 className="pane-title">New chat</h1>
      </header>

      <div className="list-search">
        <label className="search">
          <Search size={17} />
          <span className="sr-only">Search people</span>
          <input className="input" placeholder="Search by name or username" value={text}
            onChange={(e) => setText(e.target.value)} autoFocus autoCapitalize="none" autoCorrect="off" />
        </label>
      </div>

      <div className="pane-body">
        <TLink to="/new/group" className="row action-row">
          <span className="action-icon"><Users size={20} /></span>
          <span className="row-main"><span className="row-title">New group</span></span>
        </TLink>

        <h2 className="section-label">{text.trim() ? "Results" : "People on this server"}</h2>
        {openError && <p className="list-note is-error">{openError}</p>}
        {error && <p className="list-note is-error">{error}</p>}
        {loading && !results.length && <p className="list-note"><span className="spinner" /></p>}
        {!loading && !error && !results.length && (
          <p className="list-note">{text.trim() ? `Nobody called "${text.trim()}".` : "Nobody else has an account yet."}</p>
        )}
        <ul className={`rows ${entrance}`} role="list">
          {results.map((p) => (
            <li key={p.user_id}>
              <PersonRow
                person={p}
                onClick={() => start(p)}
                disabled={opening != null}
                trailing={opening === p.user_id ? <span className="spinner" /> : null}
              />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
