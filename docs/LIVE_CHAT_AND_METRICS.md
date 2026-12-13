# Livelier chats, groups and metrics

What changed in the app besides the two bonus features, and how each part travels.

## Chats

| Feature | On the phone | On the wire | Stored? |
|---|---|---|---|
| Typing | "Maryam is typing…" in the header, a dot bubble at the bottom of the chat, and the chat list preview | `typing {group_id}` every 2.5 s at most while typing; SSE uses `POST /groups/{id}/typing` | No, it is stale a few seconds later |
| Read receipts | The double tick turns blue as soon as every other member has read; my unread badge clears on my other phones too | The server answers a `read` frame by sending `read {group_id, user_id, message_id}` to every member | `group_members.last_read_message_id`, as before |
| Reactions | Long-press, right-click or the hover button, then pick one of six; double-tap on a phone gives ❤️; the pills under the bubble toggle | A normal `send` with `kind: "reaction"`, `reply_to_id` set to the message, and content set to the emoji (`-` takes it back) | Yes, as a message |
| Replies | Swipe right or pick Reply; the quote at the top of a bubble jumps to the original | `send` with `reply_to_id` | Yes |
| Banner and sound | Message in another chat: a banner slides down (tap to open) and a soft two-note sound plays | Nothing new | No |

Why reactions are messages: they get no loss, no duplicates, offline sync and encryption for
free, through the same code path. The server only needs `kind` to leave them out of unread
counts and chat list previews. The phone folds them onto their target, and the newest reaction
from each person wins (`realtime/view.js`).

## Groups

- Every change is a "system" message written by the server: group created, someone added,
  removed or left, renamed, description changed. It is stored and fanned out like any message.
  So a phone sees "Yehia added Gelan" live, and a phone that was offline sees it after the sync.
- That one message also drives the rest. Other phones reload the member list. The person who was
  added gets the group in their chat list at once. The person removed sees the composer close.
  The encryption keyring re-checks the keys.
- `PATCH /groups/{id}` renames a group or changes its description, from the pencil in group info.
- Group info shows who is typing and who created the group, plus the encryption safety code.
- Schema: `messages.kind` and `messages.reply_to_id`. `app/migrations.py` adds them to an existing
  PostgreSQL database on startup, because `create_all` never changes a table that already exists.

## Server metrics

- Network map: the laptop in the middle and every open connection around it, coloured by
  protocol, with UDP dashed because it has no connection. Each second the page compares every
  connection's frame counters, and one dot travels along the link per frame. Your own phone is
  yellow.
- Charts: messages per second, data per second, and open connections stacked by protocol. The
  server keeps one point per second for two minutes, so the charts are full when the page opens.
- Connections table: who, protocol, ip:port, connected for how long, frames and bytes each way.
- Live feed: connects, disconnects, messages saved with size and save time, catch-ups, group
  changes. Resends the server ignored show in red, which makes "no duplicates" visible.
- Time to save a message per protocol: median and 95th percentile, from frame arrival to
  database commit, plus the fan-out time after it.
- Traffic by protocol: WebSocket, SSE + POST, raw TCP and raw UDP side by side.
- Encryption as the server sees it: how many messages were encrypted, and their average size
  against plain ones.
- Raw ports: UDP clients, datagrams, rejected datagrams, clients dropped for silence.
- Measured on this phone: save time for WebSocket and SSE, each with and without encryption, plus
  the cost of encrypting.

Everything comes from one call, `GET /metrics?after_event=N`, polled every second; each poll
only carries events newer than N. Owner: Eyad.
