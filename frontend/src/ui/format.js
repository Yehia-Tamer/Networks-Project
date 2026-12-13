// Formatting helpers shared by every screen: names, initials, colours, times.

export function displayName(user) {
  if (!user) return "Unknown";
  return user.display_name?.trim() || user.username || `User ${user.user_id}`;
}

export function firstName(user) {
  return displayName(user).split(/\s+/)[0];
}

export function initials(name = "") {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  const letters = parts.length === 1 ? [...parts[0]].slice(0, 2) : [parts[0][0], parts.at(-1)[0]];
  return letters.join("").toUpperCase();
}

// Avatar and sender-name colours: muted, all readable on white and on dark, picked by id so
// the same person always gets the same colour on every phone. Yellow is left out on purpose:
// it is reserved for "you".
const PALETTE = [
  { bg: "#dbe7ff", fg: "#1f4fb8", name: "#2f62d6", bgD: "#24365e", fgD: "#a9c2ff", nameD: "#8eb0ff" },
  { bg: "#d9f2e4", fg: "#17734a", name: "#1f8a59", bgD: "#1d4532", fgD: "#8fdcb3", nameD: "#6fd39f" },
  { bg: "#ffe0d6", fg: "#b4421f", name: "#c94f28", bgD: "#533024", fgD: "#ffb59b", nameD: "#ff9e7c" },
  { bg: "#ebe1ff", fg: "#5d3bb0", name: "#6f4ccc", bgD: "#3b2f62", fgD: "#c9b5ff", nameD: "#b49cff" },
  { bg: "#d6f1f4", fg: "#146a77", name: "#16808f", bgD: "#1b4950", fgD: "#8ad9e3", nameD: "#6fd0dc" },
  { bg: "#ffdeea", fg: "#a8305d", name: "#c23b6e", bgD: "#57283b", fgD: "#ffb0cc", nameD: "#ff8fb7" },
  { bg: "#e6e9ee", fg: "#3e4654", name: "#5a6474", bgD: "#333a45", fgD: "#c3cad5", nameD: "#aab3c0" },
];

// CSS variables for one person's colours; the stylesheet picks the light or dark pair.
export function colorVars(id) {
  const c = colorFor(id);
  return {
    "--a-bg": c.bg, "--a-fg": c.fg, "--a-bg-d": c.bgD, "--a-fg-d": c.fgD,
    "--name": c.name, "--name-d": c.nameD,
  };
}

// Group chats: shifted so group 2 and user 2 don't share a colour, and never the grey one
// (index 6), which would vanish on the grey wall.
export const groupColorId = (groupId) => (Number(groupId) + 3) % 6;

export function colorFor(id) {
  const n = Math.abs(Number(id) || 0);
  return PALETTE[n % PALETTE.length];
}

// ---------------------------------------------------------------- times

const sameDay = (a, b) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

export const toDate = (iso) => (iso ? new Date(iso) : null);

export function formatClock(iso) {
  const d = toDate(iso);
  return d ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "";
}

// Chat list: 14:02 today, "Yesterday", "Mon" this week, then 24/11/26.
export function formatListTime(iso) {
  const d = toDate(iso);
  if (!d) return "";
  const now = new Date();
  if (sameDay(d, now)) return formatClock(iso);
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return "Yesterday";
  if (now - d < 6 * 864e5) return d.toLocaleDateString([], { weekday: "short" });
  return d.toLocaleDateString([], { day: "2-digit", month: "2-digit", year: "2-digit" });
}

// Separators inside a chat: "Today", "Yesterday", "Monday, 24 November".
export function formatDayLabel(iso) {
  const d = toDate(iso);
  if (!d) return "";
  const now = new Date();
  if (sameDay(d, now)) return "Today";
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  if (sameDay(d, yesterday)) return "Yesterday";
  const opts = { weekday: "long", day: "numeric", month: "long" };
  if (d.getFullYear() !== now.getFullYear()) opts.year = "numeric";
  return d.toLocaleDateString([], opts);
}

export const dayKey = (iso) => {
  const d = toDate(iso);
  return d ? `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}` : "";
};

export function formatLastSeen(iso) {
  const d = toDate(iso);
  if (!d) return "";
  const mins = Math.round((Date.now() - d) / 60000);
  if (mins < 1) return "last seen just now";
  if (mins < 60) return `last seen ${mins} min ago`;
  if (sameDay(d, new Date())) return `last seen today at ${formatClock(iso)}`;
  return `last seen ${formatListTime(iso).toLowerCase()}`;
}

export function formatBytes(n) {
  if (n == null) return "–";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(2)} MB`;
}

export function formatDuration(totalSeconds = 0) {
  const s = Math.floor(totalSeconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h) return `${h} h ${m} min`;
  if (m) return `${m} min ${s % 60} s`;
  return `${s} s`;
}

// ---------------------------------------------------------------- live chat text

const nameOrYou = (id, me, users) => (id === me ? "You" : firstName(users[id]));

// The line shown for a "system" message (a group change), e.g. "Maryam added Gelan".
// The words are made on each phone, so each person sees "You" for themselves.
export function systemText(event, actorId, me, users) {
  const actor = nameOrYou(actorId, me, users);
  const target = event.user_id === me ? "you" : firstName(users[event.user_id]);
  switch (event.event) {
    case "created": return `${actor} created the group${event.name ? ` "${event.name}"` : ""}`;
    case "added": return `${actor} added ${target}`;
    case "removed": return `${actor} removed ${target}`;
    case "left": return `${actor} left`;
    case "renamed": return `${actor} renamed the group to "${event.name}"`;
    case "described": return `${actor} changed the group description`;
    default: return `${actor} changed the group`;
  }
}

// "Maryam is typing", "Maryam and Gelan are typing", "3 people are typing". Direct chats: "typing".
export function typingText(ids, users, { group = true } = {}) {
  if (!ids?.length) return "";
  if (!group) return "typing";
  if (ids.length === 1) return `${firstName(users[ids[0]])} is typing`;
  if (ids.length === 2) return `${firstName(users[ids[0]])} and ${firstName(users[ids[1]])} are typing`;
  return `${ids.length} people are typing`;
}

// One line of a message for previews (chat list, reply quotes, banners).
export function previewText(m, me, users) {
  if (!m) return "";
  if (m.locked) return "Encrypted message";
  if (m.kind === "system") return systemText(m.system ?? safeJSON(m.content), m.sender_id, me, users);
  return m.content ?? "";
}

function safeJSON(text) {
  try { return JSON.parse(text) || {}; } catch { return {}; }
}
