// Test harness for exercising the MV3 service worker outside Chrome.

export function createEvent() {
  const listeners = [];
  return {
    listeners,
    addListener(listener) {
      listeners.push(listener);
    },
    emit(...args) {
      return listeners.map((listener) => listener(...args));
    },
  };
}

function makeStorageArea(store) {
  return {
    async get(key) {
      if (key === undefined || key === null) return Object.fromEntries(store);
      if (typeof key === "string") return store.has(key) ? { [key]: store.get(key) } : {};
      if (Array.isArray(key)) {
        const result = {};
        for (const item of key) {
          if (store.has(item)) result[item] = store.get(item);
        }
        return result;
      }
      return {};
    },
    async set(values) {
      for (const [key, value] of Object.entries(values)) store.set(key, value);
    },
    async remove(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const key of list) store.delete(key);
    },
  };
}

export function createFakeChrome(options = {}) {
  const state = {
    tabs: new Map(),
    windows: new Map(),
    groups: new Map(),
    storage: { local: new Map(), session: new Map() },
    nextTabId: 500,
    nextWindowId: 600,
    nextGroupId: 700,
  };
  const calls = {
    attach: [],
    detach: [],
    sendCommand: [],
    tabsQuery: [],
    tabsCreate: [],
    tabsUpdate: [],
    tabsRemove: [],
    tabsGroup: [],
    tabsUngroup: [],
    windowsCreate: [],
    windowsGet: [],
    windowsUpdate: [],
    tabGroupsUpdate: [],
    alarmsCreate: [],
    badgeText: [],
    badgeColor: [],
  };
  const events = {
    debuggerEvent: createEvent(),
    debuggerDetach: createEvent(),
    tabsRemoved: createEvent(),
    tabsUpdated: createEvent(),
    runtimeMessage: createEvent(),
    alarm: createEvent(),
    startup: createEvent(),
    installed: createEvent(),
  };

  const addWindow = (win) => {
    const value = { type: "normal", ...win };
    state.windows.set(value.id, value);
    return value;
  };
  const addGroup = (group) => {
    const value = { title: "", color: "grey", ...group };
    state.groups.set(value.id, value);
    return value;
  };
  const addTab = (tab) => {
    const value = {
      active: false,
      title: "",
      status: "complete",
      groupId: -1,
      ...tab,
    };
    state.tabs.set(value.id, value);
    if (!state.windows.has(value.windowId)) addWindow({ id: value.windowId });
    return value;
  };

  for (const win of options.windows ?? []) addWindow(win);
  for (const group of options.groups ?? []) addGroup(group);
  for (const tab of options.tabs ?? []) addTab(tab);

  const sendCommandResult = options.sendCommandResult ?? { ok: true };
  const fetchTargets = options.targets ?? [];

  const chrome = {
    runtime: {
      getManifest: () => ({ version: options.extensionVersion ?? "0.1.3" }),
      onMessage: events.runtimeMessage,
      onStartup: events.startup,
      onInstalled: events.installed,
    },
    storage: {
      local: makeStorageArea(state.storage.local),
      session: makeStorageArea(state.storage.session),
    },
    debugger: {
      async attach(target, version) {
        calls.attach.push({ target: { ...target }, version });
      },
      async detach(target) {
        calls.detach.push({ ...target });
      },
      async sendCommand(target, method, params) {
        calls.sendCommand.push({ target: { ...target }, method, params });
        return sendCommandResult;
      },
      async getTargets() {
        return fetchTargets.map((target) => ({ ...target }));
      },
      onEvent: events.debuggerEvent,
      onDetach: events.debuggerDetach,
    },
    tabs: {
      async get(tabId) {
        const tab = state.tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id ${tabId}`);
        return { ...tab };
      },
      async query(filter = {}) {
        calls.tabsQuery.push({ ...filter });
        return [...state.tabs.values()]
          .filter((tab) => filter.windowId === undefined || tab.windowId === filter.windowId)
          .filter(
            (tab) =>
              filter.windowType === undefined ||
              state.windows.get(tab.windowId)?.type === filter.windowType,
          )
          .map((tab) => ({ ...tab }));
      },
      async create({ windowId, url, active }) {
        calls.tabsCreate.push({ windowId, url, active });
        let targetWindowId = windowId;
        if (typeof targetWindowId !== "number") {
          const existing = [...state.windows.values()].find((win) => win.type === "normal");
          targetWindowId = existing?.id ?? addWindow({ id: state.nextWindowId++ }).id;
        }
        if (!state.windows.has(targetWindowId)) addWindow({ id: targetWindowId });
        const tab = addTab({
          id: state.nextTabId++,
          windowId: targetWindowId,
          url: url ?? "about:blank",
          active: active === true,
        });
        return { ...tab };
      },
      async update(tabId, changes) {
        const tab = state.tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id ${tabId}`);
        Object.assign(tab, changes);
        calls.tabsUpdate.push({ tabId, changes: { ...changes } });
        return { ...tab };
      },
      async remove(tabId) {
        calls.tabsRemove.push(tabId);
        state.tabs.delete(tabId);
      },
      async group({ tabIds, groupId, createProperties } = {}) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        let group = groupId === undefined ? undefined : state.groups.get(groupId);
        if (!group) {
          const firstTab = state.tabs.get(ids[0]);
          group = addGroup({
            id: groupId ?? state.nextGroupId++,
            windowId: createProperties?.windowId ?? firstTab?.windowId,
          });
        }
        for (const id of ids) {
          const tab = state.tabs.get(id);
          if (tab) tab.groupId = group.id;
        }
        calls.tabsGroup.push({
          tabIds: ids,
          groupId: group.id,
          createProperties: createProperties ? { ...createProperties } : undefined,
        });
        return group.id;
      },
      async ungroup(tabIds) {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          const tab = state.tabs.get(id);
          if (tab) tab.groupId = -1;
        }
        calls.tabsUngroup.push(ids);
      },
      onRemoved: events.tabsRemoved,
      onUpdated: events.tabsUpdated,
    },
    tabGroups: {
      async get(groupId) {
        const group = state.groups.get(groupId);
        if (!group) throw new Error(`No group with id ${groupId}`);
        return { ...group };
      },
      async update(groupId, changes) {
        const group = state.groups.get(groupId);
        if (!group) throw new Error(`No group with id ${groupId}`);
        Object.assign(group, changes);
        calls.tabGroupsUpdate.push({ groupId, changes: { ...changes } });
        return { ...group };
      },
    },
    windows: {
      async create(opts = {}) {
        calls.windowsCreate.push({ ...opts });
        const windowId = state.nextWindowId++;
        const win = addWindow({
          id: windowId,
          type: opts.type ?? "normal",
          focused: opts.focused === true,
        });
        const tab = addTab({
          id: state.nextTabId++,
          windowId,
          url: opts.url ?? "about:blank",
          active: true,
        });
        return { ...win, tabs: [{ ...tab }] };
      },
      async get(windowId) {
        calls.windowsGet.push(windowId);
        const win = state.windows.get(windowId);
        if (!win) throw new Error(`No window with id ${windowId}`);
        return { ...win };
      },
      async update(windowId, changes) {
        calls.windowsUpdate.push({ windowId, changes: { ...changes } });
        let win = state.windows.get(windowId);
        if (!win) throw new Error(`No window with id ${windowId}`);
        Object.assign(win, changes);
        return { ...win };
      },
    },
    action: {
      async setBadgeText(value) {
        calls.badgeText.push({ ...value });
      },
      async setBadgeBackgroundColor(value) {
        calls.badgeColor.push({ ...value });
      },
    },
    alarms: {
      async create(name, info) {
        calls.alarmsCreate.push({ name, info: { ...info } });
      },
      onAlarm: events.alarm,
    },
  };

  return { chrome, state, calls, events, addTab, addWindow, addGroup };
}

export function createFakeWebSocketClass() {
  const instances = [];

  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;

    constructor(url) {
      this.url = url;
      this.readyState = FakeWebSocket.CONNECTING;
      this.listeners = new Map();
      this.sent = [];
      instances.push(this);
    }

    addEventListener(type, listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(listener);
      this.listeners.set(type, list);
    }

    emit(type, event = {}) {
      for (const listener of this.listeners.get(type) ?? []) listener(event);
    }

    send(raw) {
      if (this.readyState !== FakeWebSocket.OPEN) throw new Error("WebSocket is not open");
      this.sent.push(JSON.parse(raw));
    }

    close() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      this.emit("close", {});
    }

    open() {
      this.readyState = FakeWebSocket.OPEN;
      this.emit("open", {});
    }

    receive(message) {
      this.emit("message", { data: JSON.stringify(message) });
    }

    receiveRaw(raw) {
      this.emit("message", { data: raw });
    }

    serverClose() {
      this.close();
    }
  }

  return { FakeWebSocket, instances };
}

export function createFakeTimers() {
  let nextId = 1;
  const timeouts = new Map();
  const intervals = new Map();

  return {
    timeouts,
    intervals,
    setTimeout(fn, ms) {
      const id = nextId++;
      timeouts.set(id, { id, fn, ms });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextId++;
      intervals.set(id, { id, fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    async runNextTimeout() {
      const next = timeouts.entries().next();
      if (next.done) return false;
      const [id, timer] = next.value;
      timeouts.delete(id);
      timer.fn();
      await flushAsync();
      return true;
    },
    runIntervals() {
      for (const timer of [...intervals.values()]) timer.fn();
    },
  };
}

export async function flushAsync() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

export function createProbeFetch({ reachable = true, calls = [], body } = {}) {
  return async (url, init) => {
    calls.push({ url, init });
    if (!reachable) throw new Error("connection refused");
    const payload =
      typeof body === "function"
        ? body(Number(new URL(url).port))
        : (body ?? { app: "zcode", protocolVersion: 1 });
    if (!payload) return { ok: false, json: async () => ({}) };
    return { ok: true, json: async () => payload };
  };
}
