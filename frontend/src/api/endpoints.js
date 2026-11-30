// Every REST endpoint from the team guide's contract table, in one place.
// Screens call these instead of writing URLs by hand.
import { api } from "./client";

// ---- auth (done) -----------------------------------------------------------
export const login = (username, password) =>
  api("/auth/login", { method: "POST", form: true, body: { username, password } });
export const register = (fields) => api("/auth/register", { method: "POST", body: fields });

// ---- users (Eyad) ----------------------------------------------------------
export const getMe = () => api("/users/me");
export const searchUsers = (text = "", opts) =>
  api(`/users?search=${encodeURIComponent(text)}`, opts);
export const getUser = (userId) => api(`/users/${userId}`);

// ---- groups (Gelan) --------------------------------------------------------
export const listGroups = () => api("/groups");
export const getGroup = (groupId) => api(`/groups/${groupId}`);
export const createGroup = ({ name, description, member_ids }) =>
  api("/groups", { method: "POST", body: { name, description, member_ids } });
export const openDirectChat = (userId) => api(`/groups/direct/${userId}`, { method: "POST" });
export const addMember = (groupId, userId) =>
  api(`/groups/${groupId}/members`, { method: "POST", body: { user_id: userId } });
export const removeMember = (groupId, userId) =>
  api(`/groups/${groupId}/members/${userId}`, { method: "DELETE" });

// ---- messages (Maryam) -----------------------------------------------------
// History, oldest first. beforeId = "older than this" (scroll up).
export const getHistory = (groupId, { beforeId, afterId, limit = 50 } = {}) => {
  const q = new URLSearchParams({ limit: String(limit) });
  if (beforeId != null) q.set("before_id", String(beforeId));
  if (afterId != null) q.set("after_id", String(afterId));
  return api(`/groups/${groupId}/messages?${q}`);
};
// Protocol 2 send. The HTTP response is the ack (201 new, 200 already stored).
export const postMessage = (body) => api("/messages", { method: "POST", body });
export const postRead = (groupId, messageId) =>
  api(`/groups/${groupId}/read`, { method: "POST", body: { message_id: messageId } });

// ---- metrics (Eyad) --------------------------------------------------------
export const getMetrics = () => api("/metrics");
