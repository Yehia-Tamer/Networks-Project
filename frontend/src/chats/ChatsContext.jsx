// Chats (groups) and people, loaded over REST and shared by every screen.
//
//   GET /groups           the chat list (last message, unread count)
//   GET /groups/{id}      one chat with its members (names, how far each has read)
//   GET /users/{id}       anyone we only know by id (e.g. the sender of a synced message)
//
// If the groups API is not there yet (404 / 405 / 501) the list is built from the messages
// the phone already has, so the app still works while routers/groups.py is being written.
//
// Owner: Gelan
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import * as endpoints from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { useChat } from "../realtime/useChat";
import { displayName } from "../ui/format";

const ChatsContext = createContext(null);
export const useChats = () => useContext(ChatsContext);

const NOT_BUILT = new Set([404, 405, 501]);

// Gelan's schemas are not merged yet, so accept the field names the team guide hints at.
function normalizeMember(m) {
  const u = m.user ?? m;
  return {
    user_id: u.user_id ?? m.user_id ?? u.id,
    username: u.username,
    display_name: u.display_name,
    email: u.email,
    last_seen_at: u.last_seen_at,
    online: u.online ?? m.online,
    // undefined = the API doesn't say (then read ticks stay off), null = never read
    last_read_message_id: "last_read_message_id" in m ? m.last_read_message_id : undefined,
  };
}

function normalizeGroup(g) {
  const members = Array.isArray(g.members) ? g.members.map(normalizeMember) : null;
  // GroupSummary.last_message is the text only; keep it as a message-like object for previews.
  const last = g.last_message;
  return {
    id: g.group_id ?? g.id,
    name: g.name || "",
    description: g.description || "",
    isDirect: !!g.is_direct,
    createdBy: g.created_by ?? null,
    members,
    memberIds: members ? members.map((m) => m.user_id) : g.member_ids ?? null,
    lastMessage: last == null ? null : typeof last === "string" ? { content: last, summaryOnly: true } : last,
    createdAt: g.created_at ?? null,
    unreadCount: g.unread_count ?? g.unread ?? null,
    myLastRead: g.last_read_message_id ?? null,
  };
}

export function ChatsProvider({ children }) {
  const { user } = useAuth();
  const me = user.user_id;
  const chat = useChat();
  const { seedRead, setPeerRead, setPresence } = chat;

  const [groups, setGroups] = useState({});              // id -> normalized group
  const [status, setStatus] = useState("loading");       // loading | ready | fallback | error
  const [error, setError] = useState("");
  const [users, setUsers] = useState(() => ({ [me]: user }));
  const userRequests = useRef(new Set());
  const groupRequests = useRef(new Map());

  // ---------------------------------------------------------------- people

  const rememberUsers = useCallback((list) => {
    setUsers((prev) => {
      const next = { ...prev };
      for (const u of list) {
        if (u?.user_id == null) continue;
        // Merge only what this source knows: a member entry without last_seen_at or email
        // must not wipe the values that GET /users/{id} filled in.
        const known = Object.fromEntries(Object.entries(u).filter(([, v]) => v !== undefined));
        next[u.user_id] = { ...prev[u.user_id], ...known };
      }
      return next;
    });
    for (const u of list) if (u?.online != null) setPresence(u.user_id, u.online);
  }, [setPresence]);

  // GET /users/{id}: names for senders we only know by id, and the full profile (last seen,
  // email) of the person in a direct chat. force = fetch again even if we asked before.
  const ensureUser = useCallback((userId, { force = false } = {}) => {
    if (userId == null || (!force && userRequests.current.has(userId))) return;
    userRequests.current.add(userId);
    endpoints.getUser(userId).then((u) => rememberUsers([u])).catch(() => {});
  }, [rememberUsers]);

  // ---------------------------------------------------------------- chats

  // Members tell us: my own read position (unread badge) and the others' (read ticks).
  const applyMembers = useCallback((g) => {
    if (!g.members) return;
    rememberUsers(g.members.filter((m) => m.username));
    const mine = g.members.find((m) => m.user_id === me);
    if (mine?.last_read_message_id != null) seedRead(g.id, { lastReadId: mine.last_read_message_id });
    const others = g.members.filter((m) => m.user_id !== me);
    // Read ticks need every other member's read position; skip if the API doesn't send it.
    if (others.length && others.every((m) => m.last_read_message_id !== undefined)) {
      // A message is "read" once every other member has read it.
      const reads = others.map((m) => m.last_read_message_id ?? 0);
      setPeerRead(g.id, Math.min(...reads));
    }
  }, [me, rememberUsers, seedRead, setPeerRead]);

  const putGroup = useCallback((raw) => {
    const g = normalizeGroup(raw);
    setGroups((prev) => {
      const old = prev[g.id];
      return {
        ...prev,
        [g.id]: {
          ...old,
          ...g,
          members: g.members ?? old?.members ?? null,
          memberIds: g.memberIds ?? old?.memberIds ?? null,
          lastMessage: g.lastMessage ?? old?.lastMessage ?? null,
        },
      };
    });
    applyMembers(g);
    return g;
  }, [applyMembers]);

  // One chat with its members. Cached; pass force to refetch (e.g. to refresh read ticks).
  const loadGroup = useCallback(async (groupId, { force = false } = {}) => {
    const id = Number(groupId);
    if (!force && groupRequests.current.has(id)) return groupRequests.current.get(id);
    const req = endpoints.getGroup(id).then(putGroup).catch((err) => {
      groupRequests.current.delete(id);
      throw err;
    });
    groupRequests.current.set(id, req);
    return req;
  }, [putGroup]);

  const refresh = useCallback(async () => {
    try {
      const list = await endpoints.listGroups();
      const normalized = list.map(normalizeGroup);
      setGroups((prev) => {
        const next = {};
        for (const g of normalized) {
          const old = prev[g.id];
          // The list has no members: keep the ones already loaded for this chat.
          next[g.id] = {
            ...old,
            ...g,
            members: g.members ?? old?.members ?? null,
            memberIds: g.memberIds ?? old?.memberIds ?? null,
          };
        }
        return next;
      });
      for (const g of normalized) {
        applyMembers(g);
        if (!g.members) {
          seedRead(g.id, { lastReadId: g.myLastRead, unreadCount: g.unreadCount });
          // The list has no members: fetch them, or a direct chat wouldn't know who it's with.
          loadGroup(g.id).catch(() => {});
        }
      }
      setStatus("ready");
      setError("");
    } catch (err) {
      if (NOT_BUILT.has(err.status) || err.status >= 500) setStatus("fallback");
      else { setStatus((s) => (s === "loading" ? "error" : s)); setError(err.message); }
    }
  }, [applyMembers, seedRead, loadGroup]);

  useEffect(() => { refresh(); }, [refresh]);

  // A message for a chat we have never seen (someone just added us): reload the list.
  const knownIds = useMemo(() => new Set(Object.keys(groups).map(Number)), [groups]);
  const refreshTimer = useRef(null);
  const askedAbout = useRef(new Set()); // ask once per unknown id, not on every new message
  useEffect(() => {
    if (status !== "ready") return;
    const unknown = Object.keys(chat.messagesByGroup)
      .map(Number)
      .filter((gid) => !knownIds.has(gid) && !askedAbout.current.has(gid));
    unknown.forEach((gid) => askedAbout.current.add(gid));
    if (unknown.length && !refreshTimer.current) {
      refreshTimer.current = setTimeout(() => { refreshTimer.current = null; refresh(); }, 400);
    }
  }, [chat.messagesByGroup, knownIds, status, refresh]);

  // Reload when the connection comes back (others may have created chats meanwhile).
  useEffect(() => {
    if (chat.status === "online") refresh();
  }, [chat.status, refresh]);

  // ---------------------------------------------------------------- actions

  const openDirect = useCallback(async (userId) => putGroup(await endpoints.openDirectChat(userId)), [putGroup]);
  const createGroup = useCallback(async (fields) => {
    const g = putGroup(await endpoints.createGroup(fields));
    groupRequests.current.delete(g.id);
    return g;
  }, [putGroup]);
  const addMember = useCallback(async (groupId, userId) => putGroup(await endpoints.addMember(groupId, userId)), [putGroup]);
  const removeMember = useCallback(async (groupId, userId) => {
    await endpoints.removeMember(groupId, userId);
    if (userId === me) {
      setGroups((prev) => { const { [groupId]: _gone, ...rest } = prev; return rest; });
    } else {
      groupRequests.current.delete(Number(groupId));
      await loadGroup(groupId, { force: true }).catch(() => {});
    }
  }, [me, loadGroup]);

  // ---------------------------------------------------------------- the list screens show

  // Everything the chat list needs for one chat: title, the other person in a direct chat,
  // the newest message (from the live store when we have it), unread count.
  const describe = useCallback((g) => {
    const live = chat.messagesByGroup[g.id] || [];
    const newestLive = live.at(-1);
    const last = newestLive ?? g.lastMessage;
    // Newest activity first: the last message's time, or when the chat was created.
    const activity = Date.parse(newestLive?.time_sent ?? newestLive?.sent_at ?? g.createdAt ?? "") || 0;
    const memberIds = g.memberIds ?? [...new Set(live.map((m) => m.sender_id))];
    const otherIds = memberIds.filter((id) => id !== me);
    const peerId = g.isDirect || (!g.name && otherIds.length === 1) ? otherIds[0] ?? null : null;
    const peer = peerId != null ? users[peerId] ?? g.members?.find((m) => m.user_id === peerId) : null;
    const title = g.name || (peer ? displayName(peer)
      : otherIds.length ? otherIds.map((id) => displayName(users[id]).split(" ")[0]).join(", ") : `Chat ${g.id}`);
    return {
      ...g,
      title,
      peerId,
      peer,
      otherIds,
      last,
      lastTime: last?.time_sent ?? last?.sent_at ?? null,
      sortKey: activity,
      sortId: newestLive?.message_id ?? 0, // breaks ties within the same millisecond
      unread: chat.unreadByGroup[g.id] ?? g.unreadCount ?? 0,
    };
  }, [chat.messagesByGroup, chat.unreadByGroup, me, users]);

  // In fallback mode the chats are simply the groups we have messages for.
  const effectiveGroups = useMemo(() => {
    if (status !== "fallback") return groups;
    const out = { ...groups };
    for (const gid of Object.keys(chat.messagesByGroup)) {
      if (!out[gid]) out[gid] = normalizeGroup({ group_id: Number(gid) });
    }
    return out;
  }, [status, groups, chat.messagesByGroup]);

  const chatList = useMemo(
    () => Object.values(effectiveGroups).map(describe).sort((a, b) => b.sortKey - a.sortKey || b.sortId - a.sortId),
    [effectiveGroups, describe],
  );

  // Look up names for every sender we only know by id.
  useEffect(() => {
    for (const c of chatList) {
      for (const id of c.otherIds) if (!users[id]) ensureUser(id);
      if (c.last && !users[c.last.sender_id]) ensureUser(c.last.sender_id);
    }
  }, [chatList, users, ensureUser]);

  const value = useMemo(() => ({
    status,
    error,
    groups: effectiveGroups,
    chatList,
    users,
    describe,
    refresh,
    loadGroup,
    ensureUser,
    rememberUsers,
    openDirect,
    createGroup,
    addMember,
    removeMember,
    groupsApiMissing: status === "fallback",
  }), [status, error, effectiveGroups, chatList, users, describe, refresh, loadGroup, ensureUser, rememberUsers,
    openDirect, createGroup, addMember, removeMember]);

  return <ChatsContext.Provider value={value}>{children}</ChatsContext.Provider>;
}
