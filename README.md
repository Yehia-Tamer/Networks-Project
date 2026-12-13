# Relay: a real-time chat over a local Wi-Fi network

CSEN 503 Networks project. One laptop runs the server; every phone on the same Wi-Fi opens the
app in its browser. Messages are saved in PostgreSQL before anyone is told about them, so a phone
that was offline gets everything it missed the moment it reconnects, with nothing lost or doubled.

Team: Yehia, Eyad, Gelan, Maryam. The design report is `Relay design document.pdf`.

## What it does

- **Two application-layer protocols**, switchable in Settings:
  - Protocol 1: WebSocket (`/ws`), JSON frames both ways on one TCP connection.
  - Protocol 2: HTTP `POST /messages` to send, Server-Sent Events (`/stream`) to receive.
- **Reliability:** the server acks only after the database commit; the phone keeps each message in
  an outbox until its ack; a UUID `client_msg_id` and a unique key stop duplicates; `sync` by
  `message_id` catches a phone up after it was offline.
- **Additional features:** registration with persistent history on any device, and group chat
  (a direct chat is a group of two). Also presence, read receipts, typing, reactions and replies.
- **Live metrics:** the Metrics page shows connections per protocol, messages and bytes per
  second, save times, a network map and an event feed.
- **Bonus 1, end-to-end encryption:** AES-256-GCM per chat, keys sealed per member with X25519.
  The server stores only ciphertext. See `docs/BONUS_E2E_ENCRYPTION.md`.
- **Bonus 2, UDP vs TCP:** a third protocol in the app over a WebRTC data channel (UDP) with our
  own acks and resends, plus raw TCP and UDP sockets on port 9000 and a benchmark tool
  (`tools/relay_cli.py`). See `docs/BONUS_UDP_VS_TCP.md`.

## Architecture

```
Phones (browser, React)  --WebSocket / SSE+POST / WebRTC UDP-->  Laptop: FastAPI on uvicorn :8000
                                                                    routers -> realtime/protocol.py
                                                                    -> repositories -> PostgreSQL
                                                                    -> ConnectionManager -> members
Vite dev server :5173 serves the React page.   Raw TCP/UDP gateway :9000 serves relay_cli.
```

Every transport ends in the same `app/realtime/protocol.py`, so all protocols behave the same.
Code layers: router -> repository -> model; only repositories run SQL.

## Repository layout

| Path | What is there |
| --- | --- |
| `app/main.py` | Creates the app, CORS, every router, startup migration, the raw gateway |
| `app/models.py`, `app/database.py`, `app/migrations.py` | Tables and the database connection |
| `app/routers/` | `auth`, `users`, `groups`, `messages`, `ws`, `stream`, `rtc`, `keys`, `metrics` |
| `app/repository/` | All database queries (`message`, `group`, `user`, `keys`) |
| `app/schemas/` | Pydantic shapes; `ws.py` defines every real-time frame |
| `app/realtime/` | `manager.py` (open connections, counters), `protocol.py` (frame handling), `gateway.py` (raw TCP/UDP), `webrtc.py` (UDP option) |
| `frontend/src/` | React app; see `frontend/README.md` for its folders |
| `tools/relay_cli.py` | Terminal chat and UDP vs TCP vs WebSocket benchmark |
| `tests/` | pytest suite (56 tests, SQLite in memory) |
| `docs/` | Notes on the bonus features, live chat and metrics |

## Run it

Needs Python 3.14, PostgreSQL, Node.js LTS, and every device on one Wi-Fi network. Use a phone
hotspot: campus Wi-Fi blocks devices from reaching each other.

### Once

```
git clone https://github.com/Yehia-Tamer/Networks-Project.git
cd Networks-Project
py -3.14 -m venv .venv
.venv\Scripts\activate
python -m pip install -r requirements.txt
copy .env.example .env          # then fill in your PostgreSQL password and a JWT_SECRET
cd frontend
npm install
```

Create an empty database called `ChatDB` in pgAdmin. The tables are created when the server starts.

### Open the network (Windows, PowerShell as Administrator)

1. Set the hotspot's network profile to Private:
   `Set-NetConnectionProfile -InterfaceAlias "Wi-Fi" -NetworkCategory Private`
2. Allow the ports, or turn the firewall off for Private networks while testing
   (`Set-NetFirewallProfile -Profile Private -Enabled False`, and `True` afterwards):

```
New-NetFirewallRule -DisplayName "Chat app" -Direction Inbound -Protocol TCP -LocalPort 8000,5173,9000 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "Chat raw UDP" -Direction Inbound -Protocol UDP -LocalPort 9000 -Action Allow -Profile Private
$py = python -c "import sys; print(sys._base_executable)"
New-NetFirewallRule -DisplayName "Chat UDP (WebRTC)" -Direction Inbound -Program $py -Protocol UDP -Action Allow -Profile Private
```

### Every time

```
uvicorn app.main:app --host 0.0.0.0 --port 8000      # terminal 1, venv active, one worker
cd frontend && npm run dev                           # terminal 2
```

Find the laptop's IP with `ipconfig` (Wi-Fi adapter, IPv4 address). On each phone, open
`http://<laptop-ip>:5173`, register or log in, and check that Settings says Connected.

### Tests

```
python -m pytest
```

## Reproducing the measurements

All in-app numbers come from Metrics -> "Measured on this phone" on the sending phone. Press
"Clear measurements" before each run.

- **Latency and protocol comparison:** send 20-25 messages on WebSocket, switch Settings to SSE,
  send 20-25 more. Read the average and median "time until a message is saved".
- **Scalability:** send about 20 messages to a group with 1, 2, 3 and 4 devices connected; divide
  the change in the server's message and byte counters by the messages sent.
- **Encrypted vs plain:** send 20 with Settings -> End-to-end encryption on Encrypted, then 20 on
  Plain text. The panel also shows the time to encrypt one message and the size added.
- **UDP vs TCP:** from a second laptop on the same Wi-Fi:

```
python tools/relay_cli.py --server <laptop-ip> --user <name> bench --csv near.csv
python tools/relay_cli.py --server <laptop-ip> --user <name> bench --rate 0 --count 5000 --sizes 1400 --transports udp,tcp
```

`--server`, `--user` and `--password` go before `bench`. Leave out `--password` to be asked for
it (nothing shows while you type). `pip install websockets` adds the WebSocket column.

## Team

| Member | Owns |
| --- | --- |
| Yehia | Real-time layer (`/ws`, `/stream`, `ConnectionManager`, `protocol.py`), the phone's `realtime/`, settings, deployment, both bonus features |
| Eyad | Users, login and registration, `/metrics` and the Metrics page |
| Gelan | Groups: schema, repository, router, chat list and group screens |
| Maryam | Messages: schema, repository, router, the chat screen, performance measurements |

Each file's header names its owner.
