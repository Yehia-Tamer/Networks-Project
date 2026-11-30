// App-wide constants. Change APP_NAME here to rename the app everywhere.
export const APP_NAME = "Relay";

// The FastAPI server. By default it is the same machine that served this page, on port 8000:
// a phone that opened http://192.168.1.15:5173 talks to http://192.168.1.15:8000.
// Set VITE_API_URL in frontend/.env only if the API runs somewhere else.
export const API_URL = (
  import.meta.env.VITE_API_URL || `${window.location.protocol}//${window.location.hostname}:8000`
).replace(/\/$/, "");

// Same host, WebSocket scheme: http -> ws, https -> wss.
export const WS_URL = API_URL.replace(/^http/, "ws");

// Must match MAX_CONTENT_LENGTH in app/schemas/message.py.
export const MAX_MESSAGE_LENGTH = 8000;
