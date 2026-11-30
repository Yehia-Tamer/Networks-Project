// The two application-layer protocols, wrapped so the rest of the app treats them the same.
//
//   Protocol 1  WebSocket  ws://<laptop>:8000/ws?token=...
//               One TCP connection, both directions. We send JSON frames (send, sync, read,
//               ping) and receive frames (ack, message, sync_batch, presence, error, pong).
//
//   Protocol 2  SSE        GET http://<laptop>:8000/stream?token=...&after_id=...
//               One long HTTP response the server keeps writing events into. One-way only,
//               so sending is a normal POST /messages (see useChat.js).
//
// Browsers cannot put an Authorization header on a WebSocket or an EventSource, which is why
// the token travels in the URL for these two.
//
// Each opener returns { send(frame), close() } and reports through the same three callbacks:
//   onOpen()   the connection is up
//   onFrame(f) one parsed JSON frame from the server
//   onClose()  the connection is gone (for any reason); the caller decides when to retry
//
// Owner: Yehia
import { API_URL, WS_URL } from "../config";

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
