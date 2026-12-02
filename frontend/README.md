# Frontend (React + Vite)

The phone app. It talks to the FastAPI server on port 8000 over REST, the WebSocket (`/ws`, protocol 1) and SSE (`/stream` + `POST /messages`, protocol 2).

## Run it

```
cd frontend
npm install
npm run dev            # listens on every network interface (vite.config.js has host: true)
```

On each phone open `http://<laptop-ip>:5173`. No `.env` is needed: the app calls the API on the same address it was opened from, port 8000. Set `VITE_API_URL` in `frontend/.env` only if the API runs somewhere else.

The login screen checks the server before anyone types. If it says it can't reach the laptop, check (in this order) the Wi-Fi, `uvicorn ... --host 0.0.0.0`, and the firewall rule for port 8000.

## Where things are

| Folder | Owner | What it does |
| --- | --- | --- |
| `src/api/` | Eyad | `client.js` fetch wrapper (token, errors, 401 to login); `endpoints.js` every REST call from the contract |
| `src/auth/` | Eyad | AuthContext, Login, Register (password rules match `schemas/user.py`), RequireAuth |
| `src/metrics/` | Eyad | Live `/metrics` page with charts, plus send-to-saved timing measured on this phone, per protocol |
| `src/chats/` | Gelan | ChatsContext (groups + people), ChatList, NewChat, CreateGroup, GroupInfo |
| `src/chat/` | Maryam | ChatWindow, MessageList, MessageBubble, Composer |
| `src/realtime/` | Yehia | `useChat` (the only code that opens `/ws` or `/stream`), the store, the two transports |
| `src/settings/` | Yehia | Profile, protocol switch, theme, log out |
| `src/ui/`, `src/layout/`, `src/styles/` | shared | Avatar, ticks, formatting, the two-pane shell, design tokens |

## How the real-time part works

- **One connection for the whole app.** `ChatProvider` (in `realtime/useChat.jsx`) opens it once after login; screens only call `useChat()`.
- **Sending.** `send()` gives the message a UUID `client_msg_id` (from the `uuid` package, because `crypto.randomUUID()` needs HTTPS) and puts it in the outbox, which is saved in `localStorage`. Only then is it transmitted. It leaves the outbox when the server acks it.
- **No loss.** Anything not acked is resent on every reconnect, and after 10 s without an ack while online. A page reload keeps the outbox.
- **No duplicates.** Every resend reuses the same `client_msg_id`, so the server's unique key returns the original instead of storing a copy. The phone also drops any message whose `message_id` it already has.
- **Sync.** On every connect the phone sends `sync` with the highest `message_id` it has (SSE: `?after_id=`). `lastId` only moves when messages arrive, never on an ack, so a slower message with a smaller id can't be skipped.
- **Reconnect.** Retries after 1, 2, 4, 8, then 15 s (with a little jitter), and immediately when the phone comes back online or the screen turns on. A ping every 15 s measures the round trip; no pong within 8 s means the link is dead.
- **Protocol 2.** Same frames, different transport: events arrive on an `EventSource`, sending is `POST /messages` one at a time (keeps order), and the HTTP response is the ack.
- **Ticks.** Clock = in the outbox. One tick = the server saved it (ack). Two blue ticks = every other member's `last_read_message_id` has passed it (from `GET /groups/{id}`).

## Motion

All in `src/motion/`. Everything animates `transform` and `opacity` only, so it runs on the GPU; the chat code never waits for an animation.

- **Page to page** uses the browser's View Transitions API (`viewTransition.js`): it photographs the old page, the route changes synchronously (`flushSync`), it photographs the new one and slides between the two. `NavMotion.jsx` picks the kind of slide from where you were and where you're going (deeper = slide in from the right, back = slide out). Taps during an animation go straight to the new page.
- **Back button**: the phone's back button and the in-app arrows both step back through history and animate the same way. On iOS, a swipe-back is left to Safari's own animation.
- **Chat list**: when a chat jumps to the top, the rows glide to their new places (`useFlipList`, FLIP technique). The list is already in its final order; the animation is only visual.
- **Messages** are drawn on the first frame and settle in over 220 ms, so nothing looks delayed.
- Browsers without View Transitions (older iPhones) still get a slide-in on the new screen. "Reduce motion" in the phone's settings turns the slides into short fades.

## How the screens use `/groups`

- `GET /groups` fills the chat list (name, unread count, last message text). It has no members, so the list also calls `GET /groups/{id}` once per chat to learn who a direct chat is with.
- The unread count from the server becomes an exact "read up to" position once the reconnect catch-up has finished, so a message is never counted twice.
- Opening a chat you were removed from (403) replaces the message box with "You're no longer a member of this group" and takes the chat off the list.
- **Read ticks (two blue checks)** need one more field: `last_read_message_id` in `MemberOut` (and `last_read_message_id=member.last_read_message_id` in `_group_out`). The screens already read it; until it's there, sent messages show one check.
- If the groups routes are missing (older backend), the list is rebuilt from the messages the phone has synced.
