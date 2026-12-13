// Profile, the protocol switch (WebSocket vs SSE, for the comparison), theme, log out.
// Owner: Yehia
import { useNavigate } from "react-router-dom";
import TLink from "../motion/TLink";
import BackButton from "../motion/BackButton";
import { useEntrance } from "../motion/hooks";
import { withTransition } from "../motion/viewTransition";
import Segmented from "../ui/Segmented";
import { ChevronRight, Activity, Lock } from "lucide-react";
import UnlockForm from "../crypto/UnlockForm";
import { useSoundsSetting } from "../ui/sound";
import { useAuth } from "../auth/AuthContext";
import { API_URL } from "../config";
import { useChat } from "../realtime/useChat";
import Avatar from "../ui/Avatar";
import { PROTOCOL_LABEL } from "../ui/ConnectionBadge";
import { displayName } from "../ui/format";
import { useTheme } from "../ui/theme";
import "./settings.css";

const PROTOCOL_NOTE = {
  ws: "One TCP connection stays open and carries messages both ways.",
  sse: "Messages arrive on an open event stream; each one you send is its own HTTP request.",
  rtc: "Messages travel as UDP packets over a WebRTC data channel, which never resends anything. The app adds its own acks, resends and gap checks, so nothing is lost or doubled.",
};

const STATUS_TEXT = { online: "Connected", connecting: "Connecting…", offline: "Offline, retrying" };

const E2E_NOTE = {
  on: "Messages you send are locked on this phone with your chat's key. The server stores and forwards them without being able to read them.",
  off: "Messages you send travel as plain text. Turn this off only to compare speed and size with encryption on.",
};

export default function Settings() {
  const { user, logout } = useAuth();
  const { protocol, setProtocol, status, rtt, pendingCount, e2e, setE2E, keyring, keyVersion, linkError } = useChat();
  const [theme, setTheme] = useTheme();
  const [sounds, setSounds] = useSoundsSetting();
  const unlocked = keyVersion >= 0 && keyring.isUnlocked();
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
                options={[
                  { value: "ws", label: PROTOCOL_LABEL.ws },
                  { value: "sse", label: PROTOCOL_LABEL.sse },
                  { value: "rtc", label: PROTOCOL_LABEL.rtc },
                ]}
                value={protocol}
                onChange={setProtocol}
              />
              <p className="protocol-note" key={protocol}>{PROTOCOL_NOTE[protocol]}</p>
              {linkError && <p className="protocol-note error-text" role="alert">{linkError}</p>}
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
          <h3 className="group-title">End-to-end encryption</h3>
          <div className="group">
            {unlocked ? (
              <>
                <div className="group-row stack">
                  <Segmented
                    label="Encrypt what I send"
                    options={[{ value: "on", label: "Encrypted" }, { value: "off", label: "Plain text" }]}
                    value={e2e ? "on" : "off"}
                    onChange={(v) => setE2E(v === "on")}
                  />
                  <p className="protocol-note" key={String(e2e)}>{E2E_NOTE[e2e ? "on" : "off"]}</p>
                </div>
                <div className="group-row">
                  <span className="row-with-icon"><Lock size={16} /> This phone</span>
                  <span className="value">Unlocked</span>
                </div>
                <div className="group-row">
                  <span>Your key fingerprint</span>
                  <span className="value mono-ish">{keyring.publicFingerprint()}</span>
                </div>
              </>
            ) : (
              <div className="group-row stack"><UnlockForm /></div>
            )}
          </div>
          {unlocked && (
            <p className="group-note">
              Messages that arrive encrypted are always decrypted here, whatever this switch says.
              Each chat's safety code is in its info screen.
            </p>
          )}
        </section>

        <section>
          <h3 className="group-title">Appearance and sound</h3>
          <div className="group">
            <div className="group-row stack">
              <Segmented
                label="Theme"
                options={[{ value: "system", label: "Automatic" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]}
                value={theme}
                onChange={setTheme}
              />
            </div>
            <div className="group-row stack">
              <Segmented
                label="Sounds"
                options={[{ value: "on", label: "Sounds on" }, { value: "off", label: "Silent" }]}
                value={sounds ? "on" : "off"}
                onChange={(v) => setSounds(v === "on")}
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
