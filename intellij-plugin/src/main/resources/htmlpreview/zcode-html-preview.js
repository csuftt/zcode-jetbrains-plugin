/*
 * ZC GUI 本地 HTML 预览页内脚本（由 HtmlPreviewFileEditor 在 onLoadEnd 注入）。
 *
 * 职责：
 *  - DOM 搜索：文本（可见页面内容，优先最具体节点）只给命中关键词加黄色背景，不框选元素块；
 *    CSS / XPath 用独立覆盖层高亮匹配元素；
 *  - 划选引用：左键原生选择多行文字，右键弹出与 Markdown 预览一致的菜单
 *    （发送选中内容到 ZC GUI / 调整字体大小 / 查找），发送时回传选区及少量前后上下文，
 *    由宿主映射回 HTML 源码行号；无选区时保留页面原生右键；
 *  - 快捷键：Ctrl+F（mac Cmd+F）通知宿主打开查找栏，不触发浏览器默认查找；
 *    Esc 依次关闭右键菜单 / 清除搜索高亮；
 *  - 字体缩放：菜单「调整字体大小...」回传宿主弹输入框，按 CEF zoom level 应用。
 *
 * 约束：
 *  - 只用本页注入的 window.__ZCP_SEND__（JBCefJSQuery）回传，不打开端口、不跨页面；
 *  - 对话投递只由用户右键菜单点击触发；
 *  - 高亮/菜单使用独立的 fixed 覆盖层，不改页面元素样式与布局，仅覆盖层自身更新样式；
 *  - 只处理主文档（不递归 iframe）。
 */
(function () {
  'use strict';

  if (window.__ZCODE_HTML_PREVIEW__ && window.__ZCODE_HTML_PREVIEW__.__installed) {
    return;
  }

  var MAX_MATCHES = 1000;
  var MAX_TEXT_SCAN = 20000;
  var MAX_HIGHLIGHT_RANGES = 4000;
  var MAX_SELECTION_TEXT = 12000;
  var MAX_SELECTION_EDGE = 4000;
  var MAX_CONTEXT = 240;

  var overlayRoot = null;
  var matchLayer = null;
  var currentBox = null;
  var matchBoxes = [];
  var contextMenu = null;
  var contextMenuSendItem = null;
  var contextMenuFontItem = null;
  var contextMenuFindItem = null;
  var contextMenuSelection = null;

  var search = {
    mode: 'text', query: '', matches: [], index: -1, error: '', errorDetail: '', truncated: false,
    rangeGroups: []
  };
  var searchBarOpen = false;

  var overlayRaf = 0;
  var mutationTimer = null;

  // ───────────────────────── 基础工具 ─────────────────────────

  function normalize(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  function clip(value, max) {
    var s = String(value == null ? '' : value);
    if (s.length <= max) return s;
    return s.slice(0, Math.max(0, max - 1)) + '\u2026';
  }

  function isOverlayNode(node) {
    if (!node) return false;
    var n = node.nodeType === 1 ? node : (node.parentElement || null);
    while (n && n !== document) {
      if (n === overlayRoot || (n.getAttribute && n.getAttribute('data-zcp-overlay') === '1')) return true;
      n = n.parentNode;
    }
    return false;
  }

  function sendToHost(obj) {
    if (typeof window.__ZCP_SEND__ !== 'function') return;
    try {
      obj.pageId = Number(window.__ZCP_PAGE_ID__ || 0);
      window.__ZCP_SEND__(JSON.stringify(obj));
    } catch (e) {
      // 页面 JS 环境异常时静默，不影响页面本身
    }
  }

  function currentMatchElement() {
    if (!search.matches || search.matches.length === 0) return null;
    if (search.index < 0 || search.index >= search.matches.length) return null;
    return search.matches[search.index] || null;
  }

  function sendState() {
    try {
      sendToHost({
        type: 'state',
        matches: search.matches ? search.matches.length : 0,
        index: search.index,
        error: search.error || '',
        errorDetail: clip(search.errorDetail || '', 200),
        truncated: !!search.truncated
      });
    } catch (e) {}
  }

  function stopEvent(e, preventDefault) {
    try {
      if (preventDefault && e.cancelable) e.preventDefault();
    } catch (e1) {}
    try { e.stopPropagation(); } catch (e2) {}
    try { if (e.stopImmediatePropagation) e.stopImmediatePropagation(); } catch (e3) {}
  }

  // ───────────────────────── 独立覆盖层 ─────────────────────────

  function ensureOverlayAttached() {
    if (!overlayRoot) return;
    if (!overlayRoot.parentNode) {
      var parent = document.documentElement || document.body;
      if (parent) parent.appendChild(overlayRoot);
    }
    if (document.documentElement && document.documentElement.contains &&
        overlayRoot.parentNode !== document.documentElement && overlayRoot.parentNode !== document.body) {
      try { (document.documentElement || document.body).appendChild(overlayRoot); } catch (e) {}
    }
  }

  function initOverlay() {
    overlayRoot = document.createElement('div');
    overlayRoot.setAttribute('data-zcp-overlay', '1');
    overlayRoot.setAttribute('aria-hidden', 'true');
    // fixed + pointer-events:none：脱离文档流，不改变页面布局，也不挡页面交互
    overlayRoot.style.cssText = 'position:fixed;left:0;top:0;width:100vw;height:100vh;overflow:hidden;pointer-events:none;z-index:2147483647;';
    matchLayer = document.createElement('div');
    matchLayer.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;';
    overlayRoot.appendChild(matchLayer);

    currentBox = createOverlayBox('2px solid #1e88e5', 'rgba(30,136,229,0.28)');
    overlayRoot.appendChild(currentBox);
    ensureOverlayAttached();
  }

  function createOverlayBox(borderCss, background) {
    var box = document.createElement('div');
    box.setAttribute('data-zcp-overlay-box', '1');
    box.style.cssText = 'position:absolute;box-sizing:border-box;pointer-events:none;display:none;border-radius:2px;border:' + borderCss + ';background:' + background + ';';
    return box;
  }

  function setBoxRect(box, el) {
    if (!box) return;
    if (!el || !el.isConnected || isOverlayNode(el)) {
      box.style.display = 'none';
      return;
    }
    var r;
    try {
      r = el.getBoundingClientRect();
    } catch (e) {
      box.style.display = 'none';
      return;
    }
    if (!r || (r.width <= 0 && r.height <= 0)) {
      box.style.display = 'none';
      return;
    }
    box.style.display = 'block';
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = Math.max(0, r.width) + 'px';
    box.style.height = Math.max(0, r.height) + 'px';
  }

  /** 元素块框只用于 CSS / XPath 定位；文本搜索仅保留关键词黄色高亮，不再框选元素块。 */
  function usesElementBoxes() {
    return search.mode === 'css' || search.mode === 'xpath';
  }

  function rebuildMatchBoxes() {
    if (!matchLayer) return;
    matchLayer.textContent = '';
    matchBoxes = [];
    if (!usesElementBoxes()) return;
    var matches = search.matches || [];
    for (var i = 0; i < matches.length; i++) {
      var box = document.createElement('div');
      box.setAttribute('data-zcp-overlay-box', '1');
      // 所有匹配：黄色描边/淡填充；当前匹配另用蓝框覆盖（互不修改页面元素样式）
      box.style.cssText = 'position:absolute;box-sizing:border-box;pointer-events:none;display:none;border-radius:2px;border:2px solid rgba(255,193,7,0.95);background:rgba(255,193,7,0.18);';
      matchLayer.appendChild(box);
      matchBoxes.push({ el: matches[i], box: box });
    }
  }

  function updateOverlay() {
    ensureOverlayAttached();
    for (var i = 0; i < matchBoxes.length; i++) {
      setBoxRect(matchBoxes[i].box, matchBoxes[i].el);
    }
    setBoxRect(currentBox, usesElementBoxes() ? currentMatchElement() : null);
  }

  function scheduleOverlayUpdate() {
    if (overlayRaf) return;
    overlayRaf = window.requestAnimationFrame(function () {
      overlayRaf = 0;
      updateOverlay();
    });
  }

  // ───────────────────────── 划选文字右键菜单（与 Markdown 预览一致）─────────────────────────

  function isContextMenuNode(node) {
    var n = node && node.nodeType === 1 ? node : (node ? node.parentElement : null);
    while (n) {
      if (n === contextMenu) return true;
      n = n.parentElement;
    }
    return false;
  }

  function contextMenuVisible() {
    return !!(contextMenu && contextMenu.style.display !== 'none');
  }

  function setMenuActive(activeItem) {
    var items = [contextMenuSendItem, contextMenuFontItem, contextMenuFindItem];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item) continue;
      item.style.background = (item === activeItem) ? '#2a4371' : '';
    }
  }

  function hideContextMenu() {
    if (!contextMenu) return;
    contextMenu.style.display = 'none';
    contextMenuSelection = null;
    setMenuActive(contextMenuSendItem);
  }

  function createMenuItem(action, labelText, shortcutText) {
    var item = document.createElement('div');
    item.setAttribute('data-zcp-menu-item', action);
    item.setAttribute('role', 'menuitem');
    item.style.cssText =
      'display:flex;align-items:center;gap:8px;padding:5px 12px 5px 32px;cursor:pointer;outline:none;' +
      'border-radius:4px;margin:1px 4px;white-space:nowrap;';
    if (action === 'send') {
      item.style.padding = '5px 12px 5px 8px';
      var iconUri = (typeof window.__ZCP_MENU_ICON__ === 'string') ? window.__ZCP_MENU_ICON__ : '';
      if (iconUri) {
        var menuIcon = document.createElement('img');
        menuIcon.setAttribute('data-zcp-menu-icon', '1');
        menuIcon.setAttribute('alt', '');
        menuIcon.setAttribute('aria-hidden', 'true');
        menuIcon.src = iconUri;
        menuIcon.style.cssText =
          'width:16px;height:16px;flex:0 0 16px;display:block;border-radius:3px;object-fit:contain;';
        item.appendChild(menuIcon);
      }
    }
    var labelNode = document.createElement('span');
    labelNode.textContent = labelText;
    item.appendChild(labelNode);
    if (shortcutText) {
      var shortcutNode = document.createElement('span');
      shortcutNode.setAttribute('data-zcp-menu-shortcut', '1');
      shortcutNode.textContent = shortcutText;
      shortcutNode.style.cssText = 'margin-left:auto;padding-left:24px;color:#9da0a8;font-size:12px;';
      item.appendChild(shortcutNode);
    }
    item.addEventListener('mouseenter', function () {
      setMenuActive(item);
    });
    item.addEventListener('click', function (e) {
      handleMenuAction(action, e);
    });
    return item;
  }

  function initContextMenu() {
    if (contextMenu || !overlayRoot) return;
    contextMenu = document.createElement('div');
    contextMenu.setAttribute('data-zcp-overlay', '1');
    contextMenu.setAttribute('data-zcp-context-menu', '1');
    contextMenu.setAttribute('role', 'menu');
    contextMenu.style.cssText =
      'position:absolute;display:none;min-width:208px;padding:4px;z-index:2147483647;' +
      'pointer-events:auto;user-select:none;white-space:nowrap;box-sizing:border-box;' +
      'background:#26282c;color:#dfe1e5;border:1px solid #3c3f41;border-radius:8px;' +
      'box-shadow:0 8px 24px rgba(0,0,0,0.42);font:13px/1.4 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;';

    var sendLabel = (typeof window.__ZCP_MENU_LABEL__ === 'string' && window.__ZCP_MENU_LABEL__)
      ? window.__ZCP_MENU_LABEL__ : '发送选中内容到 ZC GUI';
    var fontLabel = (typeof window.__ZCP_MENU_FONT_LABEL__ === 'string' && window.__ZCP_MENU_FONT_LABEL__)
      ? window.__ZCP_MENU_FONT_LABEL__ : '调整字体大小...';
    var findLabel = (typeof window.__ZCP_MENU_FIND_LABEL__ === 'string' && window.__ZCP_MENU_FIND_LABEL__)
      ? window.__ZCP_MENU_FIND_LABEL__ : '查找...';
    var shortcut = (typeof window.__ZCP_SEARCH_SHORTCUT__ === 'string' && window.__ZCP_SEARCH_SHORTCUT__)
      ? window.__ZCP_SEARCH_SHORTCUT__ : 'Ctrl+F';

    contextMenuSendItem = createMenuItem('send', sendLabel, '');
    contextMenuFontItem = createMenuItem('adjustFontSize', fontLabel, '');
    contextMenuFindItem = createMenuItem('find', findLabel, shortcut);

    var separator = document.createElement('div');
    separator.setAttribute('data-zcp-menu-separator', '1');
    separator.setAttribute('role', 'separator');
    separator.style.cssText = 'height:1px;margin:4px 8px;background:#3c3f41;';

    contextMenu.addEventListener('mousedown', function (e) {
      // 阻止默认：点击菜单项不丢失页面文字选区
      stopEvent(e, true);
    }, true);
    contextMenu.addEventListener('contextmenu', function (e) {
      stopEvent(e, true);
    }, true);

    contextMenu.appendChild(contextMenuSendItem);
    contextMenu.appendChild(separator);
    contextMenu.appendChild(contextMenuFontItem);
    contextMenu.appendChild(contextMenuFindItem);
    overlayRoot.appendChild(contextMenu);
    setMenuActive(contextMenuSendItem);
  }

  function showContextMenuAt(x, y) {
    if (!contextMenu) return;
    setMenuActive(contextMenuSendItem);
    contextMenu.style.display = 'block';
    contextMenu.style.left = '0px';
    contextMenu.style.top = '0px';
    var vw = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 0;
    var vh = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    var mw = contextMenu.offsetWidth || 208;
    var mh = contextMenu.offsetHeight || 112;
    var left = Math.max(0, Math.min(x, Math.max(0, vw - mw - 4)));
    var top = Math.max(0, Math.min(y, Math.max(0, vh - mh - 4)));
    contextMenu.style.left = left + 'px';
    contextMenu.style.top = top + 'px';
  }

  function handleMenuAction(action, e) {
    stopEvent(e, true);
    var capture = contextMenuSelection;
    hideContextMenu();
    if (action === 'send') {
      if (!capture) return;
      sendToHost({
        type: 'selectionReference',
        text: capture.text,
        head: capture.head,
        tail: capture.tail,
        before: capture.before,
        after: capture.after
      });
      return;
    }
    if (action === 'adjustFontSize') {
      sendToHost({ type: 'adjustFontSize' });
      return;
    }
    if (action === 'find') {
      searchBarOpen = true;
      sendToHost({ type: 'openSearch' });
    }
  }

  /** 选区前/后可见上下文（归一化空白，有界），用于源码投影中同名文本消歧。 */
  function selectionContext(range, before) {
    var root = document.body || document.documentElement;
    if (!root) return '';
    try {
      var r = document.createRange();
      r.selectNodeContents(root);
      if (before) {
        r.setEnd(range.startContainer, range.startOffset);
        var pre = normalize(r.toString());
        return pre.length > MAX_CONTEXT ? pre.slice(pre.length - MAX_CONTEXT) : pre;
      }
      r.setStart(range.endContainer, range.endOffset);
      var post = normalize(r.toString());
      return post.length > MAX_CONTEXT ? post.slice(0, MAX_CONTEXT) : post;
    } catch (e) {
      return '';
    }
  }

  /** 采集当前原生文字选区（无有效非空选区返回 null）。 */
  function captureSelection() {
    var sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    var range;
    try {
      range = sel.getRangeAt(0);
    } catch (e) {
      return null;
    }
    if (!range || range.collapsed) return null;
    if (isOverlayNode(range.startContainer) || isOverlayNode(range.endContainer)) return null;
    var raw = '';
    try {
      raw = sel.toString();
    } catch (e) {
      raw = '';
    }
    if (!normalize(raw)) return null;
    // 超大选区只回传首尾片段，避免桥消息超限；Kotlin 侧按 head/tail 分段映射源码行号
    var text = raw.length > MAX_SELECTION_TEXT ? '' : raw;
    var head = raw.slice(0, MAX_SELECTION_EDGE);
    var tail = raw.length > MAX_SELECTION_EDGE ? raw.slice(-MAX_SELECTION_EDGE) : raw;
    return {
      text: text,
      head: head,
      tail: tail,
      before: selectionContext(range, true),
      after: selectionContext(range, false)
    };
  }

  function onContextMenuEvent(e) {
    if (isContextMenuNode(e.target)) return;
    hideContextMenu();
    var capture = captureSelection();
    if (!capture) {
      // 无选区：保留页面原生右键菜单
      return;
    }
    stopEvent(e, true);
    contextMenuSelection = capture;
    showContextMenuAt(e.clientX || 0, e.clientY || 0);
  }

  function onGlobalMouseDown(e) {
    if (!contextMenuVisible()) return;
    if (isContextMenuNode(e.target)) return;
    hideContextMenu();
  }

  function installContextMenu() {
    initContextMenu();
    window.addEventListener('contextmenu', onContextMenuEvent, true);
    window.addEventListener('mousedown', onGlobalMouseDown, true);
    window.addEventListener('click', onGlobalMouseDown, true);
  }

  // ───────────────────────── 快捷键（Ctrl+F / Esc）─────────────────────────

  function hasSearchState() {
    return !!(search.query || (search.matches && search.matches.length) || search.error);
  }

  function onPreviewShortcutKey(e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey &&
        (e.key === 'f' || e.key === 'F' || e.keyCode === 70)) {
      stopEvent(e, true);
      hideContextMenu();
      searchBarOpen = true;
      sendToHost({ type: 'openSearch' });
      return;
    }
    var isEscape = (e.key === 'Escape' || e.key === 'Esc' || e.keyCode === 27);
    if (!isEscape) return;
    if (contextMenuVisible()) {
      stopEvent(e, true);
      hideContextMenu();
      return;
    }
    if (searchBarOpen || hasSearchState()) {
      // 关闭查找栏（有搜索条件则同时清除高亮），恢复页面无覆盖层的初始状态
      stopEvent(e, true);
      if (hasSearchState()) clearSearch();
      searchBarOpen = false;
      sendToHost({ type: 'closeSearch' });
    }
  }

  function installShortcutKey() {
    window.addEventListener('keydown', onPreviewShortcutKey, true);
  }

  // ───────────────────────── 关键词背景高亮（CSS Custom Highlight API）─────────────────────────

  function supportsKeywordHighlights() {
    return !!(window.CSS && window.CSS.highlights && typeof window.Highlight === 'function');
  }

  function initKeywordHighlightStyles() {
    if (!supportsKeywordHighlights()) return;
    try {
      if (document.querySelector('style[data-zcp-highlight-style="1"]')) return;
      var style = document.createElement('style');
      style.setAttribute('data-zcp-highlight-style', '1');
      style.textContent =
        '::highlight(zcp-search-all){background-color:#ffe066;color:#1f2328;}' +
        '::highlight(zcp-search-current){background-color:#ffc933;color:#1f2328;}';
      (document.head || document.documentElement).appendChild(style);
    } catch (e) {}
  }

  function makeHighlight(ranges) {
    try {
      if (!ranges || ranges.length === 0) return null;
      var h = new window.Highlight();
      if (typeof h.add !== 'function') return null;
      for (var i = 0; i < ranges.length; i++) h.add(ranges[i]);
      return h;
    } catch (e) {
      return null;
    }
  }

  function clearKeywordHighlights() {
    search.rangeGroups = [];
    if (!supportsKeywordHighlights()) return;
    try {
      window.CSS.highlights.delete('zcp-search-all');
      window.CSS.highlights.delete('zcp-search-current');
    } catch (e) {}
  }

  function applyKeywordHighlights(allRanges, currentRanges) {
    if (!supportsKeywordHighlights()) return;
    try {
      var allH = makeHighlight(allRanges);
      if (allH) window.CSS.highlights.set('zcp-search-all', allH);
      else window.CSS.highlights.delete('zcp-search-all');
      var curH = makeHighlight(currentRanges);
      if (curH) window.CSS.highlights.set('zcp-search-current', curH);
      else window.CSS.highlights.delete('zcp-search-current');
    } catch (e) {}
  }

  function updateCurrentKeywordHighlight() {
    if (!supportsKeywordHighlights()) return;
    try {
      var ranges = (search.index >= 0 && search.index < search.rangeGroups.length)
        ? search.rangeGroups[search.index] : [];
      var curH = makeHighlight(ranges);
      if (curH) window.CSS.highlights.set('zcp-search-current', curH);
      else window.CSS.highlights.delete('zcp-search-current');
    } catch (e) {}
  }

  function collectKeywordRanges(root, queryLower, budget) {
    var ranges = [];
    if (!root || !queryLower || budget <= 0) return ranges;
    var walker;
    try {
      walker = document.createTreeWalker(root, 4, null);
    } catch (e) {
      return ranges;
    }
    var node;
    while ((node = walker.nextNode()) && ranges.length < budget) {
      var text = node.nodeValue || '';
      if (!text) continue;
      var parent = node.parentElement;
      if (parent && (isOverlayNode(parent) || skipTextElement(parent))) continue;
      var lower = text.toLowerCase();
      var pos = 0;
      while (ranges.length < budget) {
        var idx = lower.indexOf(queryLower, pos);
        if (idx < 0) break;
        try {
          var r = document.createRange();
          r.setStart(node, idx);
          r.setEnd(node, idx + queryLower.length);
          ranges.push(r);
        } catch (e) {}
        pos = idx + Math.max(1, queryLower.length);
      }
    }
    return ranges;
  }

  /** 文本模式：为每个匹配元素内的关键词片段建立 Range（不改 DOM），所有命中黄色、当前匹配深黄 */
  function rebuildKeywordHighlightRanges() {
    clearKeywordHighlights();
    if (!supportsKeywordHighlights()) return;
    if (search.mode !== 'text' || !search.query || search.error) return;
    var queryLower = normalize(search.query).toLowerCase();
    if (!queryLower) return;
    var all = [];
    var budget = MAX_HIGHLIGHT_RANGES;
    var matches = search.matches || [];
    for (var i = 0; i < matches.length; i++) {
      var group = collectKeywordRanges(matches[i], queryLower, budget);
      search.rangeGroups.push(group);
      for (var j = 0; j < group.length; j++) {
        all.push(group[j]);
        budget--;
      }
      if (budget <= 0) {
        for (var k = i + 1; k < matches.length; k++) search.rangeGroups.push([]);
        break;
      }
    }
    var current = (search.index >= 0 && search.index < search.rangeGroups.length)
      ? search.rangeGroups[search.index] : [];
    applyKeywordHighlights(all, current);
  }

  // ───────────────────────── DOM 搜索 ─────────────────────────

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    if (isOverlayNode(el)) return false;
    var rect;
    try {
      rect = el.getBoundingClientRect();
    } catch (e) {
      return false;
    }
    if (!rect || (rect.width <= 0 && rect.height <= 0)) return false;
    var cs;
    try {
      cs = window.getComputedStyle(el);
    } catch (e) {
      return true;
    }
    if (!cs) return true;
    if (cs.display === 'none') return false;
    if (cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    if (cs.opacity === '0') return false;
    return true;
  }

  function visibleText(el) {
    var text;
    try {
      text = el.innerText;
    } catch (e) {
      text = '';
    }
    if (typeof text !== 'string' || text.length === 0) {
      text = el.textContent || '';
    }
    return normalize(text);
  }

  function skipTextElement(el) {
    var tag = (el.localName || el.tagName || '').toLowerCase();
    return tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'template' ||
      tag === 'head' || tag === 'meta' || tag === 'link' || tag === 'title' || tag === 'base' ||
      tag === 'br' || tag === 'wbr';
  }

  /**
   * 文本匹配：只匹配可见页面内容，并优先保留最具体（最深层）的匹配节点——
   * 若某个匹配元素的后代也匹配同一文本，则丢弃祖先，避免整块容器盖住具体子元素。
   */
  function computeTextMatches(query) {
    var q = normalize(query).toLowerCase();
    if (!q) return { matches: [] };
    var root = document.body || document.documentElement;
    if (!root) return { matches: [] };
    var nodes = root.querySelectorAll('*');
    var scanCount = Math.min(nodes.length, MAX_TEXT_SCAN);
    var candidates = [];
    for (var i = 0; i < scanCount; i++) {
      var el = nodes[i];
      if (isOverlayNode(el) || skipTextElement(el)) continue;
      if (!isVisible(el)) continue;
      var tc = el.textContent || '';
      if (tc.toLowerCase().indexOf(q) < 0) continue;
      var vt = visibleText(el).toLowerCase();
      if (vt.indexOf(q) < 0) continue;
      candidates.push(el);
      if (candidates.length >= MAX_MATCHES * 4) break;
    }
    var candidateSet = typeof Set === 'function' ? new Set(candidates) : null;
    var dropSet = typeof Set === 'function' ? new Set() : null;
    if (candidateSet && dropSet) {
      for (var j = 0; j < candidates.length; j++) {
        var p = candidates[j].parentElement;
        while (p) {
          if (candidateSet.has(p)) dropSet.add(p);
          if (p === root) break;
          p = p.parentElement;
        }
      }
    }
    var result = [];
    var total = 0;
    for (var k = 0; k < candidates.length; k++) {
      if (dropSet && dropSet.has(candidates[k])) continue;
      total++;
      if (result.length < MAX_MATCHES) result.push(candidates[k]);
    }
    var scanTruncated = nodes.length > scanCount || candidates.length >= MAX_MATCHES * 4;
    return { matches: result, truncated: scanTruncated || total > result.length };
  }

  function computeCssMatches(query) {
    var nodeList;
    try {
      nodeList = document.querySelectorAll(query);
    } catch (e) {
      return { error: 'invalid-css', detail: String((e && e.message) || e || 'invalid selector') };
    }
    var out = [];
    var total = 0;
    var scanned = Math.min(nodeList.length, MAX_TEXT_SCAN);
    for (var i = 0; i < scanned; i++) {
      var el = nodeList[i];
      if (!el || isOverlayNode(el)) continue;
      total++;
      if (out.length < MAX_MATCHES) out.push(el);
    }
    return { matches: out, truncated: nodeList.length > scanned || total > out.length };
  }

  function computeXPathMatches(query) {
    var snap;
    try {
      snap = document.evaluate(query, document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
    } catch (e) {
      return { error: 'invalid-xpath', detail: String((e && e.message) || e || 'invalid expression') };
    }
    var out = [];
    var seen = typeof Set === 'function' ? new Set() : null;
    var total = 0;
    var count = Math.min(snap.snapshotLength, MAX_TEXT_SCAN);
    for (var i = 0; i < count; i++) {
      var node = snap.snapshotItem(i);
      var el = node && node.nodeType === 1 ? node : (node && node.parentElement ? node.parentElement : null);
      if (!el || isOverlayNode(el)) continue;
      if (seen) {
        if (seen.has(el)) continue;
        seen.add(el);
      }
      total++;
      if (out.length < MAX_MATCHES) out.push(el);
    }
    return { matches: out, truncated: snap.snapshotLength > count || total > out.length };
  }

  function computeMatches(mode, query) {
    if (mode === 'css') return computeCssMatches(query);
    if (mode === 'xpath') return computeXPathMatches(query);
    return computeTextMatches(query);
  }

  function scrollToElement(el) {
    if (!el || !el.isConnected) return;
    try {
      el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' });
    } catch (e) {
      try { el.scrollIntoView(); } catch (e2) {}
    }
    scheduleOverlayUpdate();
  }

  function applySearch(mode, query) {
    hideContextMenu();
    search.mode = (mode === 'css' || mode === 'xpath') ? mode : 'text';
    search.query = String(query == null ? '' : query).trim();
    search.error = '';
    search.errorDetail = '';
    search.index = -1;
    search.truncated = false;
    if (!search.query) {
      search.matches = [];
      rebuildKeywordHighlightRanges();
      rebuildMatchBoxes();
      updateOverlay();
      sendState();
      return;
    }
    var res = computeMatches(search.mode, search.query);
    if (res.error) {
      search.matches = [];
      search.error = res.error;
      search.errorDetail = res.detail || '';
    } else {
      search.matches = res.matches || [];
      search.truncated = !!res.truncated;
      if (search.matches.length > 0) {
        search.index = 0;
        scrollToElement(search.matches[0]);
      }
    }
    rebuildKeywordHighlightRanges();
    rebuildMatchBoxes();
    updateOverlay();
    sendState();
  }

  function navigate(delta) {
    if (!search.query || search.error) return;
    if (!search.matches || search.matches.length === 0) return;
    hideContextMenu();
    var len = search.matches.length;
    if (search.index < 0 || search.index >= len) search.index = delta > 0 ? -1 : 0;
    search.index = (search.index + delta + len) % len;
    var el = search.matches[search.index];
    scrollToElement(el);
    updateCurrentKeywordHighlight();
    updateOverlay();
    sendState();
  }

  function clearSearch() {
    hideContextMenu();
    search.query = '';
    search.matches = [];
    search.index = -1;
    search.error = '';
    search.errorDetail = '';
    search.truncated = false;
    clearKeywordHighlights();
    rebuildMatchBoxes();
    updateOverlay();
    sendState();
  }

  /** 动态 DOM 变化后重跑当前查询：尽量保持当前匹配元素，失效则就近修正 */
  function rerunSearchPreserve() {
    if (!search.query || search.error) {
      clearKeywordHighlights();
      scheduleOverlayUpdate();
      sendState();
      return;
    }
    var prevEl = currentMatchElement();
    var prevIndex = search.index;
    var res = computeMatches(search.mode, search.query);
    if (res.error) {
      search.matches = [];
      search.index = -1;
      search.truncated = false;
      search.error = res.error;
      search.errorDetail = res.detail || '';
    } else {
      search.matches = res.matches || [];
      search.truncated = !!res.truncated;
      search.error = '';
      search.errorDetail = '';
      if (search.matches.length === 0) {
        search.index = -1;
      } else {
        var found = prevEl ? search.matches.indexOf(prevEl) : -1;
        if (found >= 0) {
          search.index = found;
        } else {
          search.index = Math.min(Math.max(prevIndex, 0), search.matches.length - 1);
        }
      }
    }
    rebuildKeywordHighlightRanges();
    rebuildMatchBoxes();
    updateOverlay();
    sendState();
  }

  // ───────────────────────── 动态 DOM / 滚动 resize ─────────────────────────

  function initObserver() {
    if (typeof MutationObserver === 'undefined') return;
    var target = document.documentElement || document.body;
    if (!target) return;
    var observer = new MutationObserver(function (records) {
      var relevant = false;
      for (var i = 0; i < records.length; i++) {
        if (isOverlayNode(records[i].target)) continue;
        relevant = true;
        break;
      }
      if (!relevant) return;
      if (mutationTimer) clearTimeout(mutationTimer);
      mutationTimer = setTimeout(function () {
        mutationTimer = null;
        if (search.query && !search.error) {
          // 搜索结果可能随 DOM 变化失效/更新：重跑并回传状态
          rerunSearchPreserve();
          return;
        }
        // 无搜索或无高亮对象时不做高频 IPC（避免页面日志刷新触发 sendState）
        if (search.matches && search.matches.length > 0) {
          scheduleOverlayUpdate();
        }
      }, 200);
    });
    try {
      // 观察所有属性（CSS/XPath 可命中任意属性，hidden/style 影响可见性）；覆盖层自身变更被过滤
      observer.observe(target, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true
      });
    } catch (e) {}
  }

  function onViewportChanged() {
    hideContextMenu();
    scheduleOverlayUpdate();
  }

  function initScrollResize() {
    window.addEventListener('scroll', onViewportChanged, true);
    window.addEventListener('resize', onViewportChanged, true);
    document.addEventListener('load', scheduleOverlayUpdate, true);
    if (typeof ResizeObserver !== 'undefined') {
      try {
        var ro = new ResizeObserver(function () { scheduleOverlayUpdate(); });
        if (document.documentElement) ro.observe(document.documentElement);
        if (document.body) ro.observe(document.body);
      } catch (e) {}
    }
  }

  // ───────────────────────── 安装 API ─────────────────────────

  function install() {
    initOverlay();
    initKeywordHighlightStyles();
    installContextMenu();
    installShortcutKey();
    initScrollResize();
    initObserver();
    window.__ZCODE_HTML_PREVIEW__ = {
      __installed: true,
      setSearch: applySearch,
      next: function () { navigate(1); },
      prev: function () { navigate(-1); },
      clearSearch: clearSearch,
      hideContextMenu: hideContextMenu,
      setSearchBarOpen: function (open) { searchBarOpen = !!open; },
      sendState: sendState
    };
    scheduleOverlayUpdate();
    updateOverlay();
    sendState();
  }

  try {
    install();
  } catch (e) {
    // 注入失败不阻断页面自身脚本
  }
})();