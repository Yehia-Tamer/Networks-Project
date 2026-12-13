"""
Relay from a terminal, over raw UDP, raw TCP or WebSocket. Bonus: UDP vs TCP comparison.

Phone browsers cannot send UDP, so this is how we put UDP next to TCP: run it on a SECOND laptop
on the same Wi-Fi (or in Termux on an Android phone). It logs in over REST like the app, then
talks to the server's raw ports (app/realtime/gateway.py) with the same JSON frames as /ws.

    python tools/relay_cli.py --server 172.20.10.4 --user yehia groups
    python tools/relay_cli.py --server 172.20.10.4 --user yehia chat --transport udp --group 3
    python tools/relay_cli.py --server 172.20.10.4 --user yehia bench
    python tools/relay_cli.py --server 172.20.10.4 --user yehia bench --sizes 64,1400,8000 --rate 200
    python tools/relay_cli.py --server 172.20.10.4 --user yehia bench --mode chat --group 3 --count 20

bench, mode "echo" (default): N `echo` frames per transport and payload size, sent at a fixed
rate; the server sends each one straight back. Nothing is stored. Per run it reports:
    handshake   time to be ready to send (TCP: connect + hello; UDP: hello; WebSocket: connect +
                HTTP upgrade, the login token travels in the URL)
    RTT         round trip per frame: average, median, 95th percentile
    jitter      average change in RTT from one frame to the next
    lost        frames that never came back within --timeout (only UDP can lose them)
    reordered   frames that came back after a later one (only UDP can reorder them)
    throughput  echoed payload bytes per second

bench, mode "chat": real messages into one chat, each waiting for its `ack` (= saved in the
database). Over UDP an unacked message is resent with the SAME client_msg_id after --retry
seconds, so a lost datagram costs time but never a lost or duplicated message: the server's
unique (sender_id, client_msg_id) key turns resends into no-ops. That is our reliability layer
on top of UDP; TCP gives it for free.

Only the Python standard library is needed; `pip install websockets` adds the WebSocket column.
Messages sent from here are plain text (the browser app does the end-to-end encryption).

Owner: Yehia
"""
import argparse
import asyncio
import csv
import getpass
import json
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

DEFAULT_SIZES = "64,512,1400"


# ---------------------------------------------------------------------------
# REST: login and a few lookups
# ---------------------------------------------------------------------------

class Api:
    def __init__(self, server: str, port: int):
        self.base = f"http://{server}:{port}"
        self.token = ""

    def _call(self, method: str, path: str, form: dict | None = None):
        data = urllib.parse.urlencode(form).encode() if form else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        if self.token:
            req.add_header("Authorization", f"Bearer {self.token}")
        try:
            with urllib.request.urlopen(req, timeout=10) as res:
                return json.loads(res.read() or b"null")
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")
            raise SystemExit(f"{method} {path} failed: HTTP {e.code} {detail}")
        except urllib.error.URLError as e:
            raise SystemExit(f"Can't reach {self.base}: {e.reason}")

    def login(self, username: str, password: str) -> None:
        self.token = self._call("POST", "/auth/login", {"username": username, "password": password})["access_token"]
        self.me = self._call("GET", "/users/me")

    def groups(self):
        return self._call("GET", "/groups")

    def group(self, group_id: int):
        return self._call("GET", f"/groups/{group_id}")


# ---------------------------------------------------------------------------
# One client per transport, all with the same interface:
#   await open()  -> handshake ms        send(frame)        await recv() -> frame
# ---------------------------------------------------------------------------

class TcpClient:
    name = "tcp"

    def __init__(self, host, port, token):
        self.host, self.port, self.token = host, port, token

    async def open(self) -> float:
        started = time.perf_counter()
        self.reader, self.writer = await asyncio.open_connection(self.host, self.port, limit=1 << 20)
        self.send({"type": "hello", "token": self.token})
        while (await self.recv())["type"] != "welcome":
            pass
        return (time.perf_counter() - started) * 1000

    def send(self, frame: dict) -> None:
        self.writer.write((json.dumps(frame) + "\n").encode())

    async def recv(self) -> dict:
        line = await self.reader.readline()
        if not line:
            raise ConnectionError("server closed the connection")
        return json.loads(line)

    async def close(self):
        self.writer.close()


class UdpClient(asyncio.DatagramProtocol):
    name = "udp"

    def __init__(self, host, port, token):
        self.host, self.port, self.token = host, port, token
        self.inbox: asyncio.Queue = asyncio.Queue()

    def datagram_received(self, data, addr):
        try:
            self.inbox.put_nowait(json.loads(data))
        except ValueError:
            pass

    async def open(self) -> float:
        loop = asyncio.get_running_loop()
        self.transport, _ = await loop.create_datagram_endpoint(lambda: self, remote_addr=(self.host, self.port))
        started = time.perf_counter()
        for _ in range(5):  # the hello itself can be lost: try a few times
            self.send({"type": "hello", "token": self.token})
            try:
                while True:
                    frame = await asyncio.wait_for(self.inbox.get(), 1.0)
                    if frame["type"] == "welcome":
                        return (time.perf_counter() - started) * 1000
                    if frame["type"] == "error":
                        raise SystemExit(f"UDP hello refused: {frame['detail']}")
            except asyncio.TimeoutError:
                continue
        raise ConnectionError(f"no answer from UDP {self.host}:{self.port} (firewall?)")

    def send(self, frame: dict) -> None:
        self.transport.sendto(json.dumps(frame).encode())

    async def recv(self) -> dict:
        return await self.inbox.get()

    async def close(self):
        self.send({"type": "bye"})
        await asyncio.sleep(0.05)
        self.transport.close()


class WsClient:
    name = "ws"

    def __init__(self, host, port, token):
        self.url = f"ws://{host}:{port}/ws?token={urllib.parse.quote(token)}"

    async def open(self) -> float:
        import websockets  # optional dependency
        started = time.perf_counter()
        self.ws = await websockets.connect(self.url, max_size=None)
        return (time.perf_counter() - started) * 1000

    def send(self, frame: dict) -> None:
        asyncio.ensure_future(self.ws.send(json.dumps(frame)))

    async def recv(self) -> dict:
        return json.loads(await self.ws.recv())

    async def close(self):
        await self.ws.close()


def make_client(transport, args, token):
    if transport == "tcp":
        return TcpClient(args.server, args.raw_port, token)
    if transport == "udp":
        return UdpClient(args.server, args.raw_port, token)
    return WsClient(args.server, args.port, token)


# ---------------------------------------------------------------------------
# bench
# ---------------------------------------------------------------------------

def summarize(transport, size, sent, rtts, handshake, lost, reordered, duplicates, seconds, retries=0):
    ordered = sorted(rtts)

    def pct(p):
        return ordered[min(len(ordered) - 1, int(round(p / 100 * (len(ordered) - 1))))] if ordered else None

    jitter = statistics.fmean(abs(a - b) for a, b in zip(rtts, rtts[1:])) if len(rtts) > 1 else 0.0
    return {
        "transport": transport, "size": size, "sent": sent, "received": len(rtts),
        "lost": lost, "loss_pct": round(100 * lost / sent, 2) if sent else 0.0,
        "reordered": reordered, "duplicates": duplicates, "retries": retries,
        "handshake_ms": round(handshake, 2),
        "rtt_avg_ms": round(statistics.fmean(rtts), 3) if rtts else None,
        "rtt_p50_ms": round(pct(50), 3) if rtts else None,
        "rtt_p95_ms": round(pct(95), 3) if rtts else None,
        "rtt_max_ms": round(ordered[-1], 3) if rtts else None,
        "jitter_ms": round(jitter, 3),
        "throughput_kbps": round(len(rtts) * size * 8 / 1000 / seconds, 1) if seconds else 0.0,
    }


async def bench_echo(transport, size, args, token):
    client = make_client(transport, args, token)
    handshake = await client.open()
    payload = "x" * size
    sent_at: dict[int, float] = {}
    rtts: list[float] = []
    seen: set[int] = set()
    duplicates = reordered = 0
    highest = -1
    done = asyncio.Event()

    async def receiver():
        nonlocal duplicates, reordered, highest
        while True:
            frame = await client.recv()
            if frame.get("type") != "echo":
                continue  # presence and the like
            seq = frame["seq"]
            if seq in seen:
                duplicates += 1
                continue
            seen.add(seq)
            rtts.append((time.perf_counter() - sent_at[seq]) * 1000)
            if seq < highest:
                reordered += 1
            highest = max(highest, seq)
            if len(seen) == args.count:
                done.set()

    task = asyncio.create_task(receiver())
    interval = 1 / args.rate if args.rate > 0 else 0
    started = time.perf_counter()
    for seq in range(args.count):
        sent_at[seq] = time.perf_counter()
        client.send({"type": "echo", "seq": seq, "payload": payload})
        if transport == "tcp":
            await client.writer.drain()
        if interval:
            # Pace against the clock, so slow sends don't stretch the whole run.
            await asyncio.sleep(max(0, started + (seq + 1) * interval - time.perf_counter()))
        elif seq % 50 == 49:
            await asyncio.sleep(0)  # as fast as possible, but let the receiver run
    try:
        await asyncio.wait_for(done.wait(), args.timeout)
    except asyncio.TimeoutError:
        pass  # whatever has not come back by now is lost
    seconds = time.perf_counter() - started
    task.cancel()
    await client.close()
    return summarize(transport, size, args.count, rtts, handshake, args.count - len(seen),
                     reordered, duplicates, seconds)


async def bench_chat(transport, args, token):
    """Real messages, each waiting for its ack. Over UDP, resend until acked (same client_msg_id)."""
    client = make_client(transport, args, token)
    handshake = await client.open()
    acks: dict[str, asyncio.Future] = {}

    async def receiver():
        while True:
            frame = await client.recv()
            if frame.get("type") == "ack" and frame["client_msg_id"] in acks:
                fut = acks[frame["client_msg_id"]]
                if not fut.done():
                    fut.set_result(frame)
            elif frame.get("type") == "error" and frame.get("client_msg_id") in acks:
                acks[frame["client_msg_id"]].set_exception(SystemExit(frame["detail"]))

    task = asyncio.create_task(receiver())
    rtts, retries = [], 0
    started = time.perf_counter()
    for i in range(args.count):
        cid = str(uuid.uuid4())
        acks[cid] = asyncio.get_running_loop().create_future()
        frame = {"type": "send", "client_msg_id": cid, "group_id": args.group,
                 "content": f"{transport.upper()} benchmark message {i + 1} of {args.count}"}
        t0 = time.perf_counter()
        for attempt in range(args.max_tries):
            client.send(frame)
            try:
                await asyncio.wait_for(asyncio.shield(acks[cid]), args.retry)
                break
            except asyncio.TimeoutError:
                retries += 1
        if acks[cid].done():
            rtts.append((time.perf_counter() - t0) * 1000)
        await asyncio.sleep(1 / args.rate if args.rate > 0 else 0)
    seconds = time.perf_counter() - started
    task.cancel()
    await client.close()
    return summarize(transport, 0, args.count, rtts, handshake, args.count - len(rtts), 0, 0, seconds, retries)


def print_table(rows):
    cols = [("transport", "Transport"), ("size", "Bytes"), ("handshake_ms", "Handshake ms"),
            ("rtt_avg_ms", "RTT avg"), ("rtt_p50_ms", "RTT p50"), ("rtt_p95_ms", "RTT p95"),
            ("jitter_ms", "Jitter"), ("lost", "Lost"), ("loss_pct", "Loss %"), ("reordered", "Reordered"),
            ("retries", "Resends"), ("throughput_kbps", "kbit/s")]
    table = [[h for _, h in cols]] + [["–" if r[k] is None else str(r[k]) for k, _ in cols] for r in rows]
    widths = [max(len(row[i]) for row in table) for i in range(len(cols))]
    for n, row in enumerate(table):
        print("  ".join(cell.rjust(w) if i else cell.ljust(w) for i, (cell, w) in enumerate(zip(row, widths))))
        if n == 0:
            print("  ".join("-" * w for w in widths))


async def run_bench(args, token):
    transports = [t.strip() for t in args.transports.split(",") if t.strip()]
    if "ws" in transports:
        try:
            import websockets  # noqa: F401
        except ImportError:
            print("(websockets is not installed: skipping the WebSocket column. pip install websockets)\n")
            transports.remove("ws")
    rows = []
    if args.mode == "chat":
        if not args.group:
            raise SystemExit("--mode chat needs --group <id> (see the `groups` command)")
        for t in transports:
            print(f"chat: {args.count} messages over {t} ...", flush=True)
            rows.append(await bench_chat(t, args, token))
    else:
        sizes = [int(s) for s in args.sizes.split(",")]
        for size in sizes:
            for t in transports:
                print(f"echo: {args.count} x {size} B over {t} at {args.rate or 'max'}/s ...", flush=True)
                try:
                    rows.append(await bench_echo(t, size, args, token))
                except (ConnectionError, OSError) as e:
                    print(f"  {t} failed: {e}")
    print()
    print_table(rows)
    if args.csv:
        with open(args.csv, "w", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=list(rows[0].keys()))
            writer.writeheader()
            writer.writerows(rows)
        print(f"\nSaved {len(rows)} rows to {args.csv}")
    if args.json:
        with open(args.json, "w") as f:
            json.dump(rows, f, indent=2)
        print(f"Saved {args.json}")


# ---------------------------------------------------------------------------
# chat: a tiny terminal client
# ---------------------------------------------------------------------------

async def run_chat(args, api: Api):
    group = api.group(args.group)
    names = {m["user_id"]: m["display_name"] or m["username"] for m in group["members"]}
    title = group["name"] or ", ".join(n for uid, n in names.items() if uid != api.me["user_id"])
    client = make_client(args.transport, args, api.token)
    await client.open()
    print(f"Connected to {title!r} over {args.transport.upper()}. Type a message and press Enter; Ctrl+C to quit.\n")

    def show(m):
        if m["group_id"] != args.group or m.get("kind") == "reaction":
            return
        who = "You" if m["sender_id"] == api.me["user_id"] else names.get(m["sender_id"], f"user {m['sender_id']}")
        text = "[end-to-end encrypted: open the app to read it]" if m["content"].startswith("e2e1:") else m["content"]
        if m.get("kind") == "system":
            text = f"* {json.loads(m['content']).get('event', 'group change')} *"
        stamp = m["time_sent"][11:16]
        print(f"\r{stamp} {who}: {text}\n> ", end="", flush=True)

    acks: dict[str, asyncio.Future] = {}
    last_id = 0
    history: list[dict] = []
    synced = asyncio.Event()

    async def receiver():
        nonlocal last_id
        while True:
            f = await client.recv()
            if f["type"] == "message":
                last_id = max(last_id, f["message"]["message_id"])
                show(f["message"])
            elif f["type"] == "sync_batch":
                for m in f["messages"]:
                    last_id = max(last_id, m["message_id"])
                    if m["group_id"] == args.group:
                        history.append(m)
                if f["has_more"]:
                    client.send({"type": "sync", "after_id": last_id})  # UDP cuts batches: ask again
                else:
                    synced.set()
            elif f["type"] == "ack" and f["client_msg_id"] in acks:
                acks[f["client_msg_id"]].done() or acks[f["client_msg_id"]].set_result(f)
            elif f["type"] == "error":
                print(f"\r[server] {f['code']}: {f['detail']}\n> ", end="", flush=True)

    async def keepalive():
        while True:
            await asyncio.sleep(10)
            client.send({"type": "ping"})  # UDP: proves we are still here

    tasks = [asyncio.create_task(receiver()), asyncio.create_task(keepalive())]
    client.send({"type": "sync", "after_id": 0})
    try:
        await asyncio.wait_for(synced.wait(), 10)
    except asyncio.TimeoutError:
        print("(history did not arrive completely; live messages still work)")
    for m in history[-10:]:
        show(m)
    print("\r> ", end="", flush=True)

    loop = asyncio.get_running_loop()
    try:
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            text = line.strip()
            if not text:
                print("> ", end="", flush=True)
                continue
            cid = str(uuid.uuid4())
            acks[cid] = loop.create_future()
            frame = {"type": "send", "client_msg_id": cid, "group_id": args.group, "content": text}
            for attempt in range(args.max_tries):  # resend over UDP until acked; same id = no duplicate
                client.send(frame)
                try:
                    await asyncio.wait_for(asyncio.shield(acks[cid]), args.retry)
                    break
                except asyncio.TimeoutError:
                    print(f"\r(no ack yet, resending: try {attempt + 2})\n> ", end="", flush=True)
            else:
                print("\r(not delivered: the server did not answer)\n> ", end="", flush=True)
    finally:
        for t in tasks:
            t.cancel()
        await client.close()


# ---------------------------------------------------------------------------

def main():
    p = argparse.ArgumentParser(description="Relay over raw UDP / TCP / WebSocket (bonus: UDP vs TCP).")
    p.add_argument("--server", default="localhost", help="the laptop's IP address, e.g. 172.20.10.4")
    p.add_argument("--port", type=int, default=8000, help="FastAPI port (login, WebSocket)")
    p.add_argument("--raw-port", type=int, default=9000, help="the server's raw TCP and UDP port (RAW_PORT)")
    p.add_argument("--user", required=True)
    p.add_argument("--password", help="asked for if left out")
    sub = p.add_subparsers(dest="command", required=True)

    sub.add_parser("groups", help="list my chats and their ids")

    b = sub.add_parser("bench", help="compare UDP, TCP and WebSocket")
    b.add_argument("--mode", choices=["echo", "chat"], default="echo")
    b.add_argument("--transports", default="udp,tcp,ws")
    b.add_argument("--sizes", default=DEFAULT_SIZES, help="payload sizes in bytes (echo mode)")
    b.add_argument("--count", type=int, default=200)
    b.add_argument("--rate", type=float, default=50, help="frames per second; 0 = as fast as possible")
    b.add_argument("--timeout", type=float, default=2.0, help="seconds to wait for the last echoes")
    b.add_argument("--group", type=int, help="chat id for --mode chat")
    b.add_argument("--retry", type=float, default=0.5, help="chat mode: resend after this many seconds")
    b.add_argument("--max-tries", type=int, default=8)
    b.add_argument("--csv")
    b.add_argument("--json")

    c = sub.add_parser("chat", help="chat from the terminal over udp or tcp")
    c.add_argument("--transport", choices=["udp", "tcp", "ws"], default="udp")
    c.add_argument("--group", type=int, required=True)
    c.add_argument("--retry", type=float, default=0.5)
    c.add_argument("--max-tries", type=int, default=8)

    args = p.parse_args()
    api = Api(args.server, args.port)
    api.login(args.user, args.password or getpass.getpass(f"Password for {args.user}: "))

    if args.command == "groups":
        for g in api.groups():
            kind = "direct" if g["is_direct"] else "group"
            print(f"{g['group_id']:>5}  {kind:<6}  {g['name'] or '(direct chat)'}")
    elif args.command == "bench":
        asyncio.run(run_bench(args, api.token))
    else:
        try:
            asyncio.run(run_chat(args, api))
        except KeyboardInterrupt:
            print("\nBye.")


if __name__ == "__main__":
    main()
