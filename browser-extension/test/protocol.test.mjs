import test from "node:test";
import assert from "node:assert/strict";

import {
  BRIDGE_APP_ID,
  BRIDGE_PATH,
  BRIDGE_PORTS,
  CDP_PROTOCOL_VERSION,
  ERROR_CODES,
  PING_INTERVAL_MS,
  PROTOCOL_VERSION,
  BridgeError,
  bridgePingUrl,
  bridgeWebSocketUrl,
  isValidPingResponse,
  isValidWelcome,
  makeErrorResponse,
  makeEvent,
  makeHello,
  makePing,
  makePong,
  makeSuccessResponse,
  normalizeOwnerMetadata,
  describeOwnerMetadata,
  parseBridgeMessage,
  reconnectDelayMs,
} from "../lib/protocol.js";
import { isAllowedTabUrl, isRestrictedTabUrl } from "../lib/url-policy.js";

test("protocol v1 constants match the official bridge", () => {
  assert.equal(PROTOCOL_VERSION, 1);
  assert.equal(BRIDGE_PATH, "/zcode-browser-bridge/v1");
  assert.deepEqual(BRIDGE_PORTS, [47821, 47822, 47823, 47824]);
  assert.equal(BRIDGE_APP_ID, "zcode");
  assert.equal(CDP_PROTOCOL_VERSION, "1.3");
  assert.equal(PING_INTERVAL_MS, 20_000);
  assert.equal(bridgePingUrl(47821), "http://127.0.0.1:47821/zcode-browser-bridge/v1/ping");
  assert.equal(bridgeWebSocketUrl(47821), "ws://127.0.0.1:47821/zcode-browser-bridge/v1");
  assert.deepEqual(ERROR_CODES, {
    tabNotFound: "tab_not_found",
    attachFailed: "attach_failed",
    notAttached: "not_attached",
    restrictedUrl: "restricted_url",
    badRequest: "bad_request",
  });
});

test("ping and welcome validation requires app zcode and protocolVersion 1", () => {
  assert.equal(isValidPingResponse({ app: "zcode", protocolVersion: 1 }), true);
  assert.equal(isValidPingResponse({ app: "other", protocolVersion: 1 }), false);
  assert.equal(isValidPingResponse({ app: "zcode", protocolVersion: 2 }), false);
  assert.equal(isValidPingResponse(null), false);

  assert.equal(
    isValidWelcome({ type: "welcome", app: "zcode", protocolVersion: 1, appName: "ZCode" }),
    true,
  );
  assert.equal(
    isValidWelcome({ type: "welcome", app: "other", protocolVersion: 1 }),
    false,
  );
  assert.equal(isValidWelcome({ type: "hello", app: "zcode", protocolVersion: 1 }), false);
});

test("wire message builders and parser preserve request ids and errors", () => {
  assert.deepEqual(
    makeHello({
      extensionVersion: "0.1.3",
      instanceId: "instance-1234",
      browserName: "Google Chrome",
      browserVersion: "131",
      platform: "Windows",
    }),
    {
      type: "hello",
      protocolVersion: 1,
      extensionVersion: "0.1.3",
      instanceId: "instance-1234",
      browserName: "Google Chrome",
      browserVersion: "131",
      platform: "Windows",
    },
  );
  assert.deepEqual(makePing(), { type: "ping" });
  assert.deepEqual(makePong(), { type: "pong" });
  assert.deepEqual(makeSuccessResponse(7, { tabId: 1 }), {
    type: "response",
    id: 7,
    result: { tabId: 1 },
  });
  assert.deepEqual(makeSuccessResponse(8, undefined), { type: "response", id: 8, result: {} });
  assert.deepEqual(makeErrorResponse(9, new BridgeError("restricted_url", "nope")), {
    type: "response",
    id: 9,
    error: { message: "nope", code: "restricted_url" },
  });
  assert.deepEqual(makeErrorResponse(10, new Error("plain")), {
    type: "response",
    id: 10,
    error: { message: "plain" },
  });
  assert.deepEqual(
    makeErrorResponse(
      11,
      new BridgeError("attach_failed", "already controlled", {
        browserId: "extension:instance-1234",
        sessionId: "session-a",
        workspace: "C:\\Users\\secret\\project-a",
      }),
    ),
    {
      type: "response",
      id: 11,
      error: {
        message: "already controlled",
        code: "attach_failed",
        owner: { browserId: "extension:instance-1234", sessionId: "session-a", workspace: "project-a" },
      },
    },
  );
  assert.deepEqual(makeEvent("tabs.removed", { tabId: 3 }), {
    type: "event",
    event: "tabs.removed",
    params: { tabId: 3 },
  });

  assert.deepEqual(parseBridgeMessage('{"type":"ping"}'), { type: "ping" });
  assert.equal(parseBridgeMessage("not json"), undefined);
  assert.equal(parseBridgeMessage(null), undefined);
  assert.equal(parseBridgeMessage('"string"'), undefined);
});

test("owner metadata is normalized to short, path-free fields", () => {
  assert.equal(normalizeOwnerMetadata(null), undefined);
  assert.equal(normalizeOwnerMetadata({}), undefined);
  assert.deepEqual(
    normalizeOwnerMetadata({
      browserId: " extension:instance-1234 ",
      sessionId: "  session-a  ",
      workspace: "C:\\Users\\secret\\ my project \\",
      extra: "ignored",
    }),
    { browserId: "extension:instance-1234", sessionId: "session-a", workspace: "my project" },
  );
  assert.deepEqual(
    normalizeOwnerMetadata({ workspace: "/home/me/project-a/" }),
    { workspace: "project-a" },
  );
  assert.equal(
    describeOwnerMetadata({ browserId: "extension:instance", sessionId: "session-a", workspace: "proj" }),
    "workspace proj, session session-a",
  );
  assert.equal(describeOwnerMetadata({ browserId: "extension:instance" }), "browser extension:instance");
  assert.equal(describeOwnerMetadata(undefined), "");
});

test("reconnect delay uses bounded exponential backoff with jitter", () => {
  assert.equal(reconnectDelayMs(0, () => 0), 1_000);
  assert.equal(reconnectDelayMs(1, () => 0), 2_000);
  assert.equal(reconnectDelayMs(2, () => 0), 4_000);
  assert.equal(reconnectDelayMs(3, () => 0), 8_000);
  assert.equal(reconnectDelayMs(4, () => 0), 15_000);
  assert.equal(reconnectDelayMs(9, () => 0), 15_000);
  assert.equal(reconnectDelayMs(0, () => 0.5), 1_250);
  assert.equal(reconnectDelayMs(9, () => 0.999), 15_499);
});

test("URL policy allows only http, https and about:blank ordinary pages", () => {
  for (const url of [
    "https://example.com/",
    "http://localhost:3000/app",
    "https://example.com/path?q=1#hash",
    "about:blank",
  ]) {
    assert.equal(isAllowedTabUrl(url), true, url);
    assert.equal(isRestrictedTabUrl(url), false, url);
  }

  for (const url of [
    "",
    "   ",
    null,
    "chrome://settings",
    "chrome-extension://abcdefghijklmnop/page.html",
    "chrome-untrusted://example/",
    "chrome-search://local-ntp/local-ntp.html",
    "devtools://devtools/bundled/inspector.html",
    "edge://settings/profiles",
    "view-source:https://example.com/",
    "file:///C:/secret.txt",
    "data:text/html,<h1>hi</h1>",
    "blob:https://example.com/id",
    "https://chromewebstore.google.com/detail/example/abc",
    "https://chrome.google.com/webstore/detail/example/abc",
    "not a url",
  ]) {
    assert.equal(isAllowedTabUrl(url), false, String(url));
    assert.equal(isRestrictedTabUrl(url), true, String(url));
  }
});
