# Bonus: end-to-end encryption

The server stores and forwards every message without being able to read it. Phones encrypt
before sending and decrypt after receiving. Owner: Yehia.

## What the user sees

- A lock in the corner of every encrypted bubble, and "Encrypted message" in an empty composer.
- Settings, End-to-end encryption: a switch between Encrypted and Plain text (plain is only there
  for the comparison), and this phone's key fingerprint.
- Chat info, Encryption: a 20-digit safety code. Every member's phone shows the same code only if
  they all hold the same key. In the demo, read it out on two phones.
- A message whose key has not reached this phone yet shows "Waiting for the key to this message"
  and fills in when the key arrives.

## The three kinds of key

| Key | Made where | Stored on the server as | Who can use it |
|---|---|---|---|
| User key pair, X25519 | The phone, at first login | Public key in clear; private key locked with the password | Public: anyone. Private: only someone who knows the password |
| Chat key, 32 random bytes, versioned | The first phone to send an encrypted message in that chat | One sealed copy per member | Only members, each with their own private key |
| Per message | Nothing new: the chat key plus a fresh 12-byte random nonce | The ciphertext | Members |

- Private key lock: PBKDF2-SHA256 with 150,000 rounds turns the password into an AES key, and
  AES-256-GCM encrypts the private key with it. That happens at login, the only moment the phone
  knows the password. A new phone downloads the locked key and unlocks it with the same password,
  so history still loads on any device (our first extra feature keeps working).
- Sealing a chat key for a member: make a throw-away X25519 key pair, compute
  X25519(throw-away private, member public), run HKDF-SHA256 over it, then AES-GCM the chat key.
  The member computes the same secret from their private key and the throw-away public key.
  The sealed copy is 92 bytes: 32 public key, 12 nonce, 32 key, 16 tag.
- Message: AES-256-GCM. On the wire the content is `e2e1:<key version>:<base64 of nonce and ciphertext>`.
  GCM's associated data is `relay|group|sender|client_msg_id|kind|reply_to_id`, so a server that
  moved a ciphertext to another chat, sender or reply makes decryption fail.

## Why these choices

- `crypto.subtle` only exists on HTTPS or localhost. Our phones open plain `http://192.168.x.x`,
  so we use the @noble libraries, small audited pure-JavaScript implementations.
  `crypto.getRandomValues` works on plain HTTP, and every random byte comes from it.
- One key per chat, not per message pair. A group message is encrypted once and fanned out
  unchanged, so the server's single code path for sending and syncing stays as it was.
- Symmetric for the messages, as the spec asks, with public keys only to hand out the chat key.
  Without that, every member would have to type a shared passphrase on every phone.
- Content changes, the rest does not. `kind`, `reply_to_id`, ids and times stay readable to the
  server because it needs them for ordering, unread counts and sync.

## Flows

1. First login ever: make a key pair, lock the private key with the password, `PUT /keys/me`.
2. Login on another phone: `GET /keys/me`, unlock with the password, keep the private key in
   localStorage until logout.
3. First encrypted message in a chat: `GET /groups/{id}/keys` returns no version yet, so the phone
   makes key version 1, seals it for every member who has a public key and `POST`s it. The
   primary key on (group_id, version) lets only one phone create a version. A phone that loses
   that race uses the copy the server returns.
4. Someone added: every phone reloads the chat's keys when the "added" system message arrives, and
   a member who holds the key seals a copy for the newcomer.
5. Someone removed or left: they still hold the newest key, so the server answers
   `needs_rotation: true`. The next phone that sends makes version N+1 without them. They can
   still read old messages they already had, and nothing sent after that.
6. Offline: a message to be encrypted waits in the outbox as plain text and is sealed before it
   leaves the phone. After sealing, every resend carries the same ciphertext, so the duplicate
   check on `client_msg_id` still works.

## Where the code is

- `frontend/src/crypto/e2e.js` has the maths with no state.
- `frontend/src/crypto/keyring.js` keeps this phone's keys and talks to `/keys`.
- `frontend/src/realtime/useChat.jsx`: `sealOutbox()` encrypts, and `view.js` decrypts for the screens.
- `app/routers/keys.py`, `app/repository/keys.py` and `app/schemas/keys.py` store keys without
  reading them.
- `app/models.py` adds `user_keys`, `chat_key_versions` and `sealed_chat_keys`.
- Tests: `tests/test_keys.py`.

## Limits, said plainly

- The password reaches the server at login, because `/auth/login` checks it with bcrypt. A
  modified server could keep it and unlock the private key backup. A separate encryption
  passphrase would close that hole, at the cost of a second password.
- The private key and opened chat keys sit in localStorage until logout.
- The server still sees metadata: who talks to whom, when, how long each message is, and which
  message a reaction or reply points at.
- No forward secrecy. Whoever gets a chat key reads every message of that version. Rotating on
  removal limits how much any one key covers.

## For the report: encrypted vs plain

The Metrics page has a "Measured on this phone" section. Send 20 messages with Encrypted, switch
to Plain text in Settings, and send 20 more, on WebSocket and then on SSE. It shows:

- time until the server confirms the save, for all four combinations
- the time to encrypt one message, in microseconds
- the size of the typed text against the size that went on the wire

Expected shape: encryption adds 28 bytes (nonce and tag), plus base64's third, plus the
`e2e1:1:` prefix. A 10-character message becomes about 60 bytes. Encrypting takes well under a
millisecond, so the save time barely changes. Wi-Fi dominates it.

## Questions the TA may ask

- *Can the server read messages?* No. It stores `e2e1:...` text and keys sealed for members. To
  check, open pgAdmin and look at `messages.content`.
- *Why GCM?* It encrypts and authenticates in one step. A changed byte, or a ciphertext moved to
  another chat, fails to decrypt.
- *Why a new nonce every time?* Reusing a nonce with the same GCM key leaks the XOR of two
  plaintexts and breaks authentication. With 12 random bytes per message, a repeat is
  astronomically unlikely.
- *What happens when someone is removed?* The server flags `needs_rotation`, and the next sender
  makes a new key version sealed only for the remaining members.
- *Why does history still work on a new phone?* The private key is stored on the server locked
  with the password, and logging in unlocks it.
