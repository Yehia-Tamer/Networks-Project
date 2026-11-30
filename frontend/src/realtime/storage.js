// Small localStorage helpers. Every read/write is wrapped in try/catch: storage can be full,
// disabled (private browsing) or hold old data, and none of that may crash the chat.
// Owner: Yehia

export function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function saveJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* full or blocked: the app keeps working from memory */
  }
}

// Keys holding one user's chat data look like "relay:<userId>:<name>".
export const userKey = (userId, name) => `relay:${userId}:${name}`;

// Called on logout so the next person on this phone does not see the previous chats.
export function clearUserData() {
  try {
    Object.keys(localStorage)
      .filter((k) => /^relay:\d+:/.test(k))
      .forEach((k) => localStorage.removeItem(k));
  } catch { /* ignore */ }
}

// Preferences that survive logout (protocol, theme).
export const prefKey = (name) => `relay.pref.${name}`;
