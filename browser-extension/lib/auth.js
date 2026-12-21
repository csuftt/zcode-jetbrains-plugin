// Mutual authentication helpers for the local bridge handshake.
//
// The plugin generates a random installation token and writes the same value to
// ~/.zcgui/bridge-token and <extension dir>/bridge-token.json. The extension reads
// the latter through chrome.runtime.getURL. Both sides prove knowledge of the token
// with HMAC-SHA256 over per-connection nonces, so a local process that squats a
// bridge port cannot fake a welcome and a spoofed client cannot register without it.

export const HELLO_AUTH_PREFIX = "zcode-bridge:v1:hello:";
export const WELCOME_AUTH_PREFIX = "zcode-bridge:v1:welcome:";

export function helloAuthMessage(clientNonce, instanceId) {
  return `${HELLO_AUTH_PREFIX}${clientNonce}:${instanceId}`;
}

export function welcomeAuthMessage(clientNonce) {
  return `${WELCOME_AUTH_PREFIX}${clientNonce}`;
}

export function randomNonceHex(cryptoImpl, bytes = 16) {
  const array = new Uint8Array(bytes);
  if (cryptoImpl && typeof cryptoImpl.getRandomValues === "function") {
    cryptoImpl.getRandomValues(array);
  } else if (cryptoImpl && typeof cryptoImpl.randomUUID === "function") {
    // Test fallback: derive deterministic bytes from one or more UUIDs.
    let index = 0;
    while (index < bytes) {
      const uuid = String(cryptoImpl.randomUUID()).replace(/-/gu, "");
      for (let i = 0; i + 1 < uuid.length && index < bytes; i += 2) {
        array[index++] = Number.parseInt(uuid.slice(i, i + 2), 16) & 0xff;
      }
    }
  } else {
    for (let i = 0; i < bytes; i += 1) array[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(array, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function hmacSha256Hex(cryptoImpl, token, message) {
  const subtle = cryptoImpl && cryptoImpl.subtle;
  if (!subtle) throw new Error("Web Crypto subtle is unavailable for bridge authentication");
  const encoder = new TextEncoder();
  const key = await subtle.importKey(
    "raw",
    encoder.encode(token),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function constantTimeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
