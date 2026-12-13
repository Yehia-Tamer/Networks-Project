// The four transports the server speaks, in the order the metrics page lists them.
// Colours live in metrics.css (--p-ws, --p-sse, --p-tcp, --p-udp).
export const PROTOCOLS = ["ws", "sse", "tcp", "udp"];

export const PROTOCOL_NAMES = {
  ws: "WebSocket",
  sse: "SSE + POST",
  tcp: "Raw TCP",
  udp: "Raw UDP",
};
