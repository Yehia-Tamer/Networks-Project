// The chat store: everything the phone knows about messages, in one place.
//
// It is a tiny "external store" (subscribe + getState) instead of React state, because the
// socket callbacks need the newest data immediately, between renders. React screens read it
// through useSyncExternalStore in useChat.js.
//
// What it keeps:
//   messagesByGroup  groupId -> messages, oldest first. Stored messages are sorted by
//                    message_id; messages still waiting for an ack come last.
//   lastId           highest message_id received from the server: what we put in `sync`.
//   outbox           messages not acked yet. Survives a page reload (localStorage), so a
//                    message is either stored on the server or still here. Never neither.
//   readUpTo         groupId -> last message_id *I* have read (for unread badges).
//   unreadHints      groupId -> unread count from GET /groups, waiting for the catch-up to finish.
//   peerReads        groupId -> { userId -> last message_id they have read } (live `read` frames)
//   peerReadUpTo     groupId -> how far EVERY other member has read = the minimum (read ticks).
//   typing           groupId -> { userId -> when the "typing" stops showing }
//   lastIncoming     the newest live message from someone else (in-app banner + sound)
//   lastSystem       the newest live "Alice added Bob" line (the chats list reloads that group)
//
// Message kinds (MessageOut.kind): "text", "reaction" (content = emoji, reply_to_id = target)
// and "system". Contents may be end-to-end encrypted ("e2e1:..."): the store keeps them exactly
// as they travel, and realtime/view.js decrypts them for the screens.
//
// Owner: Yehia
import { loadJSON, saveJSON, userKey } from "./storage";

const CACHE_PER_GROUP = 300; // older messages are fetched again over REST when scrolling up
const LATENCY_SAMPLES = 50;
const TYPING_SHOWS_MS = 5000; // phones repeat `typing` every ~2.5 s while the person types
// Latency is kept per protocol AND per encryption setting, for the two comparisons.
const EMPTY_LATENCY = { ws: [], sse: [], rtc: [], "ws+e2e": [], "sse+e2e": [], "rtc+e2e": [] };
// What the UDP option's reliability layer did on this phone (useChat.jsx), until "Clear measurements".
const EMPTY_UDP = { lost: 0, late: 0, resyncs: 0, resends: 0, syncRetries: 0, readResends: 0 };
const EMPTY_CRYPTO = { encryptMs: [], plainBytes: [], wireBytes: [] };

// Stored messages by message_id; pending ones (no id yet) after them, by the time they were sent.
function compareMessages(a, b) {
  if (a.message_id != null && b.message_id != null) return a.message_id - b.message_id;
  if (a.message_id != null) return -1;
  if (b.message_id != null) return 1;
  return String(a.sent_at).localeCompare(String(b.sent_at));
}

// A message as the server sends it (MessageOut) -> a message as the screens use it.
const fromServer = (m) => ({
  message_id: m.message_id,
  group_id: m.group_id,
  sender_id: m.sender_id,
  client_msg_id: m.client_msg_id,
  content: m.content,
  time_sent: m.time_sent,
  kind: m.kind || "text",
  reply_to_id: m.reply_to_id ?? null,
  state: "sent",
});

const isText = (m) => (m.kind || "text") === "text";

export function createChatStore(userId) {
  const keys = {
    cache: userKey(userId, "messages"),
    outbox: userKey(userId, "outbox"),
    read: userKey(userId, "readUpTo"),
    latency: userKey(userId, "latency"),
    crypto: userKey(userId, "cryptoStats"),
    udp: userKey(userId, "udpStats"),
  };

  // messages and lastId are saved together, so they can never disagree after a reload.
  const cache = loadJSON(keys.cache, { lastId: 0, messagesByGroup: {} });

  let state = {
    status: "connecting",          // "connecting" | "online" | "offline"
    rtt: null,                     // last ping round trip in ms
    lastId: cache.lastId || 0,
    messagesByGroup: cache.messagesByGroup || {},
    historyEnd: {},                // groupId -> true when there is nothing older on the server
    readUpTo: loadJSON(keys.read, {}),
    unreadHints: {},               // groupId -> unread_count from GET /groups, until resolved
    peerReads: {},
    peerReadUpTo: {},
    groupMembers: {},              // groupId -> member ids, when known (for peerReadUpTo)
    typing: {},
    lastIncoming: null,
    lastSystem: null,
    onlineUserIds: new Set(),
    latency: { ...EMPTY_LATENCY, ...loadJSON(keys.latency, {}) },
    crypto: { ...EMPTY_CRYPTO, ...loadJSON(keys.crypto, {}) },
    udp: { ...EMPTY_UDP, ...loadJSON(keys.udp, {}) },
    linkError: "",                 // a connection problem the user can fix (shown in Settings)
    outboxSize: 0,
  };

  // client_msg_id -> { client_msg_id, group_id, content, sent_at, tries, lastTry }
  const outbox = new Map(loadJSON(keys.outbox, []).map((e) => [e.client_msg_id, e]));

  // Make sure every outbox entry is visible in its chat (the cache could have been trimmed).
  for (const e of outbox.values()) {
    const list = state.messagesByGroup[e.group_id] || [];
    if (!list.some((m) => m.client_msg_id === e.client_msg_id && m.sender_id === userId)) {
      state.messagesByGroup[e.group_id] = [...list, pendingMessage(e, userId)];
    }
  }
  state.outboxSize = outbox.size;

  const listeners = new Set();
  let saveTimer = null;

  function persist() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const trimmed = {};
    for (const [gid, list] of Object.entries(state.messagesByGroup)) {
      trimmed[gid] = list.slice(-CACHE_PER_GROUP);
    }
    saveJSON(keys.cache, { lastId: state.lastId, messagesByGroup: trimmed });
    saveJSON(keys.read, state.readUpTo);
    saveJSON(keys.latency, state.latency);
    saveJSON(keys.crypto, state.crypto);
    saveJSON(keys.udp, state.udp);
  }

  function saveOutbox() {
    saveJSON(keys.outbox, [...outbox.values()]); // written at once: this is the "no loss" part
  }

  function set(patch, { save = true } = {}) {
    state = { ...state, ...patch };
    if (save && !saveTimer) saveTimer = setTimeout(persist, 400);
    listeners.forEach((l) => l());
  }

  // Replace one group's list with a new array (immutably, so React sees the change).
  function updateGroup(groupId, fn) {
    const list = state.messagesByGroup[groupId] || [];
    const next = fn(list);
    if (next === list) return;
    set({ messagesByGroup: { ...state.messagesByGroup, [groupId]: next } });
  }

  // ----------------------------------------------------------------- incoming messages

  // Merge messages from the server (live `message`, `sync_batch`, POST response or history).
  // advance=true moves lastId forward; history pages (older messages) must not.
  function ingest(messages, { advance = true } = {}) {
    if (!messages?.length) return 0;
    const byGroup = { ...state.messagesByGroup };
    let lastId = state.lastId;
    const touched = new Set();

    for (const raw of messages) {
      const msg = fromServer(raw);
      if (advance && msg.message_id > lastId) lastId = msg.message_id;
      const list = byGroup[msg.group_id] || [];

      // Already have it (same message_id): duplicates from resends or overlapping syncs.
      if (list.some((m) => m.message_id === msg.message_id)) continue;

      // One of *my* messages still marked "sending": the server stored it, swap in the real one.
      const i = msg.sender_id === userId
        ? list.findIndex((m) => m.message_id == null && m.client_msg_id === msg.client_msg_id)
        : -1;
      const next = i >= 0 ? list.map((m, j) => (j === i ? msg : m)) : [...list, msg];
      byGroup[msg.group_id] = next;
      touched.add(msg.group_id);
      if (i >= 0) removeFromOutbox(msg.client_msg_id);
    }

    if (!touched.size && lastId === state.lastId) return 0;
    let added = 0;
    for (const gid of touched) {
      added += byGroup[gid].length - (state.messagesByGroup[gid]?.length ?? 0);
      byGroup[gid] = byGroup[gid].slice().sort(compareMessages);
    }
    set({ messagesByGroup: byGroup, lastId, outboxSize: outbox.size });
    return added;
  }

  function markHistoryEnd(groupId) {
    set({ historyEnd: { ...state.historyEnd, [groupId]: true } }, { save: false });
  }

  // ----------------------------------------------------------------- outgoing messages

  // While waiting for its ack, my message is shown from the outbox. If it is going to be
  // encrypted, the outbox holds the plain text until it is sealed (sealEntry), and the bubble
  // keeps showing that text: only the copy that goes on the wire is encrypted.
  function pendingMessage(e, senderId) {
    return {
      message_id: null,
      group_id: e.group_id,
      sender_id: senderId,
      client_msg_id: e.client_msg_id,
      content: e.plain ?? e.content,
      time_sent: null,
      sent_at: e.sent_at,
      kind: e.kind || "text",
      reply_to_id: e.reply_to_id ?? null,
      e2e: !!(e.seal || e.plain != null),
      state: "sending",
    };
  }

  function addPending(entry) {
    outbox.set(entry.client_msg_id, { ...entry, tries: 0, lastTry: 0 });
    saveOutbox();
    updateGroup(entry.group_id, (list) => [...list, pendingMessage(entry, userId)]);
    set({ outboxSize: outbox.size });
  }

  function removeFromOutbox(clientMsgId) {
    if (outbox.delete(clientMsgId)) saveOutbox();
  }

  // The message was encrypted: from now on the outbox holds (and every resend carries) exactly
  // this ciphertext, so a resend is byte-for-byte the same message.
  function sealEntry(clientMsgId, wire, { encryptMs, plainBytes } = {}) {
    const entry = outbox.get(clientMsgId);
    if (!entry || !entry.seal) return;
    entry.plain = entry.content;
    entry.content = wire;
    entry.seal = false;
    saveOutbox();
    if (encryptMs != null) {
      const add = (list, v) => [...list, v].slice(-LATENCY_SAMPLES);
      set({
        crypto: {
          encryptMs: add(state.crypto.encryptMs, Math.round(encryptMs * 1000) / 1000),
          plainBytes: add(state.crypto.plainBytes, plainBytes),
          wireBytes: add(state.crypto.wireBytes, new TextEncoder().encode(wire).length),
        },
      });
    }
  }

  // The server stored my message (WebSocket `ack`, or the response to POST /messages).
  function ack({ client_msg_id, message_id, time_sent }) {
    const entry = outbox.get(client_msg_id);
    removeFromOutbox(client_msg_id);
    const groupId = entry?.group_id ?? findGroupOf(client_msg_id);
    if (groupId != null) {
      updateGroup(groupId, (list) => {
        // The `message` echo may have arrived first and already replaced it.
        if (list.some((m) => m.message_id === message_id)) {
          return list.filter((m) => !(m.message_id == null && m.client_msg_id === client_msg_id));
        }
        return list
          // From now on keep exactly what the server stored (the ciphertext, if it was
          // encrypted), so this phone's cache matches every other member's.
          .map((m) => (m.message_id == null && m.client_msg_id === client_msg_id
            ? { ...m, message_id, time_sent, state: "sent", error: undefined, content: entry?.content ?? m.content, e2e: undefined }
            : m))
          .sort(compareMessages);
      });
      // lastId is NOT moved on an ack, on purpose: someone else's message with a smaller id may
      // still be on its way to us. lastId only moves when messages actually arrive.
    }
    set({ outboxSize: outbox.size });
    return entry;
  }

  function findGroupOf(clientMsgId) {
    for (const [gid, list] of Object.entries(state.messagesByGroup)) {
      if (list.some((m) => m.client_msg_id === clientMsgId && m.message_id == null)) return Number(gid);
    }
    return null;
  }

  // The server refused a message. permanent=true (not_member, invalid): stop retrying it.
  function fail(clientMsgId, { permanent = false, reason = "" } = {}) {
    const entry = outbox.get(clientMsgId);
    if (entry) {
      entry.failed = true;
      if (permanent) entry.permanent = true;
      saveOutbox();
    }
    const groupId = entry?.group_id ?? findGroupOf(clientMsgId);
    if (groupId == null) return;
    updateGroup(groupId, (list) => list.map((m) => (m.message_id == null && m.client_msg_id === clientMsgId
      ? { ...m, state: "failed", error: reason, permanent }
      : m)));
  }

  // "Tap to retry" on a failed message.
  function retry(clientMsgId) {
    const entry = outbox.get(clientMsgId);
    if (!entry) return;
    entry.failed = false;
    entry.permanent = false;
    entry.lastTry = 0;
    entry.conn = null; // send it again right away, even on the same connection
    saveOutbox();
    updateGroup(entry.group_id, (list) => list.map((m) => (m.client_msg_id === clientMsgId && m.message_id == null
      ? { ...m, state: "sending", error: undefined, permanent: false }
      : m)));
  }

  // "Delete" on a failed message: it never reached the server, so it only lives here.
  function discard(clientMsgId) {
    const entry = outbox.get(clientMsgId);
    const groupId = entry?.group_id ?? findGroupOf(clientMsgId);
    removeFromOutbox(clientMsgId);
    if (groupId != null) {
      updateGroup(groupId, (list) => list.filter((m) => !(m.message_id == null && m.client_msg_id === clientMsgId)));
    }
    set({ outboxSize: outbox.size });
  }

  // ----------------------------------------------------------------- read state

  // true once the reconnect catch-up (sync) has finished on the current connection.
  let synced = false;

  const withoutKey = (obj, key) => {
    const { [key]: _gone, ...rest } = obj;
    return rest;
  };

  // Move my read position forward (never back) and drop any waiting hint for that chat.
  function moveReadTo(groupId, messageId) {
    const hints = withoutKey(state.unreadHints, groupId);
    if ((state.readUpTo[groupId] ?? -1) >= messageId) {
      if (groupId in state.unreadHints) set({ unreadHints: hints }, { save: false });
      return false;
    }
    set({ readUpTo: { ...state.readUpTo, [groupId]: messageId }, unreadHints: hints });
    return true;
  }

  // Returns true when this moved my read position forward (so the server should be told).
  function markReadLocal(groupId, messageId) {
    if (!messageId) return false;
    return moveReadTo(groupId, messageId);
  }

  // The server's "N unread" means: the N newest text messages from OTHER people come after my
  // read position. With the chat's messages on the phone, that gives the exact position.
  function readPositionFor(groupId, unreadCount) {
    const list = (state.messagesByGroup[groupId] || []).filter((m) => m.message_id != null);
    if (unreadCount <= 0) return list.at(-1)?.message_id ?? 0;
    const theirs = list.filter((m) => m.sender_id !== userId && isText(m));
    const firstUnread = theirs[theirs.length - unreadCount];
    if (!firstUnread) return 0;
    // The newest message (anyone's) just before the first unread one.
    const before = list.filter((m) => m.message_id < firstUnread.message_id).at(-1);
    return before?.message_id ?? 0;
  }

  // From the groups API: my exact last_read_message_id if it gives one, else only unread_count.
  function seedRead(groupId, { lastReadId, unreadCount }) {
    if (lastReadId != null) { moveReadTo(groupId, lastReadId); return; }
    if (unreadCount == null) return;
    if (synced) { moveReadTo(groupId, readPositionFor(groupId, unreadCount)); return; }
    // Still catching up: the messages the server counted may not be here yet, and counting
    // them again when they arrive would double the badge. Keep the number until sync is done.
    set({ unreadHints: { ...state.unreadHints, [groupId]: unreadCount } }, { save: false });
  }

  // The last sync_batch (has_more = false) arrived: turn waiting counts into read positions.
  function syncFinished() {
    synced = true;
    for (const [groupId, count] of Object.entries(state.unreadHints)) {
      moveReadTo(groupId, readPositionFor(groupId, count));
    }
  }

  // ---- how far the OTHER members have read (the double tick turns blue) ----

  // My message counts as read when EVERY other member has read past it: the minimum.
  function recomputePeer(groupId, reads, members) {
    const others = (members ?? Object.keys(reads).map(Number)).filter((id) => id !== userId);
    if (!others.length) return state.peerReadUpTo[groupId];
    return Math.min(...others.map((id) => reads[id] ?? 0));
  }

  function storePeerReads(groupId, reads, members) {
    const peer = recomputePeer(groupId, reads, members);
    set({
      peerReads: { ...state.peerReads, [groupId]: reads },
      groupMembers: members ? { ...state.groupMembers, [groupId]: members } : state.groupMembers,
      peerReadUpTo: peer == null ? state.peerReadUpTo : { ...state.peerReadUpTo, [groupId]: peer },
    }, { save: false });
  }

  // From GET /groups/{id}: every member with their last_read_message_id.
  function seedPeerReads(groupId, members) {
    const reads = { ...state.peerReads[groupId] };
    for (const m of members) {
      if (m.last_read_message_id != null) reads[m.user_id] = Math.max(reads[m.user_id] ?? 0, m.last_read_message_id);
    }
    storePeerReads(groupId, reads, members.map((m) => m.user_id));
  }

  // A live `read` frame. From one of MY other phones: my own badge clears here too.
  function applyReadReceipt({ group_id: groupId, user_id: uid, message_id: messageId }) {
    if (uid === userId) { moveReadTo(groupId, messageId); return; }
    const reads = state.peerReads[groupId] || {};
    if ((reads[uid] ?? 0) >= messageId) return;
    storePeerReads(groupId, { ...reads, [uid]: messageId }, state.groupMembers[groupId]);
  }

  // ---- "… is typing" ----

  let typingTimer = null;
  function setTyping(groupId, uid, on = true) {
    const group = { ...state.typing[groupId] };
    if (on) group[uid] = Date.now() + TYPING_SHOWS_MS;
    else if (!(uid in group)) return;
    else delete group[uid];
    set({ typing: { ...state.typing, [groupId]: group } }, { save: false });
    if (!typingTimer) typingTimer = setInterval(expireTyping, 1000);
  }
  function expireTyping() {
    const now = Date.now();
    let changed = false;
    let any = false;
    const next = {};
    for (const [gid, users] of Object.entries(state.typing)) {
      const kept = {};
      for (const [uid, until] of Object.entries(users)) {
        if (until > now) { kept[uid] = until; any = true; } else changed = true;
      }
      next[gid] = kept;
    }
    if (changed) set({ typing: next }, { save: false });
    if (!any) { clearInterval(typingTimer); typingTimer = null; }
  }

  // ---- live events the screens react to ----

  let eventSeq = 0;
  function noteLive(message) {
    if (message.sender_id !== userId && isText(message)) {
      setTyping(message.group_id, message.sender_id, false); // they sent it: no longer typing
      set({ lastIncoming: { seq: ++eventSeq, message } }, { save: false });
    }
    if (message.kind === "system") set({ lastSystem: { seq: ++eventSeq, message } }, { save: false });
  }

  // ----------------------------------------------------------------- presence + link

  function setPresence(uid, online) {
    if (uid === userId || state.onlineUserIds.has(uid) === online) return;
    const next = new Set(state.onlineUserIds);
    if (online) next.add(uid);
    else next.delete(uid);
    set({ onlineUserIds: next }, { save: false });
  }

  // protocol: "ws" | "sse"; encrypted: was this message end-to-end encrypted?
  function recordLatency(protocol, ms, encrypted = false) {
    const key = encrypted ? `${protocol}+e2e` : protocol;
    const list = [...(state.latency[key] || []), Math.round(ms)].slice(-LATENCY_SAMPLES);
    set({ latency: { ...state.latency, [key]: list } });
  }

  return {
    userId,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    flush: persist,
    outboxEntries: () => [...outbox.values()],
    // Record one transmission: how many tries, when, and on which connection.
    touchOutbox(clientMsgId, connSeq) {
      const e = outbox.get(clientMsgId);
      if (e) { e.tries += 1; e.lastTry = Date.now(); e.conn = connSeq; saveOutbox(); }
      return e;
    },
    setStatus: (status) => {
      if (status !== "online") synced = false; // a new connection will catch up again
      if (state.status !== status) set({ status }, { save: false });
    },
    syncFinished,
    setRtt: (rtt) => set({ rtt }, { save: false }),
    clearPresence: () => state.onlineUserIds.size && set({ onlineUserIds: new Set() }, { save: false }),
    resetLatency: () => set({ latency: { ...EMPTY_LATENCY }, crypto: { ...EMPTY_CRYPTO }, udp: { ...EMPTY_UDP } }),
    // Add to the UDP reliability counters, e.g. noteUdp({ lost: 2 }).
    noteUdp(counts) {
      const next = { ...state.udp };
      for (const [k, n] of Object.entries(counts)) next[k] = (next[k] ?? 0) + n;
      set({ udp: next });
    },
    setLinkError: (linkError) => state.linkError !== linkError && set({ linkError }, { save: false }),
    ingest,
    markHistoryEnd,
    addPending,
    sealEntry,
    ack,
    fail,
    retry,
    discard,
    markReadLocal,
    seedRead,
    seedPeerReads,
    applyReadReceipt,
    setTyping,
    noteLive,
    setPresence,
    recordLatency,
  };
}
