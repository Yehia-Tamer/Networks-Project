
 // Chats (groups) and people, loaded over REST and shared by every screen.
 //
 //   GET /groups           the chat list
 //   GET /groups/{id}      one chat with its members (and how far each has read)
 //   GET /users/{id}       anyone we only know by id
 //
 // Group changes arrive live as "system" messages ("Alice added Bob"): when one arrives, the
 // chat is loaded again, so names, members and the list update on every phone at once.
 //
 // Owner: Gelan

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import * as endpoints from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { useChat } from "../realtime/useChat";
import { displayName } from "../ui/format";

const ChatsContext = createContext(null);
export const useChats = () => useContext(ChatsContext);

const NOT_BUILT = new Set([404, 405, 501]);

function normalizeMember(m) {
  const u = m.user ?? m;

  return {
    user_id: u.user_id ?? m.user_id ?? u.id,
    username: u.username,
    display_name: u.display_name,
    email: u.email,
    last_seen_at: u.last_seen_at,
    online: u.online ?? m.online,
    last_read_message_id:
      "last_read_message_id" in m
        ? m.last_read_message_id
        : undefined,
  };
}

function normalizeGroup(g) {
  const members = Array.isArray(g.members)
    ? g.members.map(normalizeMember)
    : null;

  // `last` is the whole newest message (it may be encrypted: describe() decrypts it);
  // `last_message` is only its text, from servers older than this change.
  const last = g.last ?? g.last_message;

  return {
    id: g.group_id ?? g.id,
    name: g.name || "",
    description: g.description || "",
    isDirect: !!g.is_direct,
    createdBy: g.created_by ?? null,
    members,
    memberIds: members
      ? members.map((m) => m.user_id)
      : g.member_ids?.length ? g.member_ids : null,
    lastMessage:
      last == null
        ? null
        : typeof last === "string"
          ? { content: last, summaryOnly: true }
          : last,
    createdAt: g.created_at ?? null,
    unreadCount: g.unread_count ?? g.unread ?? null,
    myLastRead: g.last_read_message_id ?? null,
  };
}

export function ChatsProvider({ children }) {
  const { user } = useAuth();
  const me = user.user_id;

  const chat = useChat();
  const { seedRead, seedPeerReads, setPresence, decodeOne } = chat;

  const [groups, setGroups] = useState({});
  const [status, setStatus] = useState("loading");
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

        const known = Object.fromEntries(
          Object.entries(u).filter(([, v]) => v !== undefined)
        );

        next[u.user_id] = {
          ...prev[u.user_id],
          ...known,
        };
      }

      return next;
    });

    for (const u of list) {
      if (u?.online != null) {
        setPresence(u.user_id, u.online);
      }
    }
  }, [setPresence]);

  const ensureUser = useCallback((userId, { force = false } = {}) => {
    if (
      userId == null ||
      (!force && userRequests.current.has(userId))
    ) {
      return;
    }

    userRequests.current.add(userId);

    endpoints
      .getUser(userId)
      .then((u) => rememberUsers([u]))
      .catch(() => {});
  }, [rememberUsers]);

  // ---------------------------------------------------------------- chats

  const applyMembers = useCallback((g) => {
    if (!g.members) return;

    rememberUsers(g.members.filter((m) => m.username));

    const mine = g.members.find((m) => m.user_id === me);

    if (mine?.last_read_message_id != null) {
      seedRead(g.id, {
        lastReadId: mine.last_read_message_id,
      });
    }

    // Everyone's read position: my messages turn "read" once all the others have read them.
    // After this, live `read` frames keep it up to date.
    if (g.members.every((m) => m.last_read_message_id !== undefined)) {
      seedPeerReads(g.id, g.members);
    }
  }, [me, rememberUsers, seedRead, seedPeerReads]);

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

  const loadGroup = useCallback(async (groupId, { force = false } = {}) => {
    const id = Number(groupId);

    if (!force && groupRequests.current.has(id)) {
      return groupRequests.current.get(id);
    }

    const req = endpoints
      .getGroup(id)
      .then(putGroup)
      .catch((err) => {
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
          seedRead(g.id, {
            lastReadId: g.myLastRead,
            unreadCount: g.unreadCount,
          });

          loadGroup(g.id).catch(() => {});
        }
      }

      setStatus("ready");
      setError("");
    } catch (err) {
      if (NOT_BUILT.has(err.status)) {
        setStatus("fallback");
      } else {
        setStatus((s) => s === "loading" ? "error" : s);
        setError(err.message);
      }
    }
  }, [applyMembers, seedRead, loadGroup]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // A message for a chat we have never seen.
  const knownIds = useMemo(
    () => new Set(Object.keys(groups).map(Number)),
    [groups]
  );

  const refreshTimer = useRef(null);
  const askedAbout = useRef(new Set());

  useEffect(() => {
    if (status !== "ready") return;

    const unknown = Object.keys(chat.messagesByGroup)
      .map(Number)
      .filter(
        (gid) =>
          !knownIds.has(gid) &&
          !askedAbout.current.has(gid)
      );

    unknown.forEach((gid) => askedAbout.current.add(gid));

    if (unknown.length && !refreshTimer.current) {
      refreshTimer.current = setTimeout(() => {
        refreshTimer.current = null;
        refresh();
      }, 400);
    }
  }, [chat.messagesByGroup, knownIds, status, refresh]);

  // Reload when the connection comes back.
  useEffect(() => {
    if (chat.status === "online") {
      refresh();
    }
  }, [chat.status, refresh]);

  // A live group change ("Alice added Bob", "renamed", "left"): load that chat again, and the
  // whole list when it is a chat we don't know yet (we were just added) or we were removed.
  const lastSystem = chat.lastSystem;
  useEffect(() => {
    if (!lastSystem) return;
    const { group_id: gid, content } = lastSystem.message;
    let event = {};
    try { event = JSON.parse(content); } catch { /* not JSON: just reload */ }
    const aboutMe = event.user_id === me || (event.event === "left" && lastSystem.message.sender_id === me);
    if (aboutMe && (event.event === "removed" || event.event === "left")) {
      refresh();
      return;
    }
    loadGroup(gid, { force: true }).catch(() => {});
    if (!knownIds.has(gid)) refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastSystem]);

  // ---------------------------------------------------------------- actions

  const openDirect = useCallback(async (userId) => {
    return putGroup(
      await endpoints.openDirectChat(userId)
    );
  }, [putGroup]);

  const createGroup = useCallback(async (fields) => {
    const g = putGroup(
      await endpoints.createGroup(fields)
    );

    groupRequests.current.delete(g.id);
    return g;
  }, [putGroup]);

  const addMember = useCallback(async (groupId, userId) => {
    return putGroup(
      await endpoints.addMember(groupId, userId)
    );
  }, [putGroup]);

  const updateGroup = useCallback(async (groupId, fields) => {
    return putGroup(
      await endpoints.updateGroup(groupId, fields)
    );
  }, [putGroup]);

  const removeMember = useCallback(async (groupId, userId) => {
    await endpoints.removeMember(groupId, userId);

    if (userId === me) {
      setGroups((prev) => {
        const { [groupId]: _gone, ...rest } = prev;
        return rest;
      });
    } else {
      groupRequests.current.delete(Number(groupId));
      await loadGroup(groupId, { force: true }).catch(() => {});
    }
  }, [me, loadGroup]);

  // ---------------------------------------------------------------- list screens

  const describe = useCallback((g) => {
    const live = chat.messagesByGroup[g.id] || [];
    const newestLive = live.at(-1);
    const last = newestLive ?? (g.lastMessage?.summaryOnly ? g.lastMessage : decodeOne(g.lastMessage));

    const activity = Date.parse(
      newestLive?.time_sent ??
      newestLive?.sent_at ??
      g.lastMessage?.time_sent ??
      g.lastMessage?.sent_at ??
      g.createdAt ??
      ""
    ) || 0;

    const memberIds =
      g.memberIds ??
      [...new Set(live.map((m) => m.sender_id))];

    const otherIds = memberIds.filter((id) => id !== me);

    const peerId =
      g.isDirect || (!g.name && otherIds.length === 1)
        ? otherIds[0] ?? null
        : null;

    const peer =
      peerId != null
        ? users[peerId] ?? g.members?.find(
            (m) => m.user_id === peerId
          )
        : null;

    const title =
      g.name ||
      (peer
        ? displayName(peer)
        : otherIds.length
          ? otherIds
              .map((id) => displayName(users[id]).split(" ")[0])
              .join(", ")
          : `Chat ${g.id}`);

    return {
      ...g,
      title,
      peerId,
      peer,
      otherIds,
      last,
      lastTime:
        last?.time_sent ??
        last?.sent_at ??
        null,
      sortKey: activity,
      sortId: newestLive?.message_id ?? 0,
      unread:
        chat.unreadByGroup[g.id] ??
        g.unreadCount ??
        0,
      typingIds: chat.typingByGroup[g.id] ?? [],
    };
  }, [chat.messagesByGroup, chat.unreadByGroup, chat.typingByGroup, decodeOne, me, users]);

  // In fallback mode, use chats we have messages for.
  const effectiveGroups = useMemo(() => {
    if (status !== "fallback") return groups;

    const out = { ...groups };

    for (const gid of Object.keys(chat.messagesByGroup)) {
      if (!out[gid]) {
        out[gid] = normalizeGroup({
          group_id: Number(gid),
        });
      }
    }

    return out;
  }, [status, groups, chat.messagesByGroup]);

  const chatList = useMemo(
    () =>
      Object.values(effectiveGroups)
        .map(describe)
        .sort(
          (a, b) =>
            b.sortKey - a.sortKey ||
            b.sortId - a.sortId
        ),
    [effectiveGroups, describe]
  );

  // Look up names for senders we only know by ID.
  useEffect(() => {
    for (const c of chatList) {
      for (const id of c.otherIds) {
        if (!users[id]) ensureUser(id);
      }

      if (c.last && !users[c.last.sender_id]) {
        ensureUser(c.last.sender_id);
      }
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
    updateGroup,
    groupsApiMissing: status === "fallback",
  }), [
    status,
    error,
    effectiveGroups,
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
    updateGroup,
  ]);

  return (
    <ChatsContext.Provider value={value}>
      {children}
    </ChatsContext.Provider>
  );
}
