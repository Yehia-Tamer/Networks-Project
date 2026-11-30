// Profile, the protocol switch (WebSocket vs SSE, for the comparison), theme, log out.
// Owner: Yehia
import { useNavigate } from "react-router-dom";
import TLink from "../motion/TLink";
import BackButton from "../motion/BackButton";
import { useEntrance } from "../motion/hooks";
import { withTransition } from "../motion/viewTransition";
import Segmented from "../ui/Segmented";
import { ChevronRight, Activity } from "lucide-react";
import { useAuth } from "../auth/AuthContext";
import { API_URL } from "../config";
import { useChat } from "../realtime/useChat";
import Avatar from "../ui/Avatar";
import { PROTOCOL_LABEL } from "../ui/ConnectionBadge";
import { displayName } from "../ui/format";
import { useTheme } from "../ui/theme";
import "./settings.css";

const PROTOCOL_NOTE = {
  ws: "One connection stays open and carries messages both ways.",
  sse: "Messages arrive on an open event stream; each one you send is its own HTTP request.",
};

const STATUS_TEXT = { online: "Connected", connecting: "Connecting…", offline: "Offline, retrying" };

export default function Settings() {
  const { user, logout } = useAuth();
  const { protocol, setProtocol, status, rtt, pendingCount } = useChat();
  const [theme, setTheme] = useTheme();
  const navigate = useNavigate();
  const entrance = useEntrance();
  const signOut = () => withTransition(() => { logout(); navigate("/login", { replace: true }); });

  return (
    <div className="pane is-pushed">
      <header className="pane-header">
        <BackButton fallback="/" label="Back to chats" />
        <h1 className="pane-title">Settings</h1>
      </header>

      <div className={`pane-body is-grouped settings ${entrance}`}>
        <div className="profile">
          <Avatar name={displayName(user)} colorId={user.user_id} size={72} />
          <div className="profile-text">
            <h2>{displayName(user)}</h2>
            <p>@{user.username}</p>
            <p>{user.email}</p>
          </div>
        </div>

        <section>
          <h3 className="group-title">Connection</h3>
          <div className="group">
            <div className="group-row stack">
              <Segmented
                label="Protocol"
                options={[{ value: "ws", label: PROTOCOL_LABEL.ws }, { value: "sse", label: PROTOCOL_LABEL.sse }]}
                value={protocol}
                onChange={setProtocol}
              />
              <p className="protocol-note" key={protocol}>{PROTOCOL_NOTE[protocol]}</p>
            </div>
            <div className="group-row">
              <span>Status</span>
              <span className={`value status-value is-${status}`}><span className="status-pip" />{STATUS_TEXT[status]}</span>
            </div>
            <div className="group-row">
              <span>Round trip</span>
              <span className="value">{status === "online" && rtt != null ? `${rtt} ms` : "–"}</span>
            </div>
            <div className="group-row">
              <span>Server</span>
              <span className="value">{API_URL.replace(/^https?:\/\//, "")}</span>
            </div>
            {pendingCount > 0 && (
              <div className="group-row">
                <span>Waiting to send</span>
                <span className="value">{pendingCount}</span>
              </div>
            )}
          </div>
        </section>

        <section>
          <h3 className="group-title">Appearance</h3>
          <div className="group">
            <div className="group-row stack">
              <Segmented
                label="Theme"
                options={[{ value: "system", label: "Automatic" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
                value={theme}
                onChange={setTheme}
              />
            </div>
          </div>
        </section>

        <section>
          <div className="group">
            <TLink to="/metrics" className="group-row">
              <span className="row-with-icon"><Activity size={18} /> Server metrics</span>
              <ChevronRight size={18} className="muted" />
            </TLink>
          </div>
        </section>

        <section>
          <div className="group">
            <button type="button" className="group-row danger" onClick={signOut}>Log out</button>
          </div>
          {pendingCount > 0 && (
            <p className="group-note">
              {pendingCount === 1 ? "1 message hasn't" : `${pendingCount} messages haven't`} reached the server yet.
              Logging out now deletes {pendingCount === 1 ? "it" : "them"} from this phone.
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
