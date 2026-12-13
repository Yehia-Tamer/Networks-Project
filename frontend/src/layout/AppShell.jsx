// The frame around every logged-in screen.
//   Phones: one screen at a time (chat list OR a chat).
//   Wide screens (900px+): the list stays on the left, the open chat on the right.
// Which screen shows is decided by the URL, so the phone's back button just works.
import { useEffect } from "react";
import { matchPath, useLocation } from "react-router-dom";
import { MessagesSquare } from "lucide-react";
import ChatList from "../chats/ChatList";
import NewChat from "../chats/NewChat";
import CreateGroup from "../chats/CreateGroup";
import ChatWindow from "../chat/ChatWindow";
import Settings from "../settings/Settings";
import { useChat } from "../realtime/useChat";
import { useIsWide } from "../ui/hooks";
import Toaster from "../ui/Toaster";
import { APP_NAME } from "../config";
import "./shell.css";

export default function AppShell() {
  const { pathname } = useLocation();
  const wide = useIsWide();
  const chatMatch = matchPath("/chat/:groupId/*", pathname);
  const groupId = chatMatch?.params.groupId;
  const infoOpen = !!matchPath("/chat/:groupId/info", pathname);

  useUnreadTitle();

  let side;
  if (matchPath("/new/group", pathname)) side = <CreateGroup />;
  else if (matchPath("/new", pathname)) side = <NewChat />;
  else if (matchPath("/settings", pathname)) side = <Settings />;
  else side = <ChatList activeId={groupId} />;

  const main = groupId
    ? <ChatWindow key={groupId} groupId={Number(groupId)} infoOpen={infoOpen} />
    : <NoChatOpen />;

  if (!wide) {
    return <div className="shell is-narrow">{groupId ? main : side}<Toaster /></div>;
  }
  return (
    <div className="shell">
      <aside className="shell-side">{side}</aside>
      <main className="shell-main">{main}</main>
      <Toaster />
    </div>
  );
}

function NoChatOpen() {
  return (
    <div className="no-chat">
      <MessagesSquare size={40} strokeWidth={1.5} />
      <p>Pick a chat on the left, or start a new one.</p>
    </div>
  );
}

// "(3) Relay" in the tab title while messages wait unread.
function useUnreadTitle() {
  const { unreadByGroup } = useChat();
  const total = Object.values(unreadByGroup).reduce((a, b) => a + b, 0);
  useEffect(() => {
    document.title = total ? `(${total}) ${APP_NAME}` : APP_NAME;
  }, [total]);
}
