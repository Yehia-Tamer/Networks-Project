// The application-layer protocols, wrapped so the rest of the app treats them the same.
//
//   Protocol 1  WebSocket  ws://<laptop>:8000/ws?token=...
//               One TCP connection, both directions. We send JSON frames (send, sync, read,
//               ping) and receive frames (ack, message, sync_batch, presence, error, pong).
//
//   Protocol 2  SSE        GET http://<laptop>:8000/stream?token=...&after_id=...
//               One long HTTP response the server keeps writing events into. One-way only,
//               so sending is a normal POST /messages (see useChat.js).
//
//   Bonus      UDP        a WebRTC data channel to the laptop (openRtc below). The only way a
//                         browser can send UDP. Unordered and never retransmitted, so packets
//                         really can be lost: useChat.jsx adds acks, resends and resyncs.
//
// Browsers cannot put an Authorization header on a WebSocket or an EventSource, which is why
// the token travels in the URL for these two. (The UDP option logs in with a normal POST.)
//
// Each opener returns { send(frame), close() } and reports through the same three callbacks:
//   onOpen()   the connection is up
//   onFrame(f) one parsed JSON frame from the server
//   onClose()  the connection is gone (for any reason); the caller decides when to retry
//
// Owner: Yehia
import { API_URL, WS_URL } from "../config";
import { postRtcOffer } from "../api/endpoints";

export function openWebSocket(token, { onOpen, onFrame, onClose }) {
  const ws = new WebSocket(`${WS_URL}/ws?token=${encodeURIComponent(token)}`);
  let closed = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    onClose();
  };

  ws.onopen = () => onOpen();
  ws.onmessage = (event) => {
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; } // not JSON: ignore it
    onFrame(frame);
  };
  ws.onerror = () => {}; // always followed by onclose
  ws.onclose = finish;

  return {
    send(frame) {
      if (ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(frame));
      return true;
    },
    // Report the close right away: on a dead Wi-Fi link the browser can take a long time to
    // fire onclose itself, and we want to start reconnecting now.
    close() {
      ws.onopen = ws.onmessage = ws.onclose = null;
      try { ws.close(); } catch { /* already closed */ }
      finish();
    },
  };
}

// Every event name the server can write on the stream (same "type" values as the WebSocket).
const SSE_EVENTS = ["message", "sync_batch", "presence", "ack", "error", "pong"];

export function openEventStream(token, afterId, { onOpen, onFrame, onClose }) {
  const url = `${API_URL}/stream?token=${encodeURIComponent(token)}&after_id=${afterId}`;
  const es = new EventSource(url);
  let closed = false;

  const finish = () => {
    if (closed) return;
    closed = true;
    es.close(); // stop EventSource's own auto-retry: it would reuse the old after_id
    onClose();
  };

  es.onopen = () => onOpen();
  for (const type of SSE_EVENTS) {
    es.addEventListener(type, (event) => {
      // "error" is also what EventSource fires when the connection breaks; those have no data.
      if (type === "error" && !event.data) return;
      try { onFrame(JSON.parse(event.data)); } catch { /* ignore bad event */ }
    });
  }
  es.onerror = (event) => {
    if (!event.data) finish();
  };

  return {
    send: () => false, // one-way: sending goes through POST /messages
    close: finish,
  };
}

// ---------------------------------------------------------------- the UDP option (WebRTC)

const RTC_CONNECT_TIMEOUT_MS = 12000;
const ICE_GATHER_WAIT_MS = 1500;

// Wait until the browser has listed its own addresses in the offer (or give up after a moment:
// the laptop can also find us from the first packet we send it).
function iceGatheringDone(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => { if (pc.iceGatheringState === "complete") { clearTimeout(t); resolve(); } };
    const t = setTimeout(resolve, ICE_GATHER_WAIT_MS);
    pc.addEventListener("icegatheringstatechange", done);
  });
}

// Connecting: 1. make an offer (our addresses and keys), 2. POST it to /rtc/offer over normal
// HTTP, 3. apply the laptop's answer. The browser then connects over UDP and opens the channel.
// onFail(message) explains a failure the user can fix (e.g. the server has no WebRTC library).
export function openRtc(_token, { onOpen, onFrame, onClose, onFail }) {
  let closed = false;
  const pc = new RTCPeerConnection({ iceServers: [] }); // same Wi-Fi: no STUN/TURN servers needed
  // ordered: false and maxRetransmits: 0 = plain UDP behaviour: no ordering, no retransmission.
  const channel = pc.createDataChannel("relay", { ordered: false, maxRetransmits: 0 });

  const finish = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    try { channel.close(); } catch { /* already closed */ }
    try { pc.close(); } catch { /* already closed */ }
    onClose();
  };
  const timer = setTimeout(finish, RTC_CONNECT_TIMEOUT_MS);

  channel.onopen = () => { clearTimeout(timer); onOpen(); };
  channel.onmessage = (event) => {
    let frame;
    try { frame = JSON.parse(event.data); } catch { return; }
    onFrame(frame);
  };
  channel.onclose = finish;
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "failed" || pc.connectionState === "closed") finish();
  };

  (async () => {
    try {
      await pc.setLocalDescription(await pc.createOffer());
      await iceGatheringDone(pc);
      const answer = await postRtcOffer({ sdp: pc.localDescription.sdp, type: "offer" });
      if (!closed) await pc.setRemoteDescription(answer);
    } catch (err) {
      if (err.status === 501) onFail?.(err.message);
      finish();
    }
  })();

  return {
    send(frame) {
      if (channel.readyState !== "open") return false;
      channel.send(JSON.stringify(frame));
      return true;
    },
    close: finish,
  };
}
