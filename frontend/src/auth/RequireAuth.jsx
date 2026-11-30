import { useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "./AuthContext";
import Logo from "../ui/Logo";

// Pages behind login. Waits for GET /users/me so every screen can rely on `user` being there.
export default function RequireAuth({ children }) {
  const { token, user, loading } = useAuth();
  const location = useLocation();
  if (!token) return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (loading || !user) return <Splash />;
  return children;
}

// Login and Register: skip them when already logged in on arrival. (After logging in here,
// the form itself navigates, with the transition into the app.)
export function GuestOnly({ children }) {
  const { token, user } = useAuth();
  const [loggedInOnArrival] = useState(() => !!(token && user));
  return loggedInOnArrival ? <Navigate to="/" replace /> : children;
}

export function Splash() {
  return (
    <div className="splash" role="status" aria-label="Loading">
      <Logo size={44} />
    </div>
  );
}
