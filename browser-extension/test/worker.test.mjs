import test from "node:test";
import assert from "node:assert/strict";

const assertEquals = assert.equal;
const assertMatch = assert.match;

import {
  ERROR_CODES,
  KEEPALIVE_ALARM,
  PROTOCOL_VERSION,
  BridgeError,
} from "../lib/protocol.js";
import { createBridgeWorker } from "../lib/worker.js";
import { helloAuthMessage, hmacSha256Hex, welcomeAuthMessage } from "../lib/auth.js";
import {
  createFakeChrome,
  createFakeTimers,
  createFakeWebSocketClass,
  createProbeFetch,
  flushAsync,
} from "./helpers.mjs";

const TEST_TOKEN = "test-bridge-token-abcdefghijklmnop";
const DEFAULT_BRANDS = [
  { brand: "Not_A Brand", version: "24" },
  { brand: "Chromium", version: "131" },
  { brand: "Google Chrome", version: "131.0.0.0" },
];

function createHarness({
  chromeOptions = {},
  reachable = true,
  probeBody,
  brands = DEFAULT_BRANDS,
  extensionVersion = "0.1.3",
  random = () => 0,
  randomUUID = () => "11111111-1111-4111-8111-111111111111",
  token = TEST_TOKEN,
} = {}) {
  const fakeChrome = createFakeChrome({ ...chromeOptions, extensionVersion });
  const timers = createFakeTimers();
  const { FakeWebSocket, instances } = createFakeWebSocketClass();
  const fetches = [];
  const fetchImpl = createProbeFetch({ reachable, calls: fetches, body: probeBody });
  const worker = createBridgeWorker({
    chrome: fakeChrome.chrome,
    fetch: fetchImpl,
    WebSocket: FakeWebSocket,
    navigator: { userAgentData: { brands, platform: "Windows" } },
    crypto: {
      subtle: globalThis.crypto.subtle,
      getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto),
      randomUUID,
    },
    loadToken: async () => token,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    random,
  });
  return { worker, ...fakeChrome, timers, FakeWebSocket, instances, fetches };
}

async function bootHarness(harness) {
  harness.worker.registerListeners();
  await harness.worker.boot();
  await flushAsync();
}

function socketFor(harness, port) {
  return harness.instances.find(
    (socket) => socket.url === `ws://127.0.0.1:${port}/zcode-browser-bridge/v1`,
  );
}

async function waitForHello(socket) {
  for (let i = 0; i < 100; i += 1) {
    const hello = socket.sent.find((message) => message.type === "hello");
    if (hello) return hello;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return undefined;
}

async function welcomeFor(socket, token = TEST_TOKEN) {
  const hello = await waitForHello(socket);
  assert.ok(hello && typeof hello.clientNonce === "string", "hello with clientNonce must be sent first");
  const auth = await hmacSha256Hex(
    { subtle: globalThis.crypto.subtle },
    token,
    welcomeAuthMessage(hello.clientNonce),
  );
  return { type: "welcome", app: "zcode", protocolVersion: PROTOCOL_VERSION, appName: "ZCode", auth };
}

async function waitForLinkState(link, expected) {
  for (let i = 0; i < 100; i += 1) {
    if (link.state === expected) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.equal(link.state, expected);
}

async function openAndWelcome(harness, port) {
  const socket = socketFor(harness, port);
  assert.ok(socket, `no WebSocket for port ${port}`);
  socket.open();
  await waitForHello(socket);
  socket.receive(await welcomeFor(socket));
  await waitForLinkState(harness.worker.links.get(port), "open");
  return socket;
}

test("connects to every bridge port, sends hello, heartbeats, reconnects and detaches on close", async () => {
  const h = createHarness();
  h.addTab({ id: 1, windowId: 10, url: "https://example.com/", title: "Example" });
  await bootHarness(h);

  assert.equal(h.fetches.length, 4);
  assert.deepEqual(
    h.fetches.map((call) => new URL(call.url).pathname),
    Array(4).fill("/zcode-browser-bridge/v1/ping"),
  );
  assert.deepEqual(
    h.fetches.map((call) => Number(new URL(call.url).port)),
    [47821, 47822, 47823, 47824],
  );
  for (const call of h.fetches) {
    assert.equal(call.init.cache, "no-store");
    assert.equal(call.init.credentials, "omit");
  }
  assert.equal(h.instances.length, 4);

  const ws = socketFor(h, 47821);
  assert.equal(ws.url, "ws://127.0.0.1:47821/zcode-browser-bridge/v1");
  ws.open();
  const hello = await waitForHello(ws);
  assertEquals(hello.type, "hello");
  assertEquals(hello.protocolVersion, 1);
  assertEquals(hello.extensionVersion, "0.1.3");
  assertEquals(hello.instanceId, "11111111-1111-4111-8111-111111111111");
  assertEquals(hello.browserName, "Google Chrome");
  assertEquals(hello.browserVersion, "131.0.0.0");
  assertEquals(hello.platform, "Windows");
  assertMatch(hello.clientNonce, /^[0-9a-f]{32}$/u);
  assertEquals(
    hello.auth,
    await hmacSha256Hex(
      { subtle: globalThis.crypto.subtle },
      TEST_TOKEN,
      helloAuthMessage(hello.clientNonce, hello.instanceId),
    ),
  );

  ws.receive(await welcomeFor(ws));
  await waitForLinkState(h.worker.links.get(47821), "open");
  const link = h.worker.links.get(47821);
  assert.equal(link.state, "open");
  assert.equal(link.appName, "ZCode");
  assert.equal(link.attempts, 0);

  assert.ok([...h.timers.intervals.values()].some((timer) => timer.ms === 20_000));
  h.timers.runIntervals();
  assert.deepEqual(ws.sent.at(-1), { type: "ping" });

  ws.receive({ type: "ping" });
  await flushAsync();
  assert.deepEqual(ws.sent.at(-1), { type: "pong" });

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  assert.equal(h.worker.debuggees.get(1).port, 47821);

  ws.serverClose();
  await flushAsync();
  assert.equal(link.state, "idle");
  assert.equal(link.attempts, 1);
  assert.notEqual(link.timer, undefined);
  assert.equal(h.worker.debuggees.has(1), false);
  assert.ok(h.calls.detach.some((target) => target.tabId === 1));
  assert.ok(h.state.tabs.has(1), "closing the link must not close the user's tab");

  const fetchesBeforeReconnect = h.fetches.length;
  assert.equal(await h.timers.runNextTimeout(), true);
  assert.equal(h.fetches.length, fetchesBeforeReconnect + 1);
  assert.equal(h.instances.length, 5);
  assert.equal(new URL(h.fetches.at(-1).url).port, "47821");

  const reconnected = h.instances.at(-1);
  reconnected.open();
  await waitForHello(reconnected);
  reconnected.receive(await welcomeFor(reconnected));
  await waitForLinkState(link, "open");
  assert.equal(link.state, "open");
  assert.equal(link.attempts, 0);
});

test("concurrent connections reuse one persisted instance id", async () => {
  let created = 0;
  const h = createHarness({
    randomUUID: () => {
      created += 1;
      return `22222222-2222-4222-8222-${String(created).padStart(12, "0")}`;
    },
  });
  await bootHarness(h);
  const ws0 = socketFor(h, 47821);
  const ws1 = socketFor(h, 47822);
  ws0.open();
  ws1.open();
  await waitForHello(ws0);
  await waitForHello(ws1);

  assert.equal(created, 1);
  assert.equal(ws0.sent[0].instanceId, ws1.sent[0].instanceId);
  assert.equal(h.state.storage.local.get("zcodeBridgeInstanceId"), ws0.sent[0].instanceId);
});

test("rejects welcome with a foreign app or protocol version", async () => {  const h = createHarness();
  await bootHarness(h);
  const ws = socketFor(h, 47821);
  ws.open();
  await flushAsync();
  ws.receive({ type: "welcome", app: "not-zcode", protocolVersion: 1 });
  await flushAsync();

  assert.equal(ws.readyState, h.FakeWebSocket.CLOSED);
  const link = h.worker.links.get(47821);
  assert.equal(link.state, "idle");
  assert.notEqual(link.timer, undefined);
});

test("failed probes stay offline and reconnect with exponential backoff", async () => {
  const h = createHarness({ reachable: false });
  await bootHarness(h);

  assert.equal(h.instances.length, 0);
  for (const port of [47821, 47822, 47823, 47824]) {
    const link = h.worker.links.get(port);
    assert.equal(link.state, "idle");
    assert.equal(link.attempts, 1);
    assert.notEqual(link.timer, undefined);
  }
  assert.equal(h.timers.timeouts.size, 4);
  assert.ok([...h.timers.timeouts.values()].every((timer) => timer.ms === 1_000));

  const fetchesBefore = h.fetches.length;
  await h.timers.runNextTimeout();
  assert.equal(h.fetches.length, fetchesBefore + 1);
  const link = h.worker.links.get(47821);
  assert.equal(link.attempts, 2);
  assert.equal(h.timers.timeouts.size, 4);
  assert.ok([...h.timers.timeouts.values()].some((timer) => timer.ms === 2_000));
});

test("rejects a ping response with the wrong protocol version", async () => {
  const h = createHarness({ probeBody: { app: "zcode", protocolVersion: 2 } });
  await bootHarness(h);
  assert.equal(h.instances.length, 0);
  assert.equal(h.worker.links.get(47821).attempts, 1);
});

test("browser identity prefers the specific brand and falls back to Chromium", () => {
  const edge = createHarness({
    brands: [
      { brand: "Not_A Brand", version: "8" },
      { brand: "Chromium", version: "130" },
      { brand: "Microsoft Edge", version: "130.0.0.0" },
    ],
  });
  assert.deepEqual(edge.worker.browserIdentity(), {
    browserName: "Microsoft Edge",
    browserVersion: "130.0.0.0",
    platform: "Windows",
  });

  const chromium = createHarness({
    brands: [{ brand: "Chromium", version: "140.0.0.0" }],
  });
  assert.equal(chromium.worker.browserIdentity().browserName, "Chromium");
});

test("start clears stale debugger targets before opening connections", async () => {
  const h = createHarness({
    chromeOptions: {
      targets: [
        { attached: true, tabId: 99 },
        { attached: false, tabId: 98 },
        { attached: true },
      ],
    },
  });
  h.worker.registerListeners();
  await h.worker.boot();
  await flushAsync();

  assert.deepEqual(h.calls.detach, [{ tabId: 99 }]);
  assert.equal(h.calls.alarmsCreate.length, 1);
  assert.equal(h.calls.alarmsCreate[0].name, KEEPALIVE_ALARM);
  assert.equal(h.calls.alarmsCreate[0].info.periodInMinutes, 0.5);
});

test("tabs.list filters normal windows and tabInfo exposes group metadata", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [
        {
          id: 1,
          windowId: 10,
          url: "https://example.com/a",
          title: "Example",
          active: true,
          groupId: 5,
          status: "complete",
          lastAccessed: 123,
          width: 800,
          height: 600,
        },
        {
          id: 2,
          windowId: 10,
          url: "chrome://settings",
          title: "Settings",
          active: false,
          groupId: -1,
        },
        {
          id: 3,
          windowId: 11,
          url: "https://example.com/b",
          title: "Popup",
          active: true,
          groupId: -1,
        },
        {
          id: 4,
          windowId: 10,
          url: "file:///tmp/x",
          title: "File",
          active: false,
          groupId: -1,
        },
      ],
      windows: [
        { id: 10, type: "normal" },
        { id: 11, type: "popup" },
      ],
      groups: [{ id: 5, windowId: 10, title: "ZCode", color: "blue" }],
    },
  });
  h.state.tabs.set("bad", { windowId: 10, url: "https://bad", title: "Bad" });

  const tabs = await h.worker.dispatch(47821, "tabs.list", {});
  assert.deepEqual(h.calls.tabsQuery.at(-1), { windowType: "normal" });
  assert.deepEqual(tabs.map((tab) => tab.tabId), [1, 2, 4]);
  assert.deepEqual(tabs[0], {
    tabId: 1,
    windowId: 10,
    url: "https://example.com/a",
    title: "Example",
    active: true,
    groupId: 5,
    groupTitle: "ZCode",
    status: "complete",
    lastAccessed: 123,
    width: 800,
    height: 600,
  });
  assert.equal(tabs[2].url, "file:///tmp/x");
});

test("debugger attach enforces URL restrictions and ownership; send/detach route CDP", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [
        {
          id: 1,
          windowId: 10,
          url: "https://example.com/a",
          title: "Example",
          active: true,
          groupId: 5,
        },
        { id: 2, windowId: 10, url: "chrome://settings", title: "Settings" },
        { id: 3, windowId: 10, url: "file:///tmp/x", title: "File" },
      ],
      groups: [{ id: 5, windowId: 10, title: "ZCode", color: "blue" }],
      sendCommandResult: { result: { ok: true } },
    },
  });

  await assert.rejects(
    h.worker.dispatch(47821, "tabs.get", { tabId: 999 }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.tabNotFound,
  );
  await assert.rejects(
    h.worker.dispatch(47821, "debugger.attach", { tabId: "1" }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.badRequest,
  );
  await assert.rejects(
    h.worker.dispatch(47821, "unknown.method", {}),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.badRequest,
  );

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  assert.deepEqual(h.calls.attach.at(-1), { target: { tabId: 1 }, version: "1.3" });
  assert.equal(h.worker.debuggees.get(1).port, 47821);

  const attachCount = h.calls.attach.length;
  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  assert.equal(h.calls.attach.length, attachCount, "attach must be idempotent for its owner");

  await assert.rejects(
    h.worker.dispatch(47822, "debugger.attach", { tabId: 1 }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.attachFailed,
  );

  for (const tabId of [2, 3]) {
    const before = h.calls.attach.length;
    await assert.rejects(
      h.worker.dispatch(47821, "debugger.attach", { tabId }),
      (error) => error instanceof BridgeError && error.code === ERROR_CODES.restrictedUrl,
    );
    assert.equal(h.calls.attach.length, before);
  }

  await assert.rejects(
    h.worker.dispatch(47821, "debugger.send", { tabId: 2, method: "Page.navigate" }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.notAttached,
  );
  await assert.rejects(
    h.worker.dispatch(47821, "debugger.send", { tabId: 1 }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.badRequest,
  );

  const result = await h.worker.dispatch(47821, "debugger.send", {
    tabId: 1,
    method: "Page.navigate",
    params: { url: "https://example.com/next" },
    sessionId: "S1",
  });
  assert.deepEqual(result, { result: { ok: true } });
  assert.deepEqual(h.calls.sendCommand.at(-1), {
    target: { tabId: 1, sessionId: "S1" },
    method: "Page.navigate",
    params: { url: "https://example.com/next" },
  });

  await h.worker.dispatch(47821, "debugger.send", { tabId: 1, method: "Page.title" });
  assert.deepEqual(h.calls.sendCommand.at(-1).target, { tabId: 1 });

  await h.worker.dispatch(47821, "debugger.detach", { tabId: 1 });
  const reservation = h.worker.debuggees.get(1);
  assert.equal(reservation.port, 47821);
  assert.equal(reservation.attached, false);
  assert.deepEqual(h.calls.detach.at(-1), { tabId: 1 });

  // A detached (turn-ended) reservation still blocks send until the owner re-attaches.
  await assert.rejects(
    h.worker.dispatch(47821, "debugger.send", { tabId: 1, method: "Page.title" }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.notAttached,
  );
  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  assert.equal(h.worker.debuggees.get(1).attached, true);
  await h.worker.dispatch(47821, "tabs.release", { tabId: 1 });
  assert.equal(h.worker.debuggees.has(1), false);
});

test("debugger.attach stores short owner metadata and reports cross-port conflicts with owner", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [{ id: 1, windowId: 10, url: "https://example.com/", title: "Example" }],
    },
  });
  await bootHarness(h);
  const ws0 = await openAndWelcome(h, 47821);
  const ws1 = await openAndWelcome(h, 47822);

  ws0.receive({
    type: "request",
    id: 21,
    method: "debugger.attach",
    params: {
      tabId: 1,
      owner: {
        browserId: "extension:instance-1234",
        sessionId: "session-a",
        workspace: "C:\\Users\\secret\\project-a",
      },
    },
  });
  await flushAsync();
  const ok = ws0.sent.find((message) => message.type === "response" && message.id === 21);
  assert.deepEqual(ok, { type: "response", id: 21, result: {} });
  assert.deepEqual(h.worker.debuggees.get(1), {
    port: 47821,
    attached: true,
    detaching: false,
    owner: { browserId: "extension:instance-1234", sessionId: "session-a", workspace: "project-a" },
  });

  const listed = await h.worker.dispatch(47821, "tabs.list", {});
  assert.equal(listed[0].controlled, true);
  assert.equal(listed[0].attached, true);
  assert.deepEqual(listed[0].owner, {
    browserId: "extension:instance-1234",
    sessionId: "session-a",
    workspace: "project-a",
  });

  ws1.receive({
    type: "request",
    id: 22,
    method: "debugger.attach",
    params: {
      tabId: 1,
      owner: { browserId: "extension:instance-1234", sessionId: "session-b", workspace: "project-b" },
    },
  });
  await flushAsync();
  const conflict = ws1.sent.find((message) => message.type === "response" && message.id === 22);
  assert.equal(conflict.error.code, ERROR_CODES.attachFailed);
  assert.match(conflict.error.message, /project-a/);
  assert.match(conflict.error.message, /session-a/);
  assert.match(conflict.error.message, /another ZCode window/);
  assert.deepEqual(conflict.error.owner, {
    browserId: "extension:instance-1234",
    sessionId: "session-a",
    workspace: "project-a",
  });
  assert.equal(h.worker.debuggees.get(1).port, 47821, "conflict must not steal ownership");

  // Same owner re-attach refreshes its metadata without re-attaching.
  const attachCount = h.calls.attach.length;
  ws0.receive({
    type: "request",
    id: 23,
    method: "debugger.attach",
    params: { tabId: 1, owner: { sessionId: "session-a", workspace: "project-c" } },
  });
  await flushAsync();
  assert.equal(h.calls.attach.length, attachCount);
  assert.deepEqual(h.worker.debuggees.get(1).owner, { sessionId: "session-a", workspace: "project-c" });

  // turnEnded detach keeps ownership reserved so another port cannot steal the tab.
  await h.worker.dispatch(47821, "debugger.detach", { tabId: 1 });
  assert.equal(h.worker.debuggees.get(1).attached, false);
  // Chrome may echo the programmatic detach through onDetach; reservation survives.
  h.events.debuggerDetach.emit({ tabId: 1 }, "target_closed");
  await flushAsync();
  assert.equal(h.worker.debuggees.get(1)?.port, 47821);
  assert.equal(h.worker.debuggees.get(1)?.attached, false);
  assert.equal(
    ws0.sent.some((message) => message.type === "event" && message.event === "debugger.detached"),
    false,
    "programmatic detach must not look like a user cancellation",
  );
  await assert.rejects(
    h.worker.dispatch(47822, "debugger.attach", {
      tabId: 1,
      owner: { sessionId: "session-b", workspace: "project-b" },
    }),
    (error) =>
      error instanceof BridgeError &&
      error.code === ERROR_CODES.attachFailed &&
      error.owner?.sessionId === "session-a" &&
      error.owner?.workspace === "project-c",
  );
  await assert.rejects(
    h.worker.dispatch(47821, "debugger.send", { tabId: 1, method: "Page.title" }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.notAttached,
  );
  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  assert.equal(h.worker.debuggees.get(1).attached, true);
  await h.worker.dispatch(47821, "debugger.send", { tabId: 1, method: "Page.title" });

  // Release/close deletes the reservation; another port can claim afterwards.
  await h.worker.dispatch(47821, "tabs.release", { tabId: 1 });
  assert.equal(h.worker.debuggees.has(1), false);
  await h.worker.dispatch(47822, "debugger.attach", {
    tabId: 1,
    owner: { sessionId: "session-b", workspace: "project-b" },
  });
  assert.deepEqual(h.worker.debuggees.get(1), {
    port: 47822,
    attached: true,
    detaching: false,
    owner: { sessionId: "session-b", workspace: "project-b" },
  });
});

test("tabs.openExtensions opens the browser extensions page from extension context", async () => {
  const h = createHarness();
  h.addWindow({ id: 20, type: "normal" });
  const chromeResult = await h.worker.dispatch(47821, "tabs.openExtensions", { browser: "chrome" });
  assert.equal(h.calls.tabsCreate.at(-1).url, "chrome://extensions/");
  assert.equal(h.calls.tabsCreate.at(-1).active, true);
  assert.ok(chromeResult.tabId >= 0);
  const edgeResult = await h.worker.dispatch(47821, "tabs.openExtensions", { browser: "edge" });
  assert.equal(h.calls.tabsCreate.at(-1).url, "edge://extensions/");
  assert.ok(edgeResult.tabId >= 0);
});

test("tabs.create uses a dedicated ZCode window and group and tabs.release/close keep semantics", async () => {
  const h = createHarness();
  h.state.storage.session.set("zcodeGroup:47821", 5);
  h.addWindow({ id: 20, type: "normal" });
  h.addGroup({ id: 5, windowId: 20, title: "ZCode", color: "blue" });
  h.addTab({ id: 7, windowId: 20, url: "https://example.com/", title: "Example", groupId: 5 });

  const created = await h.worker.dispatch(47821, "tabs.create", {});
  assert.deepEqual(h.calls.windowsCreate.at(-1), {
    url: "about:blank",
    focused: false,
    type: "normal",
    width: 1280,
    height: 900,
  });
  assert.equal(created.url, "about:blank");
  assert.equal(created.active, true);
  assert.ok(created.groupId >= 0);
  assert.equal(created.groupTitle, "ZCode");
  assert.equal(h.calls.tabGroupsUpdate.at(-1).changes.title, "ZCode");
  assert.equal(h.calls.tabGroupsUpdate.at(-1).changes.color, "blue");

  const created2 = await h.worker.dispatch(47821, "tabs.create", {});
  assert.equal(h.calls.windowsCreate.length, 1, "existing ZCode window must be reused");
  assert.equal(h.calls.tabsCreate.length, 1);
  assert.equal(h.calls.tabsCreate[0].windowId, created.windowId);
  assert.equal(created2.groupId, created.groupId);

  h.state.storage.session.set("zcodeGroup:47821", 5);
  await h.worker.dispatch(47821, "debugger.attach", { tabId: 7 });
  await h.worker.dispatch(47821, "tabs.release", { tabId: 7 });
  assert.equal(h.worker.debuggees.has(7), false);
  assert.ok(h.calls.detach.some((target) => target.tabId === 7));
  assert.deepEqual(h.calls.tabsUngroup.at(-1), [7]);
  assert.ok(h.state.tabs.has(7), "release must keep the user tab open");
  assert.equal(h.state.tabs.get(7).groupId, -1);

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 7 });
  await h.worker.dispatch(47821, "tabs.close", { tabId: 7 });
  assert.equal(h.worker.debuggees.has(7), false);
  assert.ok(h.calls.tabsRemove.includes(7));
  assert.equal(h.state.tabs.has(7), false);

  const activated = await h.worker.dispatch(47821, "tabs.activate", { tabId: created.tabId });
  assert.equal(activated.active, true);
  const revealed = await h.worker.dispatch(47821, "tabs.reveal", { tabId: created.tabId });
  assert.equal(revealed.tabId, created.tabId);
  assert.deepEqual(h.calls.windowsUpdate.at(-1), {
    windowId: created.windowId,
    changes: { focused: true },
  });
});

test("request/response uses numeric ids, reports errors, and ignores malformed messages", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [
        { id: 1, windowId: 10, url: "https://example.com/", title: "Example" },
        { id: 2, windowId: 10, url: "chrome://settings", title: "Settings" },
      ],
    },
  });
  await bootHarness(h);
  const ws = await openAndWelcome(h, 47821);

  ws.receive({ type: "request", id: 11, method: "tabs.list", params: {} });
  await flushAsync();
  const okResponse = ws.sent.find((message) => message.type === "response" && message.id === 11);
  assert.ok(okResponse);
  assert.equal(okResponse.error, undefined);
  assert.ok(Array.isArray(okResponse.result));
  assert.deepEqual(
    okResponse.result.map((tab) => tab.tabId),
    [1, 2],
  );

  ws.receive({ type: "request", id: 12, method: "debugger.attach", params: { tabId: 2 } });
  await flushAsync();
  const restricted = ws.sent.find((message) => message.type === "response" && message.id === 12);
  assert.deepEqual(restricted.error, {
    message: "Chrome does not allow controlling this page",
    code: ERROR_CODES.restrictedUrl,
  });

  ws.receive({ type: "request", id: 13, method: "does.not.exist", params: {} });
  await flushAsync();
  const unknown = ws.sent.find((message) => message.type === "response" && message.id === 13);
  assert.equal(unknown.error.code, ERROR_CODES.badRequest);

  const sentBefore = ws.sent.length;
  ws.receiveRaw("not json");
  ws.receive({ type: "request", id: "not-a-number", method: "tabs.list" });
  ws.receive({ type: "response", id: 14, result: {} });
  await flushAsync();
  assert.equal(ws.sent.length, sentBefore);
});

test("forwards debugger and tab events, reports user cancel, and does not silently reattach", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [
        { id: 1, windowId: 10, url: "https://example.com/", title: "Example" },
        { id: 2, windowId: 10, url: "https://example.com/2", title: "Two" },
      ],
    },
  });
  await bootHarness(h);
  const ws0 = await openAndWelcome(h, 47821);
  const ws1 = await openAndWelcome(h, 47822);

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });

  h.events.debuggerEvent.emit(
    { tabId: 1, sessionId: "S1" },
    "Network.loadingFinished",
    { requestId: "r1" },
  );
  assert.deepEqual(ws0.sent.at(-1), {
    type: "event",
    event: "debugger.event",
    params: {
      tabId: 1,
      sessionId: "S1",
      method: "Network.loadingFinished",
      params: { requestId: "r1" },
    },
  });

  const beforeUnowned = ws0.sent.length;
  h.events.debuggerEvent.emit({ tabId: 2 }, "Page.loadEventFired", {});
  assert.equal(ws0.sent.length, beforeUnowned);

  const attachCountBeforeCancel = h.calls.attach.length;
  h.events.debuggerDetach.emit({ tabId: 1 }, "canceled_by_user");
  await flushAsync();
  const cancelEvent = ws0.sent.find(
    (message) => message.type === "event" && message.event === "debugger.detached",
  );
  assert.deepEqual(cancelEvent.params, { tabId: 1, reason: "canceled_by_user" });
  assert.equal(h.worker.debuggees.has(1), false);
  assert.equal(h.calls.attach.length, attachCountBeforeCancel, "must not auto-reattach");
  assert.equal(ws0.readyState, h.FakeWebSocket.OPEN);

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  const tab = h.state.tabs.get(1);
  Object.assign(tab, {
    url: "https://example.com/next",
    title: "Next",
    status: "loading",
  });
  h.events.tabsUpdated.emit(
    1,
    { url: "https://example.com/next", title: "Next", status: "loading" },
    tab,
  );
  await flushAsync();
  const updated = ws0.sent.filter(
    (message) => message.type === "event" && message.event === "tabs.updated",
  );
  assert.equal(updated.at(-1).params.tabId, 1);
  assert.equal(updated.at(-1).params.url, "https://example.com/next");
  assert.equal(updated.at(-1).params.title, "Next");

  const sentBeforeIgnoredUpdate = ws0.sent.length;
  h.events.tabsUpdated.emit(1, { audible: true }, tab);
  await flushAsync();
  assert.equal(ws0.sent.length, sentBeforeIgnoredUpdate);

  h.events.tabsRemoved.emit(1);
  await flushAsync();
  for (const socket of [ws0, ws1]) {
    const removed = socket.sent
      .filter((message) => message.type === "event" && message.event === "tabs.removed")
      .at(-1);
    assert.deepEqual(removed.params, { tabId: 1 });
  }
  assert.equal(h.worker.debuggees.has(1), false);

  h.addTab({ id: 10, windowId: 10, url: "https://example.com/10", title: "Ten" });
  await h.worker.dispatch(47821, "debugger.attach", { tabId: 10 });
  assert.equal(h.worker.debuggees.get(10).port, 47821);
  ws0.serverClose();
  await flushAsync();
  assert.equal(h.worker.debuggees.has(10), false);
  assert.ok(h.calls.detach.some((target) => target.tabId === 10));
  assert.ok(h.state.tabs.has(10), "disconnect must not close user tabs");
  assert.equal(ws1.readyState, h.FakeWebSocket.OPEN);
});

test("tabs.updateOwner refreshes owner metadata only for the owning port", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [{ id: 1, windowId: 10, url: "https://example.com/", title: "Example" }],
    },
  });
  await bootHarness(h);
  const ws0 = await openAndWelcome(h, 47821);
  await openAndWelcome(h, 47822);

  await h.worker.dispatch(47821, "debugger.attach", {
    tabId: 1,
    owner: { browserId: "extension:i", sessionId: "session-a", workspace: "project-a" },
  });
  const attachCount = h.calls.attach.length;
  await h.worker.dispatch(47821, "tabs.updateOwner", {
    tabId: 1,
    owner: { browserId: "extension:i", sessionId: "session-b", workspace: "C:\\work\\project-b" },
  });
  assert.equal(h.calls.attach.length, attachCount, "updateOwner must not re-attach");
  assert.equal(h.worker.debuggees.get(1).attached, true);
  assert.equal(h.worker.debuggees.get(1).port, 47821);
  assert.deepEqual(h.worker.debuggees.get(1).owner, {
    browserId: "extension:i",
    sessionId: "session-b",
    workspace: "project-b",
  });

  const listed = await h.worker.dispatch(47821, "tabs.list", {});
  assert.deepEqual(listed[0].owner, {
    browserId: "extension:i",
    sessionId: "session-b",
    workspace: "project-b",
  });

  await assert.rejects(
    h.worker.dispatch(47822, "tabs.updateOwner", { tabId: 1, owner: { sessionId: "session-c" } }),
    (error) =>
      error instanceof BridgeError &&
      error.code === ERROR_CODES.badRequest &&
      error.owner?.sessionId === "session-b",
  );
  assert.equal(h.worker.debuggees.get(1).owner.sessionId, "session-b");

  await assert.rejects(
    h.worker.dispatch(47821, "tabs.updateOwner", { tabId: 1 }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.badRequest,
  );
  await assert.rejects(
    h.worker.dispatch(47821, "tabs.updateOwner", { tabId: 99, owner: { sessionId: "x" } }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.tabNotFound,
  );
  assert.equal(h.worker.debuggees.get(1).owner.sessionId, "session-b");
  assert.equal(ws0.readyState, h.FakeWebSocket.OPEN);
});

test("tabs.forceRelease releases across ports, detaches, ungroups and notifies the owner", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [
        {
          id: 1,
          windowId: 10,
          url: "https://example.com/",
          title: "Example",
          groupId: 5,
        },
        {
          id: 2,
          windowId: 10,
          url: "https://example.com/2",
          title: "Two",
          groupId: 5,
        },
      ],
      groups: [{ id: 5, windowId: 10, title: "ZCode", color: "blue" }],
    },
  });
  h.state.storage.session.set("zcodeGroup:47821", 5);
  await bootHarness(h);
  const ws0 = await openAndWelcome(h, 47821);
  const ws1 = await openAndWelcome(h, 47822);
  const owner = { browserId: "extension:i", sessionId: "session-a", workspace: "project-a" };

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1, owner });

  // Mismatched owner fingerprint refuses without releasing or detaching.
  await assert.rejects(
    h.worker.dispatch(47822, "tabs.forceRelease", {
      tabId: 1,
      owner: { browserId: "extension:i", sessionId: "session-b", workspace: "project-b" },
    }),
    (error) =>
      error instanceof BridgeError &&
      error.code === ERROR_CODES.attachFailed &&
      error.owner?.sessionId === "session-a" &&
      error.owner?.workspace === "project-a",
  );
  assert.equal(h.worker.debuggees.get(1).port, 47821);
  assert.equal(h.worker.debuggees.get(1).attached, true);
  assert.equal(h.calls.detach.some((target) => target.tabId === 1), false);
  assert.equal(
    ws0.sent.some((message) => message.type === "event" && message.event === "tabs.released"),
    false,
  );

  // Another port with the matching fingerprint forces release.
  await h.worker.dispatch(47822, "tabs.forceRelease", { tabId: 1, owner });
  assert.equal(h.worker.debuggees.has(1), false);
  assert.ok(h.calls.detach.some((target) => target.tabId === 1));
  assert.deepEqual(h.calls.tabsUngroup.at(-1), [1]);
  assert.equal(h.state.tabs.get(1).groupId, -1);
  assert.ok(h.state.tabs.has(1), "force release must keep the user's tab open");

  const released = ws0.sent.find(
    (message) => message.type === "event" && message.event === "tabs.released",
  );
  assert.deepEqual(released, {
    type: "event",
    event: "tabs.released",
    params: { tabId: 1, reason: "released_by_user" },
  });
  assert.equal(
    ws1.sent.some((message) => message.type === "event" && message.event === "tabs.released"),
    false,
  );

  // A late onDetach echo must not be reported as a user cancellation.
  h.events.debuggerDetach.emit({ tabId: 1 }, "canceled_by_user");
  await flushAsync();
  assert.equal(
    ws0.sent.some((message) => message.type === "event" && message.event === "debugger.detached"),
    false,
  );

  // The old owner can no longer drive the tab; another port can claim it.
  await assert.rejects(
    h.worker.dispatch(47821, "debugger.send", { tabId: 1, method: "Page.title" }),
    (error) => error instanceof BridgeError && error.code === ERROR_CODES.notAttached,
  );
  await h.worker.dispatch(47822, "debugger.attach", {
    tabId: 1,
    owner: { browserId: "extension:i", sessionId: "session-b", workspace: "project-b" },
  });
  assert.equal(h.worker.debuggees.get(1).port, 47822);

  // Detached (turn-ended) reservations are released without a second detach.
  await h.worker.dispatch(47822, "debugger.attach", {
    tabId: 2,
    owner: { browserId: "extension:i", sessionId: "session-b", workspace: "project-b" },
  });
  await h.worker.dispatch(47822, "debugger.detach", { tabId: 2 });
  const detachCount = h.calls.detach.length;
  await h.worker.dispatch(47821, "tabs.forceRelease", { tabId: 2 });
  assert.equal(h.worker.debuggees.has(2), false);
  assert.equal(h.calls.detach.length, detachCount, "detached reservation needs no Chrome detach");
  // Already released tab is idempotent.
  await assert.doesNotReject(h.worker.dispatch(47821, "tabs.forceRelease", { tabId: 2 }));
});

test("popup status and reconnect messages are served from the worker", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [{ id: 1, windowId: 10, url: "https://example.com/", title: "Example" }],
    },
  });
  await bootHarness(h);
  const ws = await openAndWelcome(h, 47821);
  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });

  let status;
  h.events.runtimeMessage.emit({ type: "zcode-bridge-status" }, {}, (response) => {
    status = response;
  });
  assert.equal(status.controlledTabs, 1);
  assert.equal(status.links.length, 4);
  assert.equal(status.links.find((link) => link.port === 47821).state, "open");
  assert.equal(status.links.find((link) => link.port === 47821).appName, "ZCode");

  ws.serverClose();
  await flushAsync();
  const link = h.worker.links.get(47821);
  assert.equal(link.state, "idle");
  assert.notEqual(link.timer, undefined);
  link.attempts = 4;

  let reconnectResponse;
  h.events.runtimeMessage.emit({ type: "zcode-bridge-reconnect" }, {}, (response) => {
    reconnectResponse = response;
  });
  await flushAsync();
  assert.deepEqual(reconnectResponse, { ok: true });
  assert.equal(link.timer, undefined);
  assert.equal(link.attempts, 0);
  assert.equal(link.state, "connecting");
  assert.equal(h.instances.length, 5);
});

test("debugger.send returns early when a JS dialog opens and handleDialog still resolves", async () => {
  const h = createHarness({
    chromeOptions: {
      tabs: [{ id: 1, windowId: 10, url: "https://example.com/", title: "Example" }],
      sendCommandResult: { ok: true },
    },
  });
  await bootHarness(h);
  await openAndWelcome(h, 47821);

  const originalSend = h.chrome.debugger.sendCommand;
  let releaseClick;
  h.chrome.debugger.sendCommand = (target, method, params) => {
    if (method === "Input.dispatchMouseEvent") {
      return new Promise((resolve) => {
        releaseClick = () => resolve({ released: true });
      });
    }
    return originalSend(target, method, params);
  };

  await h.worker.dispatch(47821, "debugger.attach", { tabId: 1 });
  const pending = h.worker.dispatch(47821, "debugger.send", {
    tabId: 1,
    method: "Input.dispatchMouseEvent",
    params: { type: "mouseReleased", x: 5, y: 5 },
  });
  await flushAsync();
  assert.equal(typeof releaseClick, "function", "click command should be pending on Chrome");

  h.events.debuggerEvent.emit(
    { tabId: 1 },
    "Page.javascriptDialogOpening",
    { type: "confirm", message: "sure?" },
  );
  const early = await pending;
  assert.deepEqual(early, { dialogPending: true });

  const handled = await h.worker.dispatch(47821, "debugger.send", {
    tabId: 1,
    method: "Page.handleJavaScriptDialog",
    params: { accept: false },
  });
  assert.deepEqual(handled, { ok: true });

  releaseClick();
  await flushAsync();
});

test("rejects welcome with a forged auth proof", async () => {
  const h = createHarness();
  await bootHarness(h);
  const ws = socketFor(h, 47821);
  ws.open();
  const hello = await waitForHello(ws);
  assert.ok(hello);
  ws.receive({
    type: "welcome",
    app: "zcode",
    protocolVersion: PROTOCOL_VERSION,
    appName: "ZCode",
    auth: "0".repeat(64),
  });
  await flushAsync();
  assert.equal(ws.readyState, h.FakeWebSocket.CLOSED);
  const link = h.worker.links.get(47821);
  assert.equal(link.state, "idle");
  assert.notEqual(link.timer, undefined);
});

test("stays offline when the installation token is unavailable", async () => {
  const h = createHarness({ token: "" });
  await bootHarness(h);
  assert.equal(h.instances.length, 0);
  for (const port of [47821, 47822, 47823, 47824]) {
    const link = h.worker.links.get(port);
    assert.equal(link.state, "idle");
    assert.notEqual(link.timer, undefined);
  }
});
