// Shared constants and pure wire helpers for the ZCode Browser Bridge v1 protocol.
// Keep these values in sync with the local loopback bridge in the plugin.

export const PROTOCOL_VERSION = 1;
export const BRIDGE_PATH = "/zcode-browser-bridge/v1";
export const BRIDGE_PORTS = [47821, 47822, 47823, 47824];
export const BRIDGE_APP_ID = "zcode";
export const PROBE_TIMEOUT_MS = 1_000;
export const PING_INTERVAL_MS = 20_000;
export const RECONNECT_MIN_MS = 1_000;
export const RECONNECT_MAX_MS = 15_000;
export const RECONNECT_JITTER_MS = 500;
export const KEEPALIVE_ALARM = "zcode-bridge-keepalive";
// Chrome 120+ allows a minimum alarm period of 30 seconds. This wakes a stopped
// MV3 service worker so it can restore connections, without keeping it alive.
export const KEEPALIVE_PERIOD_MINUTES = 0.5;
export const CDP_PROTOCOL_VERSION = "1.3";
export const GROUP_TITLE = "ZCode";
export const GROUP_COLOR = "blue";
export const WINDOW_WIDTH = 1280;
export const WINDOW_HEIGHT = 900;
export const INSTANCE_ID_KEY = "zcodeBridgeInstanceId";
export const WINDOW_KEY_PREFIX = "zcodeWindow:";
export const GROUP_KEY_PREFIX = "zcodeGroup:";

export const ERROR_CODES = Object.freeze({
  tabNotFound: "tab_not_found",
  attachFailed: "attach_failed",
  notAttached: "not_attached",
  restrictedUrl: "restricted_url",
  badRequest: "bad_request",
});

export class BridgeError extends Error {
  constructor(code, message, owner) {
    super(message);
    this.name = "BridgeError";
    this.code = code;
    if (owner && typeof owner === "object") {
      this.owner = owner;
    }
  }
}

const OWNER_TEXT_LIMIT = 120;

function cleanOwnerText(value, limit = OWNER_TEXT_LIMIT) {
  if (typeof value !== "string") return undefined;
  const text = value.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.slice(0, limit);
}

/**
 * Owner metadata is intentionally short and path-free: workspace keeps only its
 * final path segment so conflict errors never leak a local absolute path.
 */
export function normalizeOwnerMetadata(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  const browserId = cleanOwnerText(raw.browserId, 128);
  const sessionId = cleanOwnerText(raw.sessionId, 64);
  let workspace = cleanOwnerText(raw.workspace, OWNER_TEXT_LIMIT);
  if (workspace) {
    const segments = workspace.replace(/\\/gu, "/").split("/").filter(Boolean);
    workspace = segments.length
      ? cleanOwnerText(segments[segments.length - 1], OWNER_TEXT_LIMIT)
      : undefined;
  }
  const owner = {};
  if (browserId) owner.browserId = browserId;
  if (sessionId) owner.sessionId = sessionId;
  if (workspace) owner.workspace = workspace;
  return Object.keys(owner).length > 0 ? owner : undefined;
}

export function describeOwnerMetadata(owner) {
  if (!owner || typeof owner !== "object") return "";
  const parts = [];
  if (owner.workspace) parts.push(`workspace ${owner.workspace}`);
  if (owner.sessionId) parts.push(`session ${owner.sessionId}`);
  if (parts.length === 0 && owner.browserId) parts.push(`browser ${owner.browserId}`);
  return parts.join(", ");
}

export function bridgePingUrl(port) {
  return `http://127.0.0.1:${port}${BRIDGE_PATH}/ping`;
}

export function bridgeWebSocketUrl(port) {
  return `ws://127.0.0.1:${port}${BRIDGE_PATH}`;
}

export function isValidPingResponse(body) {
  return Boolean(
    body &&
      typeof body === "object" &&
      body.app === BRIDGE_APP_ID &&
      body.protocolVersion === PROTOCOL_VERSION,
  );
}

export function isValidWelcome(message) {
  return Boolean(
    message &&
      typeof message === "object" &&
      message.type === "welcome" &&
      message.app === BRIDGE_APP_ID &&
      message.protocolVersion === PROTOCOL_VERSION,
  );
}

export function parseBridgeMessage(raw) {
  if (typeof raw !== "string") return undefined;
  try {
    const message = JSON.parse(raw);
    return message && typeof message === "object" ? message : undefined;
  } catch {
    return undefined;
  }
}

export function reconnectDelayMs(attempts, random = Math.random) {
  return (
    Math.min(RECONNECT_MAX_MS, RECONNECT_MIN_MS * 2 ** Math.min(attempts, 4)) +
    Math.floor(random() * RECONNECT_JITTER_MS)
  );
}

export function makeHello({
  extensionVersion,
  instanceId,
  browserName,
  browserVersion,
  platform,
  clientNonce,
  auth,
}) {
  const hello = {
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    extensionVersion,
    instanceId,
    browserName,
    browserVersion,
    platform,
  };
  if (clientNonce !== undefined) hello.clientNonce = clientNonce;
  if (auth !== undefined) hello.auth = auth;
  return hello;
}

export function makeSuccessResponse(id, result) {
  return { type: "response", id, result: result ?? {} };
}

export function makeErrorResponse(id, error) {
  const payload = {
    message: error instanceof Error ? error.message : String(error),
  };
  if (error && typeof error.code === "string" && error.code.length > 0) {
    payload.code = error.code;
  }
  if (error && typeof error === "object" && error.owner) {
    const owner = normalizeOwnerMetadata(error.owner);
    if (owner) payload.owner = owner;
  }
  return { type: "response", id, error: payload };
}

export function makeEvent(event, params) {
  return { type: "event", event, params };
}

export function makePong() {
  return { type: "pong" };
}

export function makePing() {
  return { type: "ping" };
}
