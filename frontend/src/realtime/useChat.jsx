// useChat(): the ONLY code that talks to /ws or /stream (team guide, "React contract").
// Screens read what it returns and never open sockets themselves.
//
//   status            "connecting" | "online" | "offline"
//   messagesByGroup   groupId -> messages to draw, oldest first, each with state
//                     "sending" | "sent" | "read" (and "failed" if the server refused it),
//                     already decrypted, with reactions and reply previews attached (view.js)
//   send(groupId, text, { replyToId }), react(groupId, messageId, emoji), markRead(groupId, messageId)
//   typing(groupId)   call while the user types; typingByGroup[groupId] = who is typing there
//   protocol, setProtocol("ws" | "sse" | "rtc")   the comparison switch ("rtc" = UDP, bonus)
//   e2e, setE2E(true | false)             encrypt what I send (bonus feature, second comparison)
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
//   Encryption     a message to be encrypted waits in the outbox as plain text until it is
//                  sealed with the chat key (sealOutbox); from then on every resend carries the
//                  same ciphertext. Nothing unsealed is ever transmitted.
//
// The UDP option ("rtc", a WebRTC data channel with no retransmission) can lose or reorder any
// packet, so on it we add what TCP would otherwise give us:
//   lost send       resent after 1.5 s without an ack instead of 10 s (same client_msg_id)
//   lost message    every frame from the server has a packet number `pkt`; a jump means
//                   something went missing, so we ask for a `sync` from `safeLastId`, the newest
//                   id up to which we are sure we hold everything
//   lost sync_batch the `sync` is asked again after 2 s without an answer
//   lost read       resent every 2 s until the server echoes our own receipt back
//   lost pong       the link is only called dead after 3 missed pongs in a row
// Typing and presence stay best effort: losing one is harmless or fixed by the next one.
//
// Owner: Yehia
import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
} from "react";
import { v4 as uuidv4 } from "uuid"; // crypto.randomUUID() only works on HTTPS/localhost, not on http://192.168.x.x
import { useAuth } from "../auth/AuthContext";
import { getHistory, getMe, postMessage, postRead, postTyping } from "../api/endpoints";
import { pingServer } from "../api/client";
import { aadFor, encryptMessage } from "../crypto/e2e";
import { createKeyring } from "../crypto/keyring";
import { createChatStore } from "./store";
import { openEventStream, openRtc, openWebSocket } from "./transports";
import { loadJSON, prefKey, saveJSON } from "./storage";
import { buildChatView, decode } from "./view";
import { finishTransitionNow } from "../motion/viewTransition";

const PING_EVERY_MS = 15000;     // keep-alive + round-trip measurement
const PONG_TIMEOUT_MS = 8000;    // no pong by then = the link is dead, reconnect
const RESEND_AFTER_MS = 10000;   // no ack by then = resend (safe: same client_msg_id)
const MAX_BACKOFF_MS = 15000;
const TYPING_EVERY_MS = 2500;    // while typing, tell the others at most this often

// The UDP option's reliability timers (see the comment at the top).
const RTC_RESEND_AFTER_MS = 1500;
const RTC_PING_EVERY_MS = 4000;  // also how soon a lost LAST message is noticed (pong's pkt jumps)
const RTC_MISSED_PONGS = 3;
const SYNC_RETRY_MS = 2000;
const READ_RESEND_MS = 2000;

const ChatContext = createContext(null);

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used inside <ChatProvider>");
  return ctx;
}

// The fields of a `send` frame / POST /messages body for one outbox entry. kind and
// reply_to_id are left out when they have their default value, so a plain text message is
// byte-for-byte the same as before (fair protocol comparisons).
function wireFields(entry) {
  const out = {
    client_msg_id: entry.client_msg_id,
    group_id: entry.group_id,
    content: entry.content,
    sent_at: entry.sent_at,
  };
  if (entry.kind && entry.kind !== "text") out.kind = entry.kind;
  if (entry.reply_to_id != null) out.reply_to_id = entry.reply_to_id;
  return out;
}

export function ChatProvider({ children }) {
  const { token, user, logout } = useAuth();
  const userId = user.user_id;
  const store = useMemo(() => createChatStore(userId), [userId]);
  const state = useSyncExternalStore(store.subscribe, store.getState);
  const keyring = useMemo(() => createKeyring(userId), [userId]);
  const keyVersion = useSyncExternalStore(keyring.subscribe, keyring.getVersion);

  const [protocol, setProtocolState] = useState(() => loadJSON(prefKey("protocol"), "ws"));
  const setProtocol = useCallback((p) => {
    saveJSON(prefKey("protocol"), p);
    setProtocolState(p);
  }, []);

  // Encrypt what I send? On by default; turn it off to measure the difference.
  const [e2e, setE2EState] = useState(() => loadJSON(prefKey("e2e"), true));
  const setE2E = useCallback((on) => {
    saveJSON(prefKey("e2e"), on);
    setE2EState(on);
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
    let sealing = false;

    const framed = protocol !== "sse"; // WebSocket and UDP send frames on the link itself
    const udp = protocol === "rtc";
    // UDP reliability state, reset on every new connection.
    let expectPkt = 1;          // the packet number we expect next from the server
    let safeLastId = 0;         // we hold every message up to this id for sure
    let resyncing = false;      // a sync is running to fill a gap (or the first catch-up)
    let gapDuringResync = false;
    let syncSentAt = 0;         // when the unanswered sync went out (0 = none waiting)
    let syncAfter = 0;
    let missedPongs = 0;
    const readSentAt = new Map(); // groupId -> when we last sent that read (UDP resends)

    const isOnline = () => conn != null && store.getState().status === "online";

    function requestSync(afterId) {
      syncAfter = afterId;
      syncSentAt = Date.now();
      conn?.send({ type: "sync", after_id: afterId });
    }

    // ---- encryption: seal waiting messages, oldest first ----

    async function sealOutbox() {
      if (sealing) return;
      sealing = true;
      try {
        for (const entry of store.outboxEntries()) {
          if (disposed) return;
          if (!entry.seal || entry.failed) continue;
          try {
            const { version, key } = await keyring.forSending(entry.group_id);
            const started = performance.now();
            const wire = encryptMessage(key, version, entry.content, aadFor({ ...entry, sender_id: userId }));
            store.sealEntry(entry.client_msg_id, wire, {
              encryptMs: performance.now() - started,
              plainBytes: new TextEncoder().encode(entry.content).length,
            });
          } catch (err) {
            if (err.status === 403) {
              store.fail(entry.client_msg_id, { permanent: true, reason: "You are not a member of this chat" });
              continue;
            }
            return; // offline or no key yet: keep it (and everything after it) for later
          }
        }
      } finally {
        sealing = false;
      }
    }

    // ---- sending (both protocols) ----

    // Put one outbox message on the open socket. touchOutbox records which connection carried
    // it, so the same message is not sent twice on one connection unless its ack is overdue.
    function transmit(entry) {
      store.touchOutbox(entry.client_msg_id, connSeq);
      return conn.send({ type: "send", ...wireFields(entry) });
    }

    // WebSocket ack. The server always sends the ack before echoing the message, so the
    // outbox entry is still there to time. Only first attempts are timed, so a resend does
    // not distort the measurement.
    function onAcked(ack) {
      const entry = store.ack(ack);
      if (entry && entry.tries === 1 && entry.lastTry) {
        store.recordLatency(udp ? "rtc" : "ws", Date.now() - timedFrom(entry, entry.lastTry), entry.plain != null);
      }
    }

    // Where the stopwatch starts: the tap on send (sent_at), so plain and encrypted messages are
    // measured the same way, screen update and encryption included. A plain message used to leave
    // before the chat redrew and an encrypted one after, which made plain look slower. A message
    // that waited in the outbox (sent while offline) is timed from when it actually left instead.
    function timedFrom(entry, leftAt) {
      const tapped = Date.parse(entry.sent_at);
      return Number.isFinite(tapped) && leftAt - tapped >= 0 && leftAt - tapped < 2000 ? tapped : leftAt;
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
            if (entry.seal) break; // not encrypted yet: it, and everything after it, waits
            if (entry.failed) store.retry(entry.client_msg_id);
            const firstTry = entry.tries === 0;
            const startedAt = Date.now();
            store.touchOutbox(entry.client_msg_id, connSeq);
            try {
              const saved = await postMessage(wireFields(entry));
              // Timed here, not on the stream: the server pushes the echo on /stream
              // before it answers this POST.
              if (firstTry) store.recordLatency("sse", Date.now() - timedFrom(entry, startedAt), entry.plain != null);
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
    function flushNow({ reconnect = false } = {}) {
      if (!isOnline()) return;
      if (protocol === "sse") { flushOverHttp(reconnect); return; }
      for (const entry of store.outboxEntries()) {
        if (entry.permanent) continue;
        if (entry.failed && !reconnect) continue;
        if (entry.seal) break; // keep the order: nothing overtakes a message still being encrypted
        if (!reconnect && entry.conn === connSeq) continue; // already on the wire, waiting for its ack
        if (entry.failed) store.retry(entry.client_msg_id);
        transmit(entry);
      }
    }

    // Encrypt whatever needs it, then send. Plain messages behind an encrypted one wait for it.
    function flushOutbox(opts) {
      if (store.outboxEntries().some((e) => e.seal && !e.failed)) {
        flushNow(opts); // anything before the first one to seal can go now
        sealOutbox().then(() => !disposed && flushNow(opts));
      } else {
        flushNow(opts);
      }
    }

    // Read receipts waiting to be told to the server (e.g. read while offline).
    const pendingReads = new Map();
    function flushReads() {
      if (!isOnline()) return;
      for (const [groupId, messageId] of pendingReads) {
        if (framed) {
          if (conn.send({ type: "read", group_id: groupId, message_id: messageId })) {
            // UDP: keep it until our own receipt comes back (it may be lost on the way).
            if (udp) readSentAt.set(groupId, Date.now());
            else pendingReads.delete(groupId);
          }
        } else {
          pendingReads.delete(groupId);
          postRead(groupId, messageId).catch(() => {
            if (!pendingReads.has(groupId)) pendingReads.set(groupId, messageId);
          });
        }
      }
    }

    // "I am typing": best effort, never queued (it is stale a few seconds later).
    const lastTyping = new Map();
    function sendTyping(groupId) {
      if (!isOnline()) return;
      const now = Date.now();
      if (now - (lastTyping.get(groupId) ?? 0) < TYPING_EVERY_MS) return;
      lastTyping.set(groupId, now);
      if (framed) conn.send({ type: "typing", group_id: groupId });
      else postTyping(groupId).catch(() => {});
    }

    // ---- incoming frames (same JSON on both protocols) ----

    // UDP: check the packet number before anything else.
    function checkPacketNumber(pkt) {
      if (pkt > expectPkt) {
        store.noteUdp({ lost: pkt - expectPkt });
        if (resyncing) gapDuringResync = true;
        else {
          resyncing = true;
          gapDuringResync = false;
          store.noteUdp({ resyncs: 1 });
          requestSync(safeLastId); // everything after the last point where we had it all
        }
      } else if (pkt < expectPkt) {
        store.noteUdp({ late: 1, lost: -1 }); // counted as lost, then it came after all
      }
      if (pkt >= expectPkt) expectPkt = pkt + 1;
    }

    function onFrame(frame) {
      if (udp && typeof frame.pkt === "number") checkPacketNumber(frame.pkt);
      handleFrame(frame);
      if (udp && !resyncing) safeLastId = store.getState().lastId;
    }

    function handleFrame(frame) {
      switch (frame.type) {
        case "ack":
          onAcked(frame);
          break;
        case "message":
          finishTransitionNow();
          store.ingest([frame.message]);
          store.noteLive(frame.message);
          // They just sent something, so they are online right now.
          store.setPresence(frame.message.sender_id, true);
          if (frame.message.kind === "system") keyring.invalidate(frame.message.group_id);
          break;
        case "sync_batch":
          store.ingest(frame.messages);
          if (!frame.has_more) {
            store.syncFinished();
            syncSentAt = 0;
            if (udp && resyncing) {
              if (gapDuringResync) { gapDuringResync = false; store.noteUdp({ resyncs: 1 }); requestSync(safeLastId); }
              else resyncing = false; // nothing missing any more
            }
          } else if (framed) {
            // Batch was full (or cut to fit one UDP packet): ask for the next one, after the
            // last id IN this batch. (SSE does this loop on the server.)
            requestSync(frame.messages.at(-1)?.message_id ?? syncAfter);
          }
          break;
        case "presence":
          store.setPresence(frame.user_id, frame.online);
          if (!frame.online) for (const gid of Object.keys(store.getState().typing)) store.setTyping(Number(gid), frame.user_id, false);
          break;
        case "read":
          store.applyReadReceipt(frame);
          if (frame.user_id === userId && (pendingReads.get(frame.group_id) ?? Infinity) <= frame.message_id) {
            pendingReads.delete(frame.group_id); // UDP: the server has it
            readSentAt.delete(frame.group_id);
          }
          break;
        case "typing":
          store.setTyping(frame.group_id, frame.user_id);
          break;
        case "error":
          if (frame.client_msg_id) {
            store.fail(frame.client_msg_id, {
              permanent: frame.code === "not_member" || frame.code === "bad_reference",
              reason: frame.detail,
            });
          } else {
            console.warn("[chat] server rejected a frame:", frame.code, frame.detail);
          }
          break;
        case "pong":
          clearTimeout(pongTimer);
          missedPongs = 0;
          store.setRtt(Math.round(performance.now() - pingStartedAt));
          break;
        default:
          break;
      }
    }

    // ---- keep-alive ----

    function sendPing() {
      if (!isOnline()) return;
      if (framed) {
        pingStartedAt = performance.now();
        conn.send({ type: "ping" });
        clearTimeout(pongTimer);
        pongTimer = setTimeout(() => {
          // On UDP one lost pong means nothing; several in a row mean the link is gone.
          if (udp && ++missedPongs < RTC_MISSED_PONGS) return;
          conn?.close();
        }, udp ? RTC_PING_EVERY_MS - 200 : PONG_TIMEOUT_MS);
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
          store.setLinkError("");
          store.setStatus("online");
          if (framed) {
            // Catch up first, then resend anything not acked. Same socket = same order.
            // (On UDP the catch-up counts as a resync: it is checked and asked again if lost.)
            expectPkt = 1;
            safeLastId = store.getState().lastId;
            resyncing = udp;
            gapDuringResync = false;
            missedPongs = 0;
            requestSync(store.getState().lastId);
          }
          flushOutbox({ reconnect: true });
          flushReads();
          sendPing();
          clearInterval(pingTimer);
          pingTimer = setInterval(sendPing, udp ? RTC_PING_EVERY_MS : PING_EVERY_MS);
        },
        onFail(message) {
          if (seq === connSeq && !disposed) store.setLinkError(message);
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

      if (protocol === "ws") conn = openWebSocket(token, handlers);
      else if (protocol === "rtc") conn = openRtc(token, handlers);
      else conn = openEventStream(token, store.getState().lastId, handlers);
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

    // Resend anything that has waited too long for its ack (a lost frame, a half-dead link),
    // and retry sealing messages that could not be encrypted yet (offline when sent).
    // On UDP this runs every 0.5 s and also retries lost syncs and reads.
    resendTimer = setInterval(() => {
      if (!isOnline()) return;
      const now = Date.now();
      if (udp) {
        if (syncSentAt && now - syncSentAt > SYNC_RETRY_MS) { store.noteUdp({ syncRetries: 1 }); requestSync(syncAfter); }
        for (const [groupId, messageId] of pendingReads) {
          if (now - (readSentAt.get(groupId) ?? 0) > READ_RESEND_MS && conn.send({ type: "read", group_id: groupId, message_id: messageId })) {
            if (readSentAt.has(groupId)) store.noteUdp({ readResends: 1 });
            readSentAt.set(groupId, now);
          }
        }
      }
      if (store.outboxEntries().some((e) => e.seal && !e.failed)) { flushOutbox(); return; }
      if (protocol === "sse") { flushOverHttp(false); return; }
      const resendAfter = udp ? RTC_RESEND_AFTER_MS : RESEND_AFTER_MS;
      for (const entry of store.outboxEntries()) {
        if (entry.seal) break;
        if (!entry.failed && !entry.permanent && now - entry.lastTry > resendAfter) {
          if (udp) store.noteUdp({ resends: 1 });
          transmit(entry);
        }
      }
    }, udp ? 500 : 3000);

    linkRef.current = {
      isOnline,
      flushOutbox,
      sendTyping,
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
  }, [token, protocol, store, keyring, userId, logout]);

  // Save right away when the tab is closed or the phone switches apps.
  useEffect(() => {
    const save = () => store.flush();
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, [store]);

  // ---------------------------------------------------------------- actions

  // Put one message in the outbox (its UUID is made exactly once; every resend reuses it).
  // With encryption on, it is marked to be sealed before it may leave the phone.
  const enqueue = useCallback((groupId, content, { kind = "text", replyToId = null } = {}) => {
    finishTransitionNow();
    store.addPending({
      client_msg_id: uuidv4(),
      group_id: Number(groupId),
      content,
      sent_at: new Date().toISOString(),
      kind,
      reply_to_id: replyToId,
      seal: e2e && keyring.isUnlocked(),
    });
    linkRef.current?.flushOutbox();
  }, [store, keyring, e2e]);

  const send = useCallback((groupId, text, { replyToId = null } = {}) => {
    const content = text.trim();
    if (!content) return;
    enqueue(groupId, content, { replyToId });
  }, [enqueue]);

  const markRead = useCallback((groupId, messageId) => {
    if (store.markReadLocal(Number(groupId), messageId)) {
      linkRef.current?.queueRead(Number(groupId), messageId);
    }
  }, [store]);

  const typing = useCallback((groupId) => linkRef.current?.sendTyping(Number(groupId)), []);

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

  // Decrypt, fold reactions onto their messages, attach replies and read ticks (view.js).
  // Each chat is rebuilt only when its messages, its read position or the keys changed.
  const viewCache = useRef(new Map());
  const decrypt = useCallback((m) => keyring.decrypt(m), [keyring]);
  const messagesByGroup = useMemo(() => {
    const out = {};
    for (const [gid, list] of Object.entries(state.messagesByGroup)) {
      const peer = state.peerReadUpTo[gid];
      const hit = viewCache.current.get(gid);
      if (hit && hit.list === list && hit.peer === peer && hit.keys === keyVersion) { out[gid] = hit.out; continue; }
      const built = buildChatView(list, { me: userId, decrypt, peerReadUpTo: peer });
      viewCache.current.set(gid, { list, peer, keys: keyVersion, out: built });
      out[gid] = built;
    }
    return out;
  }, [state.messagesByGroup, state.peerReadUpTo, keyVersion, decrypt, userId]);

  // Toggle my reaction: the same emoji again takes it back ("-").
  const react = useCallback((groupId, messageId, emoji) => {
    const target = (messagesByGroup[groupId] || []).find((m) => m.message_id === messageId);
    const next = target?.myReaction === emoji ? "-" : emoji;
    enqueue(groupId, next, { kind: "reaction", replyToId: messageId });
  }, [enqueue, messagesByGroup]);

  // One message's text, for places outside a chat (the chat list's preview from GET /groups).
  const decodeOne = useCallback((m) => (m ? { ...m, ...decode(m, decrypt) } : m), [decrypt]);

  // Unread = text messages from others after my read position. While the server's count is
  // still waiting for the catch-up (unreadHints), show that count as it is.
  const unreadByGroup = useMemo(() => {
    const out = { ...state.unreadHints };
    for (const [gid, list] of Object.entries(state.messagesByGroup)) {
      if (gid in state.unreadHints) continue;
      const after = state.readUpTo[gid] ?? 0;
      let n = 0;
      for (const m of list) if (m.sender_id !== userId && m.message_id > after && (m.kind || "text") === "text") n += 1;
      out[gid] = n;
    }
    return out;
  }, [state.messagesByGroup, state.readUpTo, state.unreadHints, userId]);

  // groupId -> ids of the people typing there right now.
  const typingByGroup = useMemo(() => {
    const out = {};
    for (const [gid, users] of Object.entries(state.typing)) {
      const ids = Object.keys(users).map(Number);
      if (ids.length) out[gid] = ids;
    }
    return out;
  }, [state.typing]);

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
    typingByGroup,
    typing,
    react,
    readUpTo: state.readUpTo,
    historyEnd: state.historyEnd,
    pendingCount: state.outboxSize,
    latency: state.latency,
    cryptoStats: state.crypto,
    udpStats: state.udp,
    linkError: state.linkError,
    lastIncoming: state.lastIncoming,
    lastSystem: state.lastSystem,
    retry,
    discard: store.discard,
    loadOlder,
    seedRead: store.seedRead,
    seedPeerReads: store.seedPeerReads,
    setPresence: store.setPresence,
    resetLatency: store.resetLatency,
    // end-to-end encryption
    e2e,
    setE2E,
    keyring,
    keyVersion,
    decodeOne,
  }), [state, messagesByGroup, unreadByGroup, typingByGroup, send, markRead, typing, react, protocol, setProtocol,
    userId, retry, loadOlder, store, e2e, setE2E, keyring, keyVersion, decodeOne]);

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}
