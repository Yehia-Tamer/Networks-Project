// useChat(): the ONLY code that talks to /ws or /stream (team guide, "React contract").
// Screens read what it returns and never open sockets themselves.
//
//   status            "connecting" | "online" | "offline"
//   messagesByGroup   groupId -> messages, oldest first, each with state
//                     "sending" | "sent" | "read" (and "failed" if the server refused it)
//   send(groupId, text), markRead(groupId, messageId)
//   protocol, setProtocol("ws" | "sse")   the comparison switch
//   onlineUserIds     Set of user ids that are online (green dots)
//
// How the guarantees from the grading list are met here:
//   No loss        every message goes into the outbox (saved in localStorage) before it is
//                  transmitted, and leaves it only when the server acks it. Unacked messages
//                  are resent after every reconnect and every 10 s while online.
//   No duplicates  each message gets a UUID client_msg_id once, and every resend reuses it;
//                  the server's unique key (sender_id, client_msg_id) refuses a second copy.
//   Instant sync   on every connect we send `sync` with the highest message_id we have
//                  (SSE: ?after_id=), and the server sends everything newer.
//   Reconnect      after a drop we retry after 1, 2, 4, 8, 15, 15... seconds, and right away
//                  when the phone comes back online or the screen is turned on again.
//
// Owner: Yehia
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
} from "react";
import { v4 as uuidv4 } from "uuid"; // crypto.randomUUID() only works on HTTPS/localhost, not on http://192.168.x.x
import { useAuth } from "../auth/AuthContext";
import { getHistory, getMe, postMessage, postRead } from "../api/endpoints";
import { pingServer } from "../api/client";
import { createChatStore } from "./store";
import { openEventStream, openWebSocket } from "./transports";
import { loadJSON, prefKey, saveJSON } from "./storage";
import { finishTransitionNow } from "../motion/viewTransition";

const PING_EVERY_MS = 15000;     // keep-alive + round-trip measurement
const PONG_TIMEOUT_MS = 8000;    // no pong by then = the link is dead, reconnect
const RESEND_AFTER_MS = 10000;   // no ack by then = resend (safe: same client_msg_id)
const MAX_BACKOFF_MS = 15000;

const ChatContext = createContext(null);

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used inside <ChatProvider>");
  return ctx;
}

export function ChatProvider({ children }) {
  const { token, user, logout } = useAuth();
  const userId = user.user_id;
  const store = useMemo(() => createChatStore(userId), [userId]);
  const state = useSyncExternalStore(store.subscribe, store.getState);

  const [protocol, setProtocolState] = useState(() => loadJSON(prefKey("protocol"), "ws"));
  const setProtocol = useCallback((p) => {
    saveJSON(prefKey("protocol"), p);
    setProtocolState(p);
  }, []);

  // The live connection's helpers, so send() / markRead() can reach whichever link is open.
  const linkRef = useRef(null);

  // ---------------------------------------------------------------- the connection loop
  useEffect(() => {
    if (!token) return undefined;

    let disposed = false;
    let conn = null;          // { send, close } of the current connection, or null
    let connSeq = 0;          // ignore callbacks from connections we already replaced
    let attempt = 0;          // failed attempts in a row, for the growing delay
    let failedBeforeOpen = 0;
    let retryTimer = null;
    let pingTimer = null;
    let pongTimer = null;
    let resendTimer = null;
    let pingStartedAt = 0;
    let flushing = false;     // SSE: one POST at a time, so messages keep their order
    let flushAgain = false;   // SSE: a message was added while a flush was running

    const isOnline = () => conn != null && store.getState().status === "online";

    // ---- sending (both protocols) ----

    // Put one outbox message on the open socket. touchOutbox records which connection carried
    // it, so the same message is not sent twice on one connection unless its ack is overdue.
    function transmit(entry) {
      store.touchOutbox(entry.client_msg_id, connSeq);
      return conn.send({
        type: "send",
        client_msg_id: entry.client_msg_id,
        group_id: entry.group_id,
        content: entry.content,
        sent_at: entry.sent_at,
      });
    }

    // WebSocket ack. The server always sends the ack before echoing the message, so the
    // outbox entry is still there to time. Only first attempts are timed, so a resend does
    // not distort the measurement.
    function onAcked(ack) {
      const entry = store.ack(ack);
      if (entry && entry.tries === 1 && entry.lastTry) store.recordLatency("ws", Date.now() - entry.lastTry);
    }

    // Protocol 2: POST each waiting message in order. The HTTP response is the ack.
    async function flushOverHttp(includeFailed) {
      if (flushing) { flushAgain = true; return; }
      flushing = true;
      try {
        do {
          flushAgain = false;
          for (const entry of store.outboxEntries()) {
            if (disposed || !isOnline()) return;
            if (entry.permanent || (entry.failed && !includeFailed)) continue;
            if (entry.failed) store.retry(entry.client_msg_id);
            const firstTry = entry.tries === 0;
            const startedAt = Date.now();
            store.touchOutbox(entry.client_msg_id, connSeq);
            try {
              const saved = await postMessage({
                group_id: entry.group_id,
                client_msg_id: entry.client_msg_id,
                content: entry.content,
                sent_at: entry.sent_at,
              });
              // Timed here, not on the stream: the server pushes the echo on /stream
              // before it answers this POST.
              if (firstTry) store.recordLatency("sse", Date.now() - startedAt);
              store.ack({ client_msg_id: saved.client_msg_id, message_id: saved.message_id, time_sent: saved.time_sent });
              store.ingest([saved]);
            } catch (err) {
              if (err.status === 403 || err.status === 422) {
                store.fail(entry.client_msg_id, { permanent: true, reason: err.message });
              } else if (err.status >= 500) {
                store.fail(entry.client_msg_id, { reason: "The server could not save this message" });
              } else {
                return; // network problem: keep the rest in the outbox; reconnect or the timer retries
              }
            }
          }
          includeFailed = false;
        } while (flushAgain);
      } finally {
        flushing = false;
      }
    }

    // reconnect=true: a new connection, so (re)send everything still waiting, failed ones too.
    // Otherwise only messages this connection has not carried yet (a new send).
    function flushOutbox({ reconnect = false } = {}) {
      if (!isOnline()) return;
      if (protocol === "sse") { flushOverHttp(reconnect); return; }
      for (const entry of store.outboxEntries()) {
        if (entry.permanent) continue;
        if (entry.failed && !reconnect) continue;
        if (!reconnect && entry.conn === connSeq) continue; // already on the wire, waiting for its ack
        if (entry.failed) store.retry(entry.client_msg_id);
        transmit(entry);
      }
    }

    // Read receipts waiting to be told to the server (e.g. read while offline).
    const pendingReads = new Map();
    function flushReads() {
      if (!isOnline()) return;
      for (const [groupId, messageId] of pendingReads) {
        if (protocol === "ws") {
          if (conn.send({ type: "read", group_id: groupId, message_id: messageId })) pendingReads.delete(groupId);
        } else {
          pendingReads.delete(groupId);
          postRead(groupId, messageId).catch(() => {
            if (!pendingReads.has(groupId)) pendingReads.set(groupId, messageId);
          });
        }
      }
    }

    // ---- incoming frames (same JSON on both protocols) ----

    function onFrame(frame) {
      switch (frame.type) {
        case "ack":
          onAcked(frame);
          break;
        case "message":
          finishTransitionNow();
          store.ingest([frame.message]);
          // They just sent something, so they are online right now.
          store.setPresence(frame.message.sender_id, true);
          break;
        case "sync_batch":
          store.ingest(frame.messages);
          // Batch was full: ask for the next one. (SSE does this loop on the server.)
          if (frame.has_more && protocol === "ws") conn?.send({ type: "sync", after_id: store.getState().lastId });
          break;
        case "presence":
          store.setPresence(frame.user_id, frame.online);
          break;
        case "error":
          if (frame.client_msg_id) {
            store.fail(frame.client_msg_id, {
              permanent: frame.code === "not_member",
              reason: frame.detail,
            });
          } else {
            console.warn("[chat] server rejected a frame:", frame.code, frame.detail);
          }
          break;
        case "pong":
          clearTimeout(pongTimer);
          store.setRtt(Math.round(performance.now() - pingStartedAt));
          break;
        default:
          break;
      }
    }

    // ---- keep-alive ----

    function sendPing() {
      if (!isOnline()) return;
      if (protocol === "ws") {
        pingStartedAt = performance.now();
        conn.send({ type: "ping" });
        clearTimeout(pongTimer);
        pongTimer = setTimeout(() => conn?.close(), PONG_TIMEOUT_MS);
      } else {
        // SSE has no ping frame; measure one plain HTTP round trip instead.
        pingServer(PONG_TIMEOUT_MS).then((r) => !disposed && r.ok && store.setRtt(r.ms));
      }
    }

    // ---- connect / reconnect ----

    function connect() {
      if (disposed) return;
      clearTimeout(retryTimer);
      retryTimer = null;
      const seq = ++connSeq;
      let opened = false;
      store.setStatus("connecting");

      const handlers = {
        onOpen() {
          if (seq !== connSeq || disposed) return;
          opened = true;
          attempt = 0;
          failedBeforeOpen = 0;
          store.setStatus("online");
          if (protocol === "ws") {
            // Catch up first, then resend anything not acked. Same socket = same order.
            conn.send({ type: "sync", after_id: store.getState().lastId });
          }
          flushOutbox({ reconnect: true });
          flushReads();
          sendPing();
          clearInterval(pingTimer);
          pingTimer = setInterval(sendPing, PING_EVERY_MS);
        },
        onFrame(frame) {
          if (seq === connSeq && !disposed) onFrame(frame);
        },
        onClose() {
          if (seq !== connSeq || disposed) return;
          conn = null;
          clearInterval(pingTimer);
          clearTimeout(pongTimer);
          store.clearPresence(); // we can no longer hear presence changes
          store.setStatus("offline");
          if (!opened && ++failedBeforeOpen >= 2) checkSession();
          scheduleReconnect();
        },
      };

      conn = protocol === "ws"
        ? openWebSocket(token, handlers)
        : openEventStream(token, store.getState().lastId, handlers);
    }

    function scheduleReconnect() {
      if (disposed || retryTimer) return;
      const base = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt);
      const delay = base * (0.8 + Math.random() * 0.4); // jitter: phones don't all retry at once
      attempt += 1;
      retryTimer = setTimeout(connect, delay);
    }

    // A connection that keeps failing before it opens may mean the token expired. A REST call
    // tells us for sure: api() logs the user out on a 401.
    function checkSession() {
      getMe().catch((err) => {
        if (err.status === 401) logout();
      });
    }

    // Phones kill sockets when the screen locks or Wi-Fi changes. Reconnect at once on wake.
    function wake() {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      if (!conn) { attempt = 0; connect(); } else sendPing();
    }
    function wentOffline() {
      conn?.close();
    }

    window.addEventListener("online", wake);
    window.addEventListener("offline", wentOffline);
    document.addEventListener("visibilitychange", wake);

    // Resend anything that has waited too long for its ack (a lost frame, a half-dead link).
    resendTimer = setInterval(() => {
      if (!isOnline()) return;
      if (protocol === "sse") { flushOverHttp(false); return; }
      const now = Date.now();
      for (const entry of store.outboxEntries()) {
        if (!entry.failed && now - entry.lastTry > RESEND_AFTER_MS) transmit(entry);
      }
    }, 3000);

    linkRef.current = {
      isOnline,
      flushOutbox,
      queueRead(groupId, messageId) {
        pendingReads.set(groupId, messageId);
        flushReads();
      },
    };

    connect();

    return () => {
      disposed = true;
      linkRef.current = null;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      clearTimeout(pongTimer);
      clearInterval(resendTimer);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", wentOffline);
      document.removeEventListener("visibilitychange", wake);
      conn?.close();
      store.flush();
      store.setStatus("connecting");
    };
  }, [token, protocol, store, logout]);

  // Save right away when the tab is closed or the phone switches apps.
  useEffect(() => {
    const save = () => store.flush();
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [store]);

  // ---------------------------------------------------------------- actions

  const send = useCallback((groupId, text) => {
    const content = text.trim();
    if (!content) return;
    finishTransitionNow();
    // The outbox entry (and its UUID) is created exactly once; every resend reuses it.
    store.addPending({
      client_msg_id: uuidv4(),
      group_id: Number(groupId),
      content,
      sent_at: new Date().toISOString(),
    });
    linkRef.current?.flushOutbox();
  }, [store]);

  const markRead = useCallback((groupId, messageId) => {
    if (store.markReadLocal(Number(groupId), messageId)) {
      linkRef.current?.queueRead(Number(groupId), messageId);
    }
  }, [store]);

  const retry = useCallback((clientMsgId) => {
    store.retry(clientMsgId);
    linkRef.current?.flushOutbox();
  }, [store]);

  // Older messages over REST (scrolling up, or a chat this phone has never cached).
  const loadOlder = useCallback(async (groupId, limit = 50) => {
    const gid = Number(groupId);
    const list = store.getState().messagesByGroup[gid] || [];
    const oldest = list.find((m) => m.message_id != null)?.message_id;
    const page = await getHistory(gid, { beforeId: oldest ?? 2147483647, limit });
    const added = store.ingest(page, { advance: false });
    if (page.length < limit) store.markHistoryEnd(gid);
    return added; // how many messages were new to this phone
  }, [store]);

  // ---------------------------------------------------------------- derived values

  // Add the "read" state: my sent message is read once the others' read position passed it.
  const readCache = useRef(new Map());
  const messagesByGroup = useMemo(() => {
    const out = {};
    for (const [gid, list] of Object.entries(state.messagesByGroup)) {
      const peer = state.peerReadUpTo[gid];
      if (peer == null) { out[gid] = list; continue; }
      const hit = readCache.current.get(gid);
      if (hit && hit.list === list && hit.peer === peer) { out[gid] = hit.out; continue; }
      const mapped = list.map((m) => (m.sender_id === userId && m.state === "sent" && m.message_id <= peer
        ? { ...m, state: "read" } : m));
      readCache.current.set(gid, { list, peer, out: mapped });
      out[gid] = mapped;
    }
    return out;
  }, [state.messagesByGroup, state.peerReadUpTo, userId]);

  // Unread = messages from others after my read position.
  const unreadByGroup = useMemo(() => {
    const out = {};
    for (const [gid, list] of Object.entries(state.messagesByGroup)) {
      const readTo = state.readUpTo[gid];
      const hint = state.unreadHints[gid];
      const after = readTo ?? hint?.afterId ?? 0;
      let n = 0;
      for (const m of list) if (m.sender_id !== userId && m.message_id > after) n += 1;
      out[gid] = readTo == null && hint ? hint.count + n : n;
    }
    for (const [gid, hint] of Object.entries(state.unreadHints)) {
      if (out[gid] == null) out[gid] = hint.count;
    }
    return out;
  }, [state.messagesByGroup, state.readUpTo, state.unreadHints, userId]);

  const value = useMemo(() => ({
    // the contract
    status: state.status,
    messagesByGroup,
    send,
    markRead,
    protocol,
    setProtocol,
    onlineUserIds: state.onlineUserIds,
    // extras used by the screens
    me: userId,
    rtt: state.rtt,
    lastId: state.lastId,
    unreadByGroup,
    readUpTo: state.readUpTo,
    historyEnd: state.historyEnd,
    pendingCount: state.outboxSize,
    latency: state.latency,
    retry,
    discard: store.discard,
    loadOlder,
    seedRead: store.seedRead,
    setPeerRead: store.setPeerRead,
    setPresence: store.setPresence,
    resetLatency: store.resetLatency,
  }), [state, messagesByGroup, unreadByGroup, send, markRead, protocol, setProtocol, userId, retry, loadOlder, store]);

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}
