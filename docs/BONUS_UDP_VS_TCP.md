# Bonus: UDP vs TCP

Phone browsers can only open TCP connections (HTTP and WebSocket). To put UDP next to TCP, the
server also speaks our chat protocol on raw sockets, and a terminal client on a second laptop
talks to them. Owner: Yehia.

## What runs where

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

- *Why can't the phones use UDP?* Browsers do not expose UDP sockets to web pages. WebRTC data
  channels run over UDP, but they need a signalling server and DTLS, which is a different project.
- *How do you know who sent a UDP datagram?* By its source address, after that address sent a
  `hello` with a valid token.
- *What if the `ack` is lost?* The client resends with the same `client_msg_id`. The server finds
  the stored message, sends the `ack` again and stores nothing new.
- *Why cut sync batches to 1,400 bytes?* A bigger datagram is split into IP fragments, and losing
  any fragment loses the whole datagram.
