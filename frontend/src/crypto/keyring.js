// The keyring: this phone's private key, and every chat key it has opened. Bonus feature.
//
// It is a small external store (subscribe + getVersion), like realtime/store.js: when a chat key
// arrives from the server, the version number goes up and React shows the messages that were
// waiting for it.
//
// Where each secret lives:
//   private key   in localStorage ("relay:<id>:e2e-secret"), put there at login while we still
//                 have the password (setUpKeys). Deleted on logout with the rest of the user's data.
//   chat keys     opened on demand from the server's sealed copies, and kept in localStorage
//                 ("relay:<id>:chat-keys") so a phone can still encrypt and read while offline.
//
// Owner: Yehia
import * as e2e from "./e2e";
import { getChatKeys, getMyKey, postChatKeys, putMyKey } from "../api/endpoints";
import { loadJSON, saveJSON, userKey } from "../realtime/storage";

const REFRESH_AFTER_MS = 60_000; // re-check a chat's key info at most once a minute when sending
const RETRY_FETCH_MS = 4_000;    // don't ask again for a missing key more often than this
const MAX_CACHE = 5000;          // decrypted texts kept in memory

const secretKeyName = (userId) => userKey(userId, "e2e-secret");

// Right after login / register, while we still know the password:
//   first phone ever: make a key pair, lock the private key with the password, upload both
//   any later phone:  download the locked private key and unlock it with the password
export async function setUpKeys(userId, password) {
  let mine = null;
  try {
    mine = await getMyKey();
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  let secret;
  if (mine) {
    secret = await e2e.unlockPrivateKey(mine.key_backup, password);
  } else {
    const pair = e2e.generateKeyPair();
    const backup = await e2e.lockPrivateKey(pair.secretKey, password);
    try {
      await putMyKey({ public_key: e2e.toBase64(pair.publicKey), key_backup: backup });
      secret = pair.secretKey;
    } catch (err) {
      if (err.status === 409) return setUpKeys(userId, password); // another phone just did it
      throw err;
    }
  }
  saveJSON(secretKeyName(userId), e2e.toBase64(secret));
  return secret;
}

export function createKeyring(userId) {
  const saved = loadJSON(secretKeyName(userId), null);
  let secret = saved ? e2e.fromBase64(saved) : null;

  // groupId -> { keys: { [version]: Uint8Array }, latest, needsRotation, members, fetchedAt }
  const chats = new Map();
  for (const [gid, versions] of Object.entries(loadJSON(userKey(userId, "chat-keys"), {}))) {
    const keys = {};
    for (const [v, b64] of Object.entries(versions)) keys[v] = e2e.fromBase64(b64);
    const latest = Math.max(...Object.keys(keys).map(Number));
    chats.set(Number(gid), { keys, latest, needsRotation: false, members: null, fetchedAt: 0 });
  }

  const inflight = new Map();   // groupId -> Promise of refresh()
  const lastAsked = new Map();  // groupId -> time of the last fetch started by decrypt()
  const texts = new Map();      // ciphertext -> decrypted text (each ciphertext is unique: random nonce)
  const listeners = new Set();
  let version = 0;

  const notify = () => { version += 1; listeners.forEach((l) => l()); };

  function persist() {
    const out = {};
    for (const [gid, c] of chats) {
      out[gid] = Object.fromEntries(Object.entries(c.keys).map(([v, k]) => [v, e2e.toBase64(k)]));
    }
    saveJSON(userKey(userId, "chat-keys"), out);
  }

  // ------------------------------------------------------------ talking to the server

  // Fetch this chat's key info, open every copy sealed for me, and hand the newest key to
  // members who don't have it yet (they joined later, or set up encryption later).
  async function fetchKeys(groupId) {
    const info = await getChatKeys(groupId);
    return absorb(groupId, info);
  }

  async function absorb(groupId, info) {
    const entry = chats.get(groupId) ?? { keys: {} };
    for (const k of info.my_keys) {
      if (entry.keys[k.version]) continue;
      try {
        entry.keys[k.version] = e2e.openChatKey(k.sealed_key, secret);
      } catch {
        // Sealed for an older key pair of mine (should not happen): skip that version.
      }
    }
    entry.latest = info.latest_version;
    entry.needsRotation = info.needs_rotation;
    entry.members = info.members;
    entry.fetchedAt = Date.now();
    chats.set(groupId, entry);
    persist();
    notify();

    // Share the newest key with members who lack it, if I hold it.
    const key = entry.latest && entry.keys[entry.latest];
    const missing = key ? info.members.filter((m) => m.public_key && !m.has_latest) : [];
    if (missing.length && !info.needs_rotation) {
      const sealed = missing.map((m) => ({ user_id: m.user_id, sealed_key: e2e.sealChatKey(key, e2e.fromBase64(m.public_key)) }));
      postChatKeys(groupId, entry.latest, sealed).catch(() => { /* someone else did it, or offline */ });
    }
    return entry;
  }

  function refresh(groupId) {
    if (!secret) return Promise.reject(new Error("Encryption is locked on this phone"));
    if (!inflight.has(groupId)) {
      const p = fetchKeys(groupId).finally(() => inflight.delete(groupId));
      inflight.set(groupId, p);
    }
    return inflight.get(groupId);
  }

  // Make a new key version and seal it for every member who has a public key (me included).
  async function createVersion(groupId, entry) {
    const next = (entry.latest || 0) + 1;
    const key = e2e.newChatKey();
    const sealed = entry.members
      .filter((m) => m.public_key)
      .map((m) => ({ user_id: m.user_id, sealed_key: e2e.sealChatKey(key, e2e.fromBase64(m.public_key)) }));
    try {
      // The server's answer holds the copy that WON (another phone may have made this version
      // a moment before us): absorbing it means we always use the same key as everyone else.
      return await absorb(groupId, await postChatKeys(groupId, next, sealed));
    } catch (err) {
      if (err.status === 409) return refresh(groupId);
      throw err;
    }
  }

  // ------------------------------------------------------------ what the app uses

  // The key to ENCRYPT with in this chat: { version, key }. Makes one if the chat has none, or a
  // new one if someone who held the newest key has left the chat.
  async function forSending(groupId) {
    if (!secret) throw new Error("Encryption is locked on this phone");
    let entry = chats.get(groupId);
    const fresh = entry?.fetchedAt && Date.now() - entry.fetchedAt < REFRESH_AFTER_MS;
    if (!fresh) {
      try {
        entry = await refresh(groupId);
      } catch (err) {
        // Offline: a key we opened before is good enough to encrypt with; the server checks
        // membership when the message arrives anyway.
        if (entry?.latest && entry.keys[entry.latest]) return { version: entry.latest, key: entry.keys[entry.latest] };
        throw err;
      }
    }
    // No key yet, someone left, or nobody has shared the newest key with me yet (I set up
    // encryption after it was made): make a new version for everyone, so sending never waits.
    for (let attempt = 0; attempt < 3 && (!entry.latest || entry.needsRotation || !entry.keys[entry.latest]); attempt += 1) {
      entry = await createVersion(groupId, entry);
    }
    const key = entry.keys[entry.latest];
    if (!key) throw new Error("Couldn't set up encryption for this chat");
    return { version: entry.latest, key };
  }

  // Decrypt one stored message. Returns { text } or { pending: true } (key not here yet: it is
  // being fetched, and the screen updates when it arrives) or { failed: true }.
  function decrypt(m) {
    const cached = texts.get(m.content);
    if (cached !== undefined) return cached;
    const envelope = e2e.parseEnvelope(m.content);
    if (!envelope) return { failed: true };
    const key = chats.get(m.group_id)?.keys[envelope.version];
    if (!key) {
      const last = lastAsked.get(m.group_id) ?? 0;
      if (secret && Date.now() - last > RETRY_FETCH_MS) {
        lastAsked.set(m.group_id, Date.now());
        refresh(m.group_id).catch(() => {});
      }
      return { pending: true };
    }
    let result;
    try {
      result = { text: e2e.decryptMessage(key, envelope, e2e.aadFor(m)) };
    } catch {
      result = { failed: true }; // changed on the way, or not meant for this chat / sender
    }
    if (texts.size > MAX_CACHE) texts.clear();
    texts.set(m.content, result);
    return result;
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getVersion: () => version,
    isUnlocked: () => !!secret,
    publicFingerprint: () => (secret ? e2e.fingerprint(e2e.publicKeyOf(secret)) : null),

    // Unlock on a phone that is logged in but has no private key (e.g. logged in before this
    // feature existed). Throws on a wrong password.
    async unlock(password) {
      secret = await setUpKeys(userId, password);
      notify();
    },

    forSending,
    decrypt,
    prefetch: (groupId) => { if (secret) refresh(Number(groupId)).catch(() => {}); },
    // Someone joined / left: re-check now, so new members get the key and leavers trigger a new one.
    invalidate(groupId) {
      const entry = chats.get(Number(groupId));
      if (entry) entry.fetchedAt = 0;
      if (secret) refresh(Number(groupId)).catch(() => {});
    },
    // For the chat info panel: the newest version and its safety code.
    describe(groupId) {
      const entry = chats.get(Number(groupId));
      const key = entry?.latest && entry.keys[entry.latest];
      return {
        version: entry?.latest ?? null,
        safetyCode: key ? e2e.safetyCode(key) : null,
        withoutKey: entry?.members?.filter((m) => !m.public_key).map((m) => m.user_id) ?? [],
      };
    },
  };
}
