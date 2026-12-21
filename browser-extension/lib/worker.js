// Core implementation of the MV3 service worker.
//
// The factory accepts its browser primitives through `env` so the exact same
// code can be exercised from Node tests with fake chrome/WebSocket/timers.
// `service-worker.js` wires the real Chrome globals into this factory.

import {
  BRIDGE_PORTS,
  CDP_PROTOCOL_VERSION,
  ERROR_CODES,
  GROUP_COLOR,
  GROUP_KEY_PREFIX,
  GROUP_TITLE,
  INSTANCE_ID_KEY,
  KEEPALIVE_ALARM,
  KEEPALIVE_PERIOD_MINUTES,
  PING_INTERVAL_MS,
  PROBE_TIMEOUT_MS,
  WINDOW_HEIGHT,
  WINDOW_KEY_PREFIX,
  WINDOW_WIDTH,
  BridgeError,
  bridgePingUrl,
  bridgeWebSocketUrl,
  describeOwnerMetadata,
  isValidPingResponse,
  isValidWelcome,
  makeErrorResponse,
  makeEvent,
  makeHello,
  makePing,
  makePong,
  makeSuccessResponse,
  normalizeOwnerMetadata,
  parseBridgeMessage,
  reconnectDelayMs,
} from "./protocol.js";
import { isAllowedTabUrl } from "./url-policy.js";
import {
  constantTimeEqualHex,
  helloAuthMessage,
  hmacSha256Hex,
  randomNonceHex,
  welcomeAuthMessage,
} from "./auth.js";

export function createBridgeWorker({
  chrome,
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  WebSocket: WebSocketImpl = globalThis.WebSocket,
  navigator: navigatorImpl = globalThis.navigator,
  crypto: cryptoImpl = globalThis.crypto,
  loadToken: loadTokenImpl = async () => "",
  setTimeout: setTimeoutImpl = (...args) => globalThis.setTimeout(...args),
  clearTimeout: clearTimeoutImpl = (...args) => globalThis.clearTimeout(...args),
  setInterval: setIntervalImpl = (...args) => globalThis.setInterval(...args),
  clearInterval: clearIntervalImpl = (...args) => globalThis.clearInterval(...args),
  random = Math.random,
} = {}) {
  if (!chrome) throw new Error("createBridgeWorker requires chrome");
  if (typeof fetchImpl !== "function") throw new Error("createBridgeWorker requires fetch");
  if (typeof WebSocketImpl !== "function") throw new Error("createBridgeWorker requires WebSocket");

  /** @type {Map<number, {port: number, socket?: any, state: "idle"|"probing"|"connecting"|"open", attempts: number, timer?: any, pingTimer?: any, appName?: string}>} */
  const links = new Map();
  /**
   * tabId -> { port, owner, attached }. `port` identifies the ZCode bridge window
   * that owns the tab; `owner` is short metadata (browserId/sessionId/workspace)
   * used to explain cross-window conflicts without leaking paths. `debugger.detach`
   * (turn end) keeps the entry as a reservation with attached=false so another
   * ZCode window cannot steal the tab between turns; release/close/disconnect
   * removes the entry entirely.
   */
  const debuggees = new Map();
  // Pending debugger.send calls by tab: a JS dialog blocks the renderer, so the
  // triggering CDP command (e.g. Input.dispatchMouseEvent) would otherwise hang
  // until the dialog is dismissed. Resolve those commands early when
  // Page.javascriptDialogOpening arrives; the dialog stays pending until handled.
  const dialogWaiters = new Map();
  let workerReady = Promise.resolve();
  let listenersRegistered = false;
  let instanceIdPromise;

  const OPEN_READY_STATE = WebSocketImpl.OPEN ?? 1;

  function linkFor(port) {
    let link = links.get(port);
    if (!link) {
      link = { port, state: "idle", attempts: 0 };
      links.set(port, link);
    }
    return link;
  }

  function instanceId() {
    // Share one promise across concurrent connections so an empty storage.local
    // does not create a different instanceId per socket on first launch.
    if (!instanceIdPromise) {
      instanceIdPromise = (async () => {
        const stored = await chrome.storage.local.get(INSTANCE_ID_KEY);
        const existing = stored?.[INSTANCE_ID_KEY];
        if (typeof existing === "string" && existing.length >= 8) return existing;
        const created = cryptoImpl.randomUUID();
        await chrome.storage.local.set({ [INSTANCE_ID_KEY]: created });
        return created;
      })().catch((error) => {
        instanceIdPromise = undefined;
        throw error;
      });
    }
    return instanceIdPromise;
  }

  function browserIdentity() {
    // Brand order changes between Chromium majors (e.g. Chromium listed first),
    // so prefer the specific browser brand and only fall back to Chromium.
    const brands = (navigatorImpl?.userAgentData?.brands ?? []).filter(
      (item) => item && typeof item.brand === "string" && !/Not/u.test(item.brand),
    );
    const brand =
      brands.find((item) => item.brand !== "Chromium") ??
      brands.find((item) => item.brand === "Chromium");
    return {
      browserName: brand?.brand ?? "Chromium",
      browserVersion: brand?.version ?? "",
      platform: navigatorImpl?.userAgentData?.platform ?? "",
    };
  }

  function send(link, message) {
    if (link.state !== "open" || !link.socket || link.socket.readyState !== OPEN_READY_STATE) {
      return;
    }
    link.socket.send(JSON.stringify(message));
  }

  function scheduleReconnect(link) {
    if (link.timer) return;
    const delay = reconnectDelayMs(link.attempts, random);
    link.attempts += 1;
    link.timer = setTimeoutImpl(() => {
      link.timer = undefined;
      void connect(link.port);
    }, delay);
  }

  /**
   * Probe with fetch before opening the WebSocket: an unreachable port yields an
   * uncatchable connection error for WebSocket, while a failed fetch is quiet.
   */
  async function probe(port) {
    const controller = new AbortController();
    const timer = setTimeoutImpl(() => controller.abort(), PROBE_TIMEOUT_MS);
    try {
      const response = await fetchImpl(bridgePingUrl(port), {
        cache: "no-store",
        credentials: "omit",
        signal: controller.signal,
      });
      if (!response?.ok) return undefined;
      const body = await response.json();
      return isValidPingResponse(body) ? body : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeoutImpl(timer);
    }
  }

  async function connect(port) {
    const link = linkFor(port);
    if (link.state !== "idle") return;
    link.state = "probing";
    const server = await probe(port);
    if (!server) {
      link.state = "idle";
      scheduleReconnect(link);
      return;
    }
    let token = "";
    try {
      const raw = await loadTokenImpl();
      token = typeof raw === "string" ? raw.trim() : "";
    } catch {
      token = "";
    }
    if (link.state !== "probing") return;
    if (!token) {
      // Not provisioned (or missing bridge-token.json): stay offline rather than
      // sending an unauthenticated hello.
      link.state = "idle";
      scheduleReconnect(link);
      return;
    }
    link.state = "connecting";
    let socket;
    try {
      socket = new WebSocketImpl(bridgeWebSocketUrl(port));
    } catch {
      link.state = "idle";
      scheduleReconnect(link);
      return;
    }
    link.socket = socket;
    socket.addEventListener("open", () => {
      void sendHello(link, socket, token);
    });
    socket.addEventListener("message", (event) => {
      void handleMessage(link, socket, event.data);
    });
    socket.addEventListener("close", () => {
      if (link.socket !== socket) return;
      void onLinkClosed(link);
    });
  }

  async function sendHello(link, socket, token) {
    if (link.socket !== socket || socket.readyState !== OPEN_READY_STATE) return;
    const id = await instanceId();
    if (link.socket !== socket || socket.readyState !== OPEN_READY_STATE) return;
    const clientNonce = randomNonceHex(cryptoImpl, 16);
    let auth;
    try {
      auth = await hmacSha256Hex(cryptoImpl, token, helloAuthMessage(clientNonce, id));
    } catch {
      socket.close();
      return;
    }
    if (link.socket !== socket || socket.readyState !== OPEN_READY_STATE) return;
    link.clientNonce = clientNonce;
    socket.send(
      JSON.stringify(
        makeHello({
          extensionVersion: chrome.runtime.getManifest().version,
          instanceId: id,
          ...browserIdentity(),
          clientNonce,
          auth,
        }),
      ),
    );
  }

  async function onLinkClosed(link) {
    link.socket = undefined;
    link.state = "idle";
    link.appName = undefined;
    link.clientNonce = undefined;
    if (link.pingTimer) clearIntervalImpl(link.pingTimer);
    link.pingTimer = undefined;

    // After ZCode disconnects, its tabs must not keep the debugging bar; the
    // tabs themselves stay with the user.
    const owned = [...debuggees.entries()].filter(([, entry]) => entry.port === link.port);
    for (const [tabId] of owned) {
      debuggees.delete(tabId);
      await chrome.debugger.detach({ tabId }).catch(() => undefined);
    }
    void refreshBadge();
    scheduleReconnect(link);
  }

  async function handleMessage(link, socket, raw) {
    const message = parseBridgeMessage(raw);
    if (link.socket !== socket || !message) return;

    if (message.type === "welcome") {
      await handleWelcome(link, socket, message);
      return;
    }

    if (message.type === "ping") {
      send(link, makePong());
      return;
    }

    if (message.type !== "request" || typeof message.id !== "number") return;

    try {
      const result = await dispatch(link.port, message.method, message.params ?? {});
      send(link, makeSuccessResponse(message.id, result));
    } catch (error) {
      send(link, makeErrorResponse(message.id, error));
    }
  }

  async function handleWelcome(link, socket, message) {
    if (link.socket !== socket || socket.readyState !== OPEN_READY_STATE) return;
    const reject = () => {
      link.clientNonce = undefined;
      try {
        socket.close();
      } catch {
        // socket already closed
      }
    };
    if (!isValidWelcome(message) || typeof message.auth !== "string") {
      reject();
      return;
    }
    const nonce = link.clientNonce;
    if (!nonce) {
      reject();
      return;
    }
    let token = "";
    try {
      const raw = await loadTokenImpl();
      token = typeof raw === "string" ? raw.trim() : "";
    } catch {
      token = "";
    }
    if (!token) {
      reject();
      return;
    }
    let expected;
    try {
      expected = await hmacSha256Hex(cryptoImpl, token, welcomeAuthMessage(nonce));
    } catch {
      reject();
      return;
    }
    if (link.socket !== socket) return;
    if (!constantTimeEqualHex(expected, message.auth)) {
      reject();
      return;
    }
    link.clientNonce = undefined;
    link.state = "open";
    link.attempts = 0;
    link.appName = typeof message.appName === "string" ? message.appName : "ZCode";
    if (link.pingTimer) clearIntervalImpl(link.pingTimer);
    link.pingTimer = setIntervalImpl(() => send(link, makePing()), PING_INTERVAL_MS);
    void refreshBadge();
  }

  function requireTabId(params) {
    const tabId = params?.tabId;
    if (!Number.isInteger(tabId) || tabId < 0) {
      throw new BridgeError(ERROR_CODES.badRequest, "tabId must be a non-negative integer");
    }
    return tabId;
  }

  async function getTab(tabId) {
    try {
      return await chrome.tabs.get(tabId);
    } catch {
      throw new BridgeError(ERROR_CODES.tabNotFound, `Chrome tab ${tabId} no longer exists`);
    }
  }

  async function groupTitleFor(groupId) {
    if (typeof groupId !== "number" || groupId < 0) return undefined;
    try {
      return (await chrome.tabGroups.get(groupId)).title;
    } catch {
      return undefined;
    }
  }

  async function tabInfo(tab) {
    const groupTitle = await groupTitleFor(tab.groupId);
    const info = {
      tabId: tab.id,
      windowId: tab.windowId,
      url: tab.url ?? tab.pendingUrl ?? "",
      title: tab.title ?? "",
      active: tab.active === true,
    };
    if (typeof tab.groupId === "number" && tab.groupId >= 0) info.groupId = tab.groupId;
    if (groupTitle) info.groupTitle = groupTitle;
    if (tab.status) info.status = tab.status;
    if (typeof tab.lastAccessed === "number") info.lastAccessed = tab.lastAccessed;
    if (typeof tab.width === "number") info.width = tab.width;
    if (typeof tab.height === "number") info.height = tab.height;
    const debuggee = typeof tab.id === "number" ? debuggees.get(tab.id) : undefined;
    if (debuggee) {
      info.controlled = true;
      info.attached = debuggee.attached === true;
      if (debuggee.owner) info.owner = { ...debuggee.owner };
    }
    return info;
  }

  async function storedNumber(key) {
    const stored = await chrome.storage.session.get(key);
    return typeof stored?.[key] === "number" ? stored[key] : undefined;
  }

  async function existingZCodeWindow(port) {
    const windowId = await storedNumber(`${WINDOW_KEY_PREFIX}${port}`);
    if (windowId === undefined) return undefined;
    try {
      const win = await chrome.windows.get(windowId);
      return win.type === "normal" ? win.id : undefined;
    } catch {
      return undefined;
    }
  }

  async function addToZCodeGroup(port, tab) {
    const groupKey = `${GROUP_KEY_PREFIX}${port}`;
    const storedGroupId = await storedNumber(groupKey);
    if (storedGroupId !== undefined) {
      try {
        const group = await chrome.tabGroups.get(storedGroupId);
        if (group.windowId === tab.windowId) {
          await chrome.tabs.group({ tabIds: [tab.id], groupId: storedGroupId });
          return;
        }
      } catch {
        // The user removed the group; create it again below.
      }
    }
    const groupId = await chrome.tabs.group({
      tabIds: [tab.id],
      createProperties: { windowId: tab.windowId },
    });
    // Store groupId before setting the title so a restarted worker can still
    // find the group if it stops before the title update finishes.
    await chrome.storage.session.set({ [groupKey]: groupId });
    await chrome.tabGroups.update(groupId, { title: GROUP_TITLE, color: GROUP_COLOR });
  }

  async function createTab(port) {
    const windowId = await existingZCodeWindow(port);
    let tab;
    if (windowId === undefined) {
      // focused:false: do not steal focus from the user's current window;
      // ZCode calls tabs.reveal when the user needs to see it.
      const win = await chrome.windows.create({
        url: "about:blank",
        focused: false,
        type: "normal",
        width: WINDOW_WIDTH,
        height: WINDOW_HEIGHT,
      });
      if (typeof win?.id !== "number") {
        throw new BridgeError(ERROR_CODES.tabNotFound, "Chrome did not create a ZCode window");
      }
      await chrome.storage.session.set({ [`${WINDOW_KEY_PREFIX}${port}`]: win.id });
      tab = win.tabs?.[0] ?? (await chrome.tabs.query({ windowId: win.id }))[0];
    } else {
      tab = await chrome.tabs.create({ windowId, url: "about:blank", active: true });
    }
    if (!tab || typeof tab.id !== "number") {
      throw new BridgeError(ERROR_CODES.tabNotFound, "Chrome did not create a tab");
    }
    await addToZCodeGroup(port, tab);
    return await tabInfo(await getTab(tab.id));
  }

  async function attach(port, tabId, owner) {
    const existing = debuggees.get(tabId);
    if (existing?.port === port) {
      if (owner) existing.owner = owner;
      if (existing.attached) {
        existing.detaching = false;
        return;
      }
    } else if (existing) {
      const ownerLabel = describeOwnerMetadata(existing.owner);
      const suffix = ownerLabel ? ` (${ownerLabel})` : "";
      throw new BridgeError(
        ERROR_CODES.attachFailed,
        `Chrome tab ${tabId} is already controlled by another ZCode window${suffix}`,
        existing.owner,
      );
    }
    let tab;
    try {
      tab = await getTab(tabId);
    } catch (error) {
      if (existing) {
        debuggees.delete(tabId);
        void refreshBadge();
      }
      throw error;
    }
    const url = tab.url ?? tab.pendingUrl ?? "";
    if (!isAllowedTabUrl(url)) {
      throw new BridgeError(ERROR_CODES.restrictedUrl, "Chrome does not allow controlling this page");
    }
    try {
      await chrome.debugger.attach({ tabId }, CDP_PROTOCOL_VERSION);
    } catch (error) {
      throw new BridgeError(
        ERROR_CODES.attachFailed,
        error instanceof Error ? error.message : "Chrome refused to attach the debugger",
      );
    }
    if (existing) {
      existing.attached = true;
      existing.detaching = false;
      if (owner) existing.owner = owner;
    } else {
      debuggees.set(tabId, { port, owner, attached: true, detaching: false });
    }
    void refreshBadge();
  }

  async function detach(port, tabId, { release = false } = {}) {
    const existing = debuggees.get(tabId);
    if (!existing || existing.port !== port) return;
    const wasAttached = existing.attached === true;
    if (release) {
      debuggees.delete(tabId);
    } else {
      existing.attached = false;
      // Chrome may report our own programmatic detach through onDetach; keep the
      // reservation in that case, but still clear it if Chrome detached externally.
      existing.detaching = wasAttached;
    }
    if (!wasAttached && !release) return;
    await chrome.debugger.detach({ tabId }).catch(() => undefined);
    void refreshBadge();
  }

  function ownerMatchesFingerprint(fingerprint, existing) {
    if (!fingerprint) return true;
    if (!existing) return false;
    return Object.keys(fingerprint).every((key) => existing[key] === fingerprint[key]);
  }

  async function dispatch(port, method, params) {
    switch (method) {
      case "tabs.create":
        return await createTab(port);
      case "tabs.get":
        return await tabInfo(await getTab(requireTabId(params)));
      case "tabs.list": {
        const tabs = await chrome.tabs.query({ windowType: "normal" });
        return await Promise.all(
          tabs.filter((tab) => typeof tab.id === "number").map((tab) => tabInfo(tab)),
        );
      }
      case "tabs.activate": {
        const tabId = requireTabId(params);
        await getTab(tabId);
        return await tabInfo(await chrome.tabs.update(tabId, { active: true }));
      }
      case "tabs.reveal": {
        const tabId = requireTabId(params);
        const current = await getTab(tabId);
        await chrome.tabs.update(tabId, { active: true });
        await chrome.windows.update(current.windowId, { focused: true });
        return await tabInfo(await getTab(tabId));
      }
      case "tabs.openExtensions": {
        // Chromium drops internal chrome://edge:// URLs supplied on the command line;
        // only an extension context may open the browser's extensions manager page.
        const edge = params?.browser === "edge";
        const candidates = edge
          ? ["edge://extensions/", "chrome://extensions/"]
          : ["chrome://extensions/"];
        let tab;
        let lastError;
        for (const url of candidates) {
          try {
            tab = await chrome.tabs.create({ url, active: true });
            break;
          } catch (error) {
            lastError = error;
          }
        }
        if (!tab) {
          throw new BridgeError(
            ERROR_CODES.badRequest,
            lastError instanceof Error ? lastError.message : "Unable to open extensions page",
          );
        }
        if (typeof tab.windowId === "number") {
          await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
        }
        return { tabId: tab.id };
      }
      case "tabs.close": {
        const tabId = requireTabId(params);
        await detach(port, tabId, { release: true });
        await chrome.tabs.remove(tabId).catch(() => undefined);
        return {};
      }
      case "tabs.release": {
        const tabId = requireTabId(params);
        await detach(port, tabId, { release: true });
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        const groupId = await storedNumber(`${GROUP_KEY_PREFIX}${port}`);
        if (tab && groupId !== undefined && tab.groupId === groupId) {
          await chrome.tabs.ungroup(tabId).catch(() => undefined);
        }
        return {};
      }
      case "tabs.updateOwner": {
        const tabId = requireTabId(params);
        const entry = debuggees.get(tabId);
        if (!entry) {
          throw new BridgeError(ERROR_CODES.tabNotFound, `Chrome tab ${tabId} is not reserved by ZCode`);
        }
        if (entry.port !== port) {
          throw new BridgeError(
            ERROR_CODES.badRequest,
            `Chrome tab ${tabId} is controlled by another ZCode window`,
            entry.owner,
          );
        }
        const owner = normalizeOwnerMetadata(params?.owner);
        if (!owner) {
          throw new BridgeError(ERROR_CODES.badRequest, "owner metadata is required");
        }
        entry.owner = owner;
        return {};
      }
      case "tabs.forceRelease": {
        const tabId = requireTabId(params);
        let fingerprint;
        if (params?.owner !== undefined && params?.owner !== null) {
          fingerprint = normalizeOwnerMetadata(params.owner);
          if (!fingerprint) {
            throw new BridgeError(ERROR_CODES.badRequest, "owner fingerprint is invalid");
          }
        }
        const entry = debuggees.get(tabId);
        if (!entry) return {};
        if (!ownerMatchesFingerprint(fingerprint, entry.owner)) {
          const ownerLabel = describeOwnerMetadata(entry.owner);
          const suffix = ownerLabel ? ` (${ownerLabel})` : "";
          throw new BridgeError(
            ERROR_CODES.attachFailed,
            `Chrome tab ${tabId} is controlled by another ZCode task${suffix}`,
            entry.owner,
          );
        }
        const ownerPort = entry.port;
        if (entry.attached === true) {
          // Programmatic detach must not surface as a user cancellation via onDetach.
          entry.detaching = true;
          await chrome.debugger.detach({ tabId }).catch(() => undefined);
        }
        debuggees.delete(tabId);
        const tab = await chrome.tabs.get(tabId).catch(() => undefined);
        const groupId = await storedNumber(`${GROUP_KEY_PREFIX}${ownerPort}`);
        if (tab && groupId !== undefined && tab.groupId === groupId) {
          await chrome.tabs.ungroup(tabId).catch(() => undefined);
        }
        const ownerLink = links.get(ownerPort);
        if (ownerLink) {
          send(ownerLink, makeEvent("tabs.released", { tabId, reason: "released_by_user" }));
        }
        void refreshBadge();
        return {};
      }
      case "debugger.attach":
        await attach(port, requireTabId(params), normalizeOwnerMetadata(params?.owner));
        return {};
      case "debugger.detach":
        await detach(port, requireTabId(params));
        return {};
      case "debugger.send": {
        const tabId = requireTabId(params);
        const entry = debuggees.get(tabId);
        if (entry?.port !== port || !entry.attached) {
          throw new BridgeError(ERROR_CODES.notAttached, `ZCode is not controlling tab ${tabId}`);
        }
        if (typeof params.method !== "string" || params.method.length === 0) {
          throw new BridgeError(ERROR_CODES.badRequest, "CDP method is required");
        }
        const target =
          typeof params.sessionId === "string" ? { tabId, sessionId: params.sessionId } : { tabId };
        return await sendDebuggerCommand(tabId, target, params.method, params.params ?? {});
      }
      default:
        throw new BridgeError(ERROR_CODES.badRequest, `Unknown bridge method: ${String(method)}`);
    }
  }

  function linkForTab(tabId) {
    const debuggee = debuggees.get(tabId);
    return debuggee === undefined ? undefined : links.get(debuggee.port);
  }

  function sendDebuggerCommand(tabId, target, method, params) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let waiter;
      const waiters = dialogWaiters.get(tabId) ?? new Set();
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        if (waiter) waiters.delete(waiter);
        if (waiters.size === 0) dialogWaiters.delete(tabId);
        fn(value);
      };
      waiter = { resolve: () => finish(resolve, { dialogPending: true }) };
      waiters.add(waiter);
      dialogWaiters.set(tabId, waiters);
      let pending;
      try {
        pending = chrome.debugger.sendCommand(target, method, params);
      } catch (error) {
        finish(reject, error);
        return;
      }
      Promise.resolve(pending).then(
        (value) => finish(resolve, value),
        (error) => finish(reject, error),
      );
    });
  }

  async function refreshBadge() {
    const connected = [...links.values()].some((link) => link.state === "open");
    try {
      await chrome.action.setBadgeText({ text: debuggees.size > 0 ? String(debuggees.size) : "" });
      await chrome.action.setBadgeBackgroundColor({ color: connected ? "#2563eb" : "#6b7280" });
    } catch {
      // Badge updates are best-effort.
    }
  }

  function connectAll({ resetBackoff = false } = {}) {
    for (const port of BRIDGE_PORTS) {
      const link = linkFor(port);
      if (resetBackoff && link.state === "idle") {
        if (link.timer) clearTimeoutImpl(link.timer);
        link.timer = undefined;
        link.attempts = 0;
      }
      if (!link.timer) void connect(port);
    }
  }

  /**
   * A fresh service worker instance owns no debugging sessions. Attaches left by
   * the previous instance keep the debugging bar visible, so clear them; detach
   * only affects tabs this extension attached.
   */
  async function releaseStaleDebuggers() {
    const targets = await chrome.debugger.getTargets().catch(() => []);
    await Promise.all(
      (targets ?? [])
        .filter((target) => target.attached && typeof target.tabId === "number")
        .map((target) =>
          chrome.debugger.detach({ tabId: target.tabId }).catch(() => undefined),
        ),
    );
  }

  function getStatus() {
    return {
      links: [...links.values()].map((link) => ({
        port: link.port,
        state: link.state,
        appName: link.appName,
      })),
      controlledTabs: debuggees.size,
    };
  }

  function registerListeners() {
    if (listenersRegistered) return;
    listenersRegistered = true;

    chrome.debugger.onEvent.addListener((source, method, params) => {
      if (typeof source.tabId !== "number") return;
      const link = linkForTab(source.tabId);
      if (!link) return;
      send(
        link,
        makeEvent("debugger.event", {
          tabId: source.tabId,
          ...(source.sessionId ? { sessionId: source.sessionId } : {}),
          method,
          params,
        }),
      );
      if (method === "Page.javascriptDialogOpening") {
        const waiters = dialogWaiters.get(source.tabId);
        if (waiters) {
          for (const waiter of [...waiters]) waiter.resolve();
        }
      }
    });

    chrome.debugger.onDetach.addListener((source, reason) => {
      if (typeof source.tabId !== "number") return;
      const entry = debuggees.get(source.tabId);
      if (entry?.detaching) {
        entry.detaching = false;
        return;
      }
      const link = linkForTab(source.tabId);
      debuggees.delete(source.tabId);
      void refreshBadge();
      // reason === "canceled_by_user" means the user clicked Cancel on Chrome's
      // debugging bar. Report it unchanged; ZCode must ask before retrying.
      if (link) {
        send(link, makeEvent("debugger.detached", { tabId: source.tabId, reason }));
      }
    });

    chrome.tabs.onRemoved.addListener((tabId) => {
      const link = linkForTab(tabId);
      debuggees.delete(tabId);
      for (const candidate of links.values()) {
        send(candidate, makeEvent("tabs.removed", { tabId }));
      }
      if (link) void refreshBadge();
    });

    chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
      if (!linkForTab(tabId)) return;
      if (!("url" in changeInfo) && !("title" in changeInfo) && !("status" in changeInfo)) return;
      void tabInfo(tab).then((info) => {
        const link = linkForTab(tabId);
        if (link) send(link, makeEvent("tabs.updated", info));
      });
    });

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      if (message?.type === "zcode-bridge-status") {
        sendResponse(getStatus());
        return false;
      }
      if (message?.type === "zcode-bridge-reconnect") {
        void workerReady.then(() => connectAll({ resetBackoff: true }));
        sendResponse({ ok: true });
        return false;
      }
      return false;
    });

    chrome.alarms.onAlarm.addListener((alarm) => {
      if (alarm?.name === KEEPALIVE_ALARM) void workerReady.then(() => connectAll());
    });
    chrome.runtime.onStartup.addListener(() => void workerReady.then(() => connectAll()));
    chrome.runtime.onInstalled.addListener(() => void workerReady.then(() => connectAll()));
  }

  async function start() {
    await chrome.alarms.create(KEEPALIVE_ALARM, {
      periodInMinutes: KEEPALIVE_PERIOD_MINUTES,
    });
    await releaseStaleDebuggers();
    await refreshBadge();
  }

  function boot() {
    // Startup gate: clearing stale attaches must finish before new connections,
    // or a new connection could detach a tab it has just attached.
    workerReady = start().catch(() => undefined);
    void workerReady.then(() => connectAll());
    return workerReady;
  }

  return {
    links,
    debuggees,
    registerListeners,
    boot,
    connectAll,
    connect,
    handleMessage,
    dispatch,
    getStatus,
    browserIdentity,
    instanceId,
    releaseStaleDebuggers,
    refreshBadge,
    start,
  };
}
