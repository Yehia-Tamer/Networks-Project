// End-to-end encryption: the maths, with no state and no network. Bonus feature.
//
// Why @noble instead of the browser's crypto.subtle: crypto.subtle only exists on HTTPS or
// localhost, and the phones open plain http://192.168.x.x. @noble/* are small, audited, pure-JS
// libraries; crypto.getRandomValues (used for every random byte) works on plain HTTP.
//
// The three kinds of key:
//   1. Each USER has an X25519 key pair, made on their phone at first login.
//        public key   -> stored on the server for anyone to use
//        private key  -> stored on the server ONLY locked with their password:
//                        PBKDF2-SHA256 (150,000 rounds) turns the password into an AES key,
//                        and AES-256-GCM encrypts the private key with it (lockPrivateKey).
//   2. Each CHAT has a random 32-byte AES key (newChatKey), with a version number.
//        It is "sealed" separately for every member (sealChatKey): an envelope that only that
//        member's private key opens. The server stores the envelopes, never the key.
//   3. Each MESSAGE is AES-256-GCM encrypted with the chat key (encryptMessage). GCM also signs
//        it: changing one byte, or moving it to another chat or sender, makes decryption fail.
//
// What goes over the wire for an encrypted message:   e2e1:<key version>:<base64(nonce|ciphertext)>
//
// Owner: Yehia
import { gcm } from "@noble/ciphers/aes.js";
import { bytesToUtf8, randomBytes, utf8ToBytes } from "@noble/ciphers/utils.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { pbkdf2Async } from "@noble/hashes/pbkdf2.js";
import { sha256 } from "@noble/hashes/sha2.js";

export const PREFIX = "e2e1:";
const PBKDF2_ROUNDS = 150_000;  // ~0.3 s on a laptop, ~1 s on a phone: slow for password guessing
const NONCE_BYTES = 12;         // GCM's standard nonce size; a fresh random one for every message
const SEAL_INFO = utf8ToBytes("relay chat key v1");

// ---------------------------------------------------------------- base64 <-> bytes

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

export function fromBase64(text) {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// ---------------------------------------------------------------- 1. the user's key pair

export function generateKeyPair() {
  const { secretKey, publicKey } = x25519.keygen();
  return { secretKey, publicKey };
}

export const publicKeyOf = (secretKey) => x25519.getPublicKey(secretKey);

// Lock the private key with the password, so it can be stored on the server and fetched on a
// new phone. Without the password it is just random-looking bytes.
export async function lockPrivateKey(secretKey, password) {
  const salt = randomBytes(16);
  const nonce = randomBytes(NONCE_BYTES);
  const wrapKey = await pbkdf2Async(sha256, utf8ToBytes(password), salt, { c: PBKDF2_ROUNDS, dkLen: 32 });
  const ciphertext = gcm(wrapKey, nonce).encrypt(secretKey);
  return JSON.stringify({
    v: 1, kdf: "pbkdf2-sha256", iterations: PBKDF2_ROUNDS,
    salt: toBase64(salt), nonce: toBase64(nonce), ciphertext: toBase64(ciphertext),
  });
}

// Throws if the password is wrong (GCM's tag check fails).
export async function unlockPrivateKey(backupJson, password) {
  const b = JSON.parse(backupJson);
  const wrapKey = await pbkdf2Async(sha256, utf8ToBytes(password), fromBase64(b.salt),
    { c: b.iterations || PBKDF2_ROUNDS, dkLen: 32 });
  return gcm(wrapKey, fromBase64(b.nonce)).decrypt(fromBase64(b.ciphertext));
}

// ---------------------------------------------------------------- 2. chat keys

export const newChatKey = () => randomBytes(32);

// Seal a chat key for one member ("an envelope only they can open"):
//   - make a throw-away (ephemeral) key pair
//   - X25519(ephemeral private, member's public) = a secret only we and that member can compute
//   - HKDF turns that secret into an AES key; AES-GCM encrypts the chat key with it
// Output: ephemeral public key (32) | nonce (12) | encrypted chat key + tag (48) = 92 bytes.
export function sealChatKey(chatKey, recipientPublicKey) {
  const eph = x25519.keygen();
  const shared = x25519.getSharedSecret(eph.secretKey, recipientPublicKey);
  const wrapKey = hkdf(sha256, shared, concat(eph.publicKey, recipientPublicKey), SEAL_INFO, 32);
  const nonce = randomBytes(NONCE_BYTES);
  return toBase64(concat(eph.publicKey, nonce, gcm(wrapKey, nonce).encrypt(chatKey)));
}

// The member opens their envelope: X25519(my private, ephemeral public) is the same secret.
export function openChatKey(sealedB64, mySecretKey) {
  const raw = fromBase64(sealedB64);
  const ephPublic = raw.slice(0, 32);
  const nonce = raw.slice(32, 44);
  const shared = x25519.getSharedSecret(mySecretKey, ephPublic);
  const wrapKey = hkdf(sha256, shared, concat(ephPublic, publicKeyOf(mySecretKey)), SEAL_INFO, 32);
  return gcm(wrapKey, nonce).decrypt(raw.slice(44));
}

// ---------------------------------------------------------------- 3. messages

// "Additional authenticated data": not secret, but signed together with the message. A server
// that moved this ciphertext to another chat, sender, id or reply would make decryption fail.
export function aadFor(m) {
  return utf8ToBytes(`relay|${m.group_id}|${m.sender_id}|${m.client_msg_id}|${m.kind || "text"}|${m.reply_to_id ?? ""}`);
}

export const isEncrypted = (content) => typeof content === "string" && content.startsWith(PREFIX);

export function encryptMessage(chatKey, version, text, aad) {
  const nonce = randomBytes(NONCE_BYTES);
  const ciphertext = gcm(chatKey, nonce, aad).encrypt(utf8ToBytes(text));
  return `${PREFIX}${version}:${toBase64(concat(nonce, ciphertext))}`;
}

// "e2e1:3:AbC..." -> { version: 3, data: "AbC..." }, or null if it is not our format.
export function parseEnvelope(content) {
  if (!isEncrypted(content)) return null;
  const rest = content.slice(PREFIX.length);
  const colon = rest.indexOf(":");
  const version = Number(rest.slice(0, colon));
  if (colon < 1 || !Number.isInteger(version)) return null;
  return { version, data: rest.slice(colon + 1) };
}

// Throws if the key is wrong or anything was changed on the way.
export function decryptMessage(chatKey, envelope, aad) {
  const raw = fromBase64(envelope.data);
  return bytesToUtf8(gcm(chatKey, raw.slice(0, NONCE_BYTES), aad).decrypt(raw.slice(NONCE_BYTES)));
}

// ---------------------------------------------------------------- safety code

// A short number derived from the chat key. Every member's phone shows the same code only if
// they all hold the same key: read it out loud to check nobody was given a different one.
export function safetyCode(chatKey) {
  const h = sha256(concat(utf8ToBytes("relay safety code"), chatKey));
  const groups = [];
  for (let i = 0; i < 4; i += 1) {
    const n = ((h[i * 3] << 16) | (h[i * 3 + 1] << 8) | h[i * 3 + 2]) % 100000;
    groups.push(String(n).padStart(5, "0"));
  }
  return groups.join(" ");
}

export const fingerprint = (publicKey) => toBase64(sha256(publicKey)).slice(0, 12);
