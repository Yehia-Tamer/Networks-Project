# Bonus: UDP vs TCP

UDP shows up in two places. The phone app has a third protocol, UDP over a WebRTC data channel,
with our own reliability layer on top. And the server speaks the chat protocol on raw TCP and UDP
sockets, for a terminal client and a benchmark. Owner: Yehia.

## UDP inside the phone app

Settings → Connection now has three options: WebSocket, SSE and **UDP**.

- A browser can't open a UDP socket, but a WebRTC data channel travels over UDP. Wireshark shows
  UDP packets carrying DTLS and SCTP between the phone and the laptop.
- The phone opens the channel with `ordered: false, maxRetransmits: 0`. Nothing below us resends
  or reorders, so a lost packet stays lost.
- Connecting is one HTTP request. The phone POSTs its offer (its addresses and keys) to
  `/rtc/offer` and the server answers with its own (`app/routers/rtc.py`). After that, everything
  goes over UDP. The server side is `app/realtime/webrtc.py`, using the `aiortc` library.
- Our reliability layer (`frontend/src/realtime/useChat.jsx`):

| What can be lost | How we notice | What we do |
|---|---|---|
| A `send` from the phone | No `ack` within 1.5 s | Resend with the same `client_msg_id`; the server stores it once |
| A `message` to the phone | Every server frame has a packet number `pkt`; a jump means a loss | Ask for a `sync` from `safeLastId`, the newest id up to which we hold everything |
| The `sync_batch` answer | No answer within 2 s | Ask again |
| A `read` receipt | Our own receipt doesn't come back within 2 s | Resend it; the server echoes it even when nothing moved |
| A `pong` | No pong | Only 3 missed pongs in a row count as a dead link |

- Typing and presence stay best effort. Losing one is harmless.
- Sync batches are cut to 1,100 bytes, so each fits in one packet.

### Showing it works

1. Set two phones to UDP.
2. On the Metrics page, under "UDP from the app", pick **Lose 30%**. The server then drops 30% of
   the UDP packets in each direction on purpose.
3. Send 20 messages from each phone. Every one arrives once. The live feed shows the catch-ups,
   and "What the UDP reliability layer did on this phone" counts the lost packets, resends and
   resyncs.
4. Set it back to **No loss**.

We tested this with two browsers and 25 messages each way at 30% loss: 189 packets dropped, no
message lost or doubled, and 3 resent copies ignored by the server.

### Setup

- `pip install aiortc` (already in `requirements.txt`).
- WebRTC uses random UDP ports, so allow the Python program rather than one port. In PowerShell
  as Administrator, with the project's venv active:
  ```
  $py = python -c "import sys; print(sys._base_executable)"
  New-NetFirewallRule -DisplayName "Chat UDP (WebRTC)" -Direction Inbound -Program $py -Protocol UDP -Action Allow -Profile Private
  ```
- If phones stay on "Connecting…" with UDP selected, that rule is missing. If Settings says the
  server can't do UDP, `aiortc` isn't installed.

## The terminal client and raw sockets

- The server (`app/realtime/gateway.py`, started with the app) opens:
  - TCP port 9000, one JSON frame per line
  - UDP port 9000, one JSON frame per datagram
  - These are two different ports: the transport protocol is part of the address.
- The frames are the same as on `/ws` (`app/schemas/ws.py`), plus four:
  - `hello` carries the login token as the first frame, because raw sockets have no URL to put it in
  - `welcome` is the server's answer to `hello`
  - `bye` lets a UDP client leave, since UDP has no close
  - `echo` makes the server send the payload straight back, for measuring
- Messages sent this way are saved and fanned out by the same `protocol.py` code as phone
  messages. A line typed in the terminal over UDP shows up live on the phones, and the Metrics
  page shows the UDP and TCP clients on its map and in its tables.
- `tools/relay_cli.py` is the client. It needs only the Python standard library, plus
  `websockets` for the WebSocket column.

## What we had to build for UDP that TCP gives for free

| Problem | TCP | Our UDP version |
|---|---|---|
| Who is this packet from? | The connection | The (ip, port) of a client that sent a valid `hello` |
| Is the client gone? | The connection closes | It sent `bye`, or nothing for 45 s (clients ping every 10 s) |
| Lost packets | The kernel retransmits | The client resends a `send` until it gets the `ack`, with the same `client_msg_id`, so the database's unique key turns resends into no-ops |
| Big messages | A byte stream of any length | A sync batch is cut to 1,400 bytes to fit one Wi-Fi frame; the client asks for the rest |
| Sender faster than receiver | Flow control slows the sender | Nothing: the receive buffer fills and the kernel drops datagrams |

## Running the comparison

On the laptop that runs the server, allow the port once, in PowerShell as Administrator:

```
New-NetFirewallRule -DisplayName "Chat raw" -Direction Inbound -Protocol TCP -LocalPort 9000 -Action Allow -Profile Private
New-NetFirewallRule -DisplayName "Chat raw UDP" -Direction Inbound -Protocol UDP -LocalPort 9000 -Action Allow -Profile Private
```

On a second laptop on the same Wi-Fi (or Termux on an Android phone):

```
python tools/relay_cli.py --server 172.20.10.4 --user eyad groups
python tools/relay_cli.py --server 172.20.10.4 --user eyad bench
python tools/relay_cli.py --server 172.20.10.4 --user eyad bench --sizes 64,1400,8000 --rate 200 --csv near.csv
python tools/relay_cli.py --server 172.20.10.4 --user eyad bench --rate 0 --count 5000 --sizes 1400 --transports udp,tcp
python tools/relay_cli.py --server 172.20.10.4 --user eyad bench --mode chat --group 3 --count 20
python tools/relay_cli.py --server 172.20.10.4 --user eyad chat --transport udp --group 3
```

`bench` prints one row per transport and payload size:

- handshake: time until the first frame can go
  - TCP: three-way handshake and `hello`
  - UDP: `hello` alone
  - WebSocket: TCP handshake and the HTTP upgrade
- RTT: average, median and 95th percentile
- jitter: average change in RTT between consecutive frames
- lost and reordered (only UDP can do either)
- resends: chat mode only, the times a `send` had to be repeated
- kbit/s: payload that came back per second

## Numbers so far, on one machine (loopback, no Wi-Fi)

These come from running server and client on the same computer. They test the code, not the
network. Replace them with your own Wi-Fi runs, near the access point and far from it, for the
report.

| Transport | Bytes | Handshake ms | RTT p50 ms | RTT p95 ms | Lost |
|---|---|---|---|---|---|
| UDP | 64 | 1.45 | 0.35 | 0.46 | 0 |
| TCP | 64 | 2.68 | 0.36 | 0.44 | 0 |
| WebSocket | 64 | 21.8 | 0.51 | 0.63 | 0 |
| UDP | 8000 | 1.50 | 0.44 | 0.59 | 0 |
| TCP | 8000 | 2.30 | 0.45 | 0.58 | 0 |
| WebSocket | 8000 | 5.66 | 0.75 | 0.93 | 0 |

At 100 frames per second nothing was lost. Then we sent 5,000 datagrams of 1,400 bytes as fast as
possible (`--rate 0`):

- UDP lost 95.3%. The server received 4,303 of them and the client got only 235 answers back.
- TCP lost nothing, at 2.7 ms median RTT.

No cable or radio was involved. The receivers' socket buffers filled faster than Python drained
them, and the kernel dropped the rest. TCP's flow control stops the sender before that happens;
UDP has none. It is the clearest single result for the report.

## What to write in the report

- Handshake: UDP is ready after one round trip, TCP needs the three-way handshake first, and
  WebSocket adds an HTTP upgrade on top.
- Steady state at a sane rate: RTTs are close. Over Wi-Fi, expect UDP to win by a little and to
  lose a few datagrams far from the access point.
- Under load: UDP drops, TCP slows down. A chat needs every message, so on UDP we had to rebuild
  acks, resends and duplicate removal ourselves. That is why the phones use WebSocket over TCP.
- Chat mode over UDP: count the resends. With our ack-and-resend layer, every message still
  arrives exactly once.

## Questions the TA may ask

- *How do the phones send UDP if browsers have no UDP sockets?* Through a WebRTC data channel.
  It runs over UDP, with DTLS for encryption and SCTP for framing. We set it to never retransmit
  and not to keep order, so it behaves like plain UDP.
- *If a message to a phone is lost, how does the phone know?* Every frame from the server has a
  packet number. A jump from 7 to 9 means frame 8 is missing, so the phone asks for everything
  after the last message id it is sure it has.
- *How do you know who sent a UDP datagram?* By its source address, after that address sent a
  `hello` with a valid token.
- *What if the `ack` is lost?* The client resends with the same `client_msg_id`. The server finds
  the stored message, sends the `ack` again and stores nothing new.
- *Why cut sync batches to 1,400 bytes?* A bigger datagram is split into IP fragments, and losing
  any fragment loses the whole datagram.
