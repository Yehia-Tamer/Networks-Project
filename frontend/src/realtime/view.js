// From what the store keeps (messages exactly as they travel) to what the screens show.
//
//   - encrypted contents ("e2e1:...") are decrypted with the keyring; if the key is not on this
//     phone yet the message shows as "waiting for the key" and updates when the key arrives
//   - reactions are not drawn as messages: each one is folded onto the message it reacts to, and
//     only the newest reaction of each person counts ("-" = they took it back)
//   - replies carry a small copy of the message they answer (who, and the start of the text)
//   - system lines ("Alice added Bob") get their event parsed from JSON
//   - my sent messages become "read" once every other member has read past them
//
// Owner: Yehia
import { isEncrypted } from "../crypto/e2e";

const decoded = new WeakMap(); // message object -> { content, e2e, locked } (final results only)

// One message's text for the screens.
export function decode(m, decrypt) {
  const hit = decoded.get(m);
  if (hit) return hit;
  let out;
  if (!isEncrypted(m.content)) {
    out = { content: m.content, e2e: !!m.e2e, locked: null };
  } else {
    const r = decrypt(m);
    if (r.text != null) out = { content: r.text, e2e: true, locked: null };
    else out = { content: "", e2e: true, locked: r.pending ? "pending" : "failed" };
  }
  if (out.locked !== "pending") decoded.set(m, out); // "pending" may change when the key arrives
  return out;
}

export function parseSystem(content) {
  try {
    const event = JSON.parse(content);
    return event && typeof event === "object" ? event : { event: "unknown" };
  } catch {
    return { event: "unknown" };
  }
}

// list: one chat's messages from the store, oldest first. Returns the messages to draw.
export function buildChatView(list, { me, decrypt, peerReadUpTo }) {
  const byId = new Map();
  const reactionsByTarget = new Map(); // target message_id -> Map(sender -> { emoji, order })
  const visible = [];

  list.forEach((m, index) => {
    const d = decode(m, decrypt);
    if (m.kind === "reaction") {
      if (d.locked || m.reply_to_id == null) return;
      const order = m.message_id ?? Number.MAX_SAFE_INTEGER - (list.length - index); // pending = newest
      const perSender = reactionsByTarget.get(m.reply_to_id) ?? new Map();
      const prev = perSender.get(m.sender_id);
      if (!prev || prev.order < order) perSender.set(m.sender_id, { emoji: d.content.trim(), order, pending: m.message_id == null });
      reactionsByTarget.set(m.reply_to_id, perSender);
      return;
    }
    let state = m.state;
    if (m.sender_id === me && state === "sent" && peerReadUpTo != null && m.message_id <= peerReadUpTo) state = "read";
    const view = { ...m, ...d, state, raw: m };
    if (m.kind === "system") view.system = parseSystem(d.content);
    visible.push(view);
    if (m.message_id != null) byId.set(m.message_id, view);
  });

  return visible.map((v) => {
    let out = v;
    const perSender = v.message_id != null ? reactionsByTarget.get(v.message_id) : null;
    if (perSender) {
      const groups = new Map(); // emoji -> { emoji, users, mine, first }
      for (const [sender, r] of perSender) {
        if (!r.emoji || r.emoji === "-") continue;
        const g = groups.get(r.emoji) ?? { emoji: r.emoji, users: [], mine: false, first: r.order };
        g.users.push(sender);
        g.mine ||= sender === me;
        g.first = Math.min(g.first, r.order);
        groups.set(r.emoji, g);
      }
      const reactions = [...groups.values()].sort((a, b) => a.first - b.first);
      const mineNow = perSender.get(me);
      if (reactions.length) out = { ...out, reactions, myReaction: mineNow?.emoji !== "-" ? mineNow?.emoji : null };
    }
    if (v.reply_to_id != null) {
      const target = byId.get(v.reply_to_id);
      out = {
        ...out,
        replyTo: target
          ? { message_id: target.message_id, sender_id: target.sender_id, content: target.content, locked: target.locked, kind: target.kind }
          : { message_id: v.reply_to_id, missing: true },
      };
    }
    return out;
  });
}
