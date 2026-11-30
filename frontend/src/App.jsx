// Routes. Everything behind login shares ONE live connection (ChatProvider) and one chats
// list (ChatsProvider), so moving between screens never reconnects.
import { BrowserRouter, Outlet, Route, Routes } from "react-router-dom";
import { AuthProvider } from "./auth/AuthContext";
import RequireAuth, { GuestOnly } from "./auth/RequireAuth";
import Login from "./auth/Login";
import Register from "./auth/Register";
import { ChatProvider } from "./realtime/useChat";
import { ChatsProvider } from "./chats/ChatsContext";
import AppShell from "./layout/AppShell";
import MetricsPage from "./metrics/MetricsPage";
import NavMotion from "./motion/NavMotion";

function LoggedIn() {
  return (
    <RequireAuth>
      <ChatProvider>
        <ChatsProvider>
          <Outlet />
        </ChatsProvider>
      </ChatProvider>
    </RequireAuth>
  );
}

export default function App() {
  return (
    // useTransitions={false}: route changes render synchronously, so a view transition can
    // take its "after" picture right away instead of waiting extra frames.
    <BrowserRouter useTransitions={false}>
      <AuthProvider>
        <NavMotion />
        <Routes>
          <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
          <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />
          <Route element={<LoggedIn />}>
            <Route path="/metrics" element={<MetricsPage />} />
            {/* "/", "/chat/:id", "/chat/:id/info", "/new", "/new/group", "/settings" */}
            <Route path="/*" element={<AppShell />} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
