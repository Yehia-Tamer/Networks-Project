// The transports the server speaks, in the order the metrics page lists them.
// Colours live in metrics.css (--p-ws, --p-sse, --p-rtc, --p-tcp, --p-udp).
//   ws, sse, rtc  the phone app's three options (rtc = UDP over a WebRTC data channel)
//   tcp, udp      the terminal client's raw sockets (tools/relay_cli.py)
export const PROTOCOLS = ["ws", "sse", "rtc", "tcp", "udp"];

export const PROTOCOL_NAMES = {
  ws: "WebSocket",
  sse: "SSE + POST",
  rtc: "UDP (app)",
  tcp: "Raw TCP",
  udp: "Raw UDP",
};
