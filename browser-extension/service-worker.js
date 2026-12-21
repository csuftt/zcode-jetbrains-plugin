// ZCode Browser Bridge (Chrome/Edge MV3 service worker).
//
// Jobs:
// 1. Connect to the local ZCode plugin/desktop loopback bridge as a WebSocket client.
// 2. Manage tabs ZCode opens in a dedicated window and the "ZCode" tab group.
// 3. Relay chrome.debugger CDP commands and events unchanged.
//
// Page semantics (snapshots, locators, clicks, screenshots) stay in ZCode.

import { createBridgeWorker } from "./lib/worker.js";

// The IDE writes a random installation token into the unpacked extension
// directory; never fall back to an unauthenticated handshake if it is missing.
async function loadBridgeToken() {
  try {
    const response = await fetch(chrome.runtime.getURL("bridge-token.json"), { cache: "no-store" });
    if (!response?.ok) return "";
    const data = await response.json();
    return typeof data?.token === "string" ? data.token : "";
  } catch {
    return "";
  }
}

const worker = createBridgeWorker({
  chrome,
  fetch: (...args) => globalThis.fetch(...args),
  WebSocket: globalThis.WebSocket,
  navigator: globalThis.navigator,
  crypto: globalThis.crypto,
  loadToken: loadBridgeToken,
  setTimeout: (...args) => globalThis.setTimeout(...args),
  clearTimeout: (...args) => globalThis.clearTimeout(...args),
  setInterval: (...args) => globalThis.setInterval(...args),
  clearInterval: (...args) => globalThis.clearInterval(...args),
});

worker.registerListeners();
worker.boot();
