const fs = require("node:fs");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const read = name => fs.readFileSync(__dirname + "/" + name, "utf8");
const source = read("inbox.js").replace(/^export /gm, "") + "\n" +
  read("main.js").replace(/^import .*;$/gm, "").replace("export default class", "class") +
  "\n({ Inbox, MAX_RECENT, INITIAL_VISIBLE, LOAD_STEP, SUPPRESSION_TTL_MS, DIALOG_SIZE, POPUP_SIZE, dialogSize, formatType, extractActor, extractProject, normalizeStatus, avatarInitial, sanitizeAvatar, parseAvatar, avatarCacheRelPath, avatarCacheFile, agentAvatarMap, appInboxUrl, mergedEntries, projectTabs, filterByProject, unreadCount, diff, recentRows, isCompletedStatus, groupByIssue, planInboxSections, slicePage, paginateInbox, shouldLoadMore, relativeTime, syncedAgo, channelSummary, formatError, suppressionKey, pruneSuppressed, applySuppression, popupHeight, overlayHeight, actionKey, remoteRows, remoteSnapshot })";
const store = new Map(), sharedStore = new Map(), calls = [], events = [], closedOverlays = [], openedUrls = [], rows = { a: [], b: [] };
let popup = {}, fail = false, task, button, lastOverlay, lastScrollHandler, overlaySeq = 0, mockSidebarPx = 220;
let renderedTexts = [], clickById = new Map(), heightById = new Map(), hFullById = new Set();
let cmdQueue = [], cmdWaiters = [];
function pushCmd(cmd) {
  if (cmdWaiters.length) cmdWaiters.shift()(cmd);
  else cmdQueue.push(cmd);
}
function nextCommand() {
  if (cmdQueue.length) return Promise.resolve(cmdQueue.shift());
  return new Promise(resolve => cmdWaiters.push(resolve));
}
function el() {
  let curId = null;
  const node = new Proxy({}, { get: (_, k) => (...args) => {
    if (k === "id") curId = args[0];
    if (k === "h" && curId) heightById.set(curId, args[0]);
    if (k === "h_full" && curId) hFullById.add(curId);
    if (k === "child" && typeof args[0] === "string") renderedTexts.push(args[0]);
    if (k === "when" && args[0]) args[1](node);
    if (k === "on_click" && !popup.view) button = args[0];
    if (k === "on_click" && curId) clickById.set(curId, args[0]);
    if (k === "on_scroll_wheel") lastScrollHandler = args[0];
    return node;
  } });
  return node;
}
const Scrollbar = { new: el, vertical: el, horizontal: el };
const ScrollHandle = {
  new: () => ({
    _offset: { x: 0, y: 0 },
    _viewport: { width: 336, height: 340 },
    _content: { width: 336, height: 0 },
    released: false,
    offset() { return this._offset; },
    viewport_size() { return this._viewport; },
    content_size() { return this._content; },
    scroll_to_item() {},
    release() { this.released = true; return true; },
  }),
};
let remote = [], published;
const env = {
  machines: () => [{ name: "elo", online: true }], appHome: () => "/app",
  layout: () => ({ id: "root", children: [{ id: "sidebar", size: { px: mockSidebarPx } }] }),
  writeTextFile: async (_, text) => { published = JSON.parse(text); },
  View: class {}, div: el, image: el, svg: el, h_flex: el, v_flex: el, ScrollHandle, Scrollbar, theme: () => ({}), settings: () => ({ zoom: 1 }),
  checking: () => false, home: () => "/home", window: () => ({ platform: "macos" }),
  readTextFile: async (path, opts) => opts?.on ? JSON.stringify({ version: 1, at: Date.now(), rows: remote }) :
    JSON.stringify(path.includes(".multica/") ? { app_url: "https://example.test/" }
    : { webhook: { url: "https://hooks.invalid/test" } }),
  localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, val) => store.set(key, val) },
  shared: key => sharedStore.get(key),
  setShared: (key, val) => sharedStore.set(key, val),
  nextCommand,
  closeOverlay: id => closedOverlays.push(id),
  props: () => popup, openOverlay: spec => {
    const id = `ov-inbox-${++overlaySeq}`;
    lastOverlay = spec;
    popup = { ...spec.props, overlay: id };
    return id;
  },
  notify: n => events.push(n), run: name => calls.push([name]),
  exec: async (bin, args) => {
    calls.push([bin, ...args]);
    if (bin === "sh") return { code: 0, stdout: "/remote" };
    if (bin === "test") return { code: 0 };
    if (fail) throw Error("unsigned");
    const data = args[0] === "workspace" ? [{ id: "a", slug: "first" }, { id: "b", slug: "second" }]
      : args[0] === "agent" && args[1] === "list" ? [{ id: "ag1", name: "Fish", avatar_url: "emoji:🦄" }, { id: "ag2", name: "Bot", avatar_url: "https://example.test/api/avatars/a/b.webp" }]
      : args[0] === "issue" && args[1] === "get" ? { id: args[2], status: args[2] === "iss-1" ? "in_review" : "done" }
      : args[1] === "count" ? { workspace_id: "a", workspaces: [] }
      : args[1] === "list" ? rows[args.at(-3)] : {};
    return { code: 0, stdout: JSON.stringify(data) };
  },
};
const {
  Inbox, MAX_RECENT, INITIAL_VISIBLE, LOAD_STEP, SUPPRESSION_TTL_MS, POPUP_SIZE, formatType, extractActor, extractProject,
  normalizeStatus, avatarInitial, sanitizeAvatar, parseAvatar, avatarCacheRelPath, avatarCacheFile, agentAvatarMap, appInboxUrl, mergedEntries, projectTabs,
  filterByProject, unreadCount, diff, recentRows, groupByIssue, planInboxSections, slicePage, paginateInbox, shouldLoadMore, relativeTime, syncedAgo, channelSummary,
  formatError, suppressionKey, pruneSuppressed, applySuppression, popupHeight, overlayHeight, actionKey,
} = vm.runInNewContext(source, env);
const cx = {
  spawn(fn) { task = fn(cx); },
  notify() {},
  stop_propagation() {},
  open_url(url) { openedUrls.push(url); },
};

(async () => {
  // Helper tests
  assert.equal(POPUP_SIZE.width, 360);
  assert.equal(INITIAL_VISIBLE, 12);
  assert.equal(LOAD_STEP, 10);
  assert.equal(formatType("issue_assigned"), "Assigned");
  assert.equal(formatType("comment.created"), "Comment");
  assert.equal(formatType("mention"), "Mention");
  assert.equal(formatType(""), "");
  assert.equal(extractActor({ actor: { display_name: "Alice" } }), "Alice");
  assert.equal(extractActor({ sender: "Bob" }), "Bob");
  assert.equal(extractActor({ actor: "agent:🐟酸菜鱼 H₂" }), "🐟酸菜鱼 H₂");
  assert.equal(extractActor({ actor: "user:Carol" }), "Carol");
  assert.equal(extractActor({}), "");
  assert.equal(extractProject({ project_name: "BI" }, { slug: "ws" }), "BI");
  assert.equal(extractProject({ project: { name: "活动 H5" } }, { slug: "ws" }), "活动 H5");
  assert.equal(extractProject({ project: "Core" }, { slug: "ws" }), "Core");
  assert.equal(extractProject({}, { name: "Team Workspace", slug: "ws" }), "Team Workspace");
  assert.equal(extractProject({}, { slug: "ws" }), "ws");
  assert.equal(normalizeStatus({ issue_status: "in_progress" }), "in_progress");
  assert.equal(normalizeStatus({ status: "doing" }), "in_progress");
  assert.equal(normalizeStatus({ issue: { status: "completed" } }), "done");
  assert.equal(normalizeStatus({ state: "open" }), "todo");
  assert.equal(normalizeStatus("unknown_state"), "");
  assert.equal(avatarInitial({ actor: "alice" }), "A");
  assert.equal(avatarInitial({ project: "数据分析" }), "数");
  assert.equal(avatarInitial({}), "M");

  // Avatar parsing, sanitization, and cache filename generation
  assert.equal(sanitizeAvatar("emoji:🦄"), "emoji:🦄");
  assert.equal(sanitizeAvatar("https://example.test/api/avatars/x.webp"), "https://example.test/api/avatars/x.webp");
  assert.equal(sanitizeAvatar("http://insecure.test/a.png"), "");
  assert.equal(sanitizeAvatar("file:///tmp/x.png"), "");
  assert.equal(JSON.stringify(parseAvatar("emoji:🦄")), JSON.stringify({ kind: "emoji", value: "🦄" }));
  assert.equal(JSON.stringify(parseAvatar("https://example.test/api/avatars/x.png")), JSON.stringify({ kind: "url", value: "https://example.test/api/avatars/x.png" }));
  assert.equal(JSON.stringify(parseAvatar("")), JSON.stringify({ kind: "none", value: "" }));
  const cacheA = avatarCacheFile("https://example.test/api/avatars/x.webp?v=1", "/cache/avatars/");
  const cacheB = avatarCacheFile("https://example.test/api/avatars/x.webp?v=1", "/cache/avatars");
  const relA = avatarCacheRelPath("https://example.test/api/avatars/x.webp?v=1");
  assert.equal(cacheA, cacheB);
  assert.ok(cacheA.startsWith("/cache/avatars/") && cacheA.endsWith(".png"));
  assert.ok(!relA.startsWith("/") && relA.startsWith("cache/multica-inbox/avatars/") && relA.endsWith(".png"));
  assert.equal(agentAvatarMap([{ id: "a1", avatar_url: "emoji:🚀" }, { id: "a2", avatar_url: "http://bad" }]).a1, "emoji:🚀");

  assert.equal(appInboxUrl("https://example.test/", "my team"), "https://example.test/my%20team/inbox");
  assert.equal(appInboxUrl("file:///bad"), "");

  // Pure suppression functions: keyed by independent notification ID (not whole issue)
  const nSameIssue1 = { host: "elo", workspace: "ws1", issue: "BUG-9", id: "notif-1", read: false };
  const nSameIssue2 = { host: "elo", workspace: "ws1", issue: "BUG-9", id: "notif-2", read: false };
  const nLocal1 = { host: null, workspace: "ws1", issue: "BUG-9", id: "notif-1", read: false };
  assert.notEqual(suppressionKey(nSameIssue1), suppressionKey(nSameIssue2), "suppressionKey must distinguish independent notification IDs on same issue");
  assert.notEqual(suppressionKey(nSameIssue1), suppressionKey(nLocal1), "suppressionKey must distinguish host vs local");

  const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);
  const supMap = {
    [suppressionKey(nSameIssue1)]: nowMs - 1000,
    [suppressionKey(nLocal1)]: nowMs - 1000,
    [JSON.stringify(["elo", "ws1", "expired"])]: nowMs - SUPPRESSION_TTL_MS - 1000,
    [JSON.stringify(["elo", "ws1", "gone"])]: nowMs - 1000,
  };
  const applied = applySuppression([nSameIssue1, nSameIssue2, nLocal1], supMap);
  assert.equal(applied.suppressedCount, 2);
  assert.equal(JSON.stringify(applied.visible.map(x => x.id)), JSON.stringify(["notif-2"]));

  // pruneSuppressed removes read, missing, and expired entries while keeping still-unread entries
  const pruned = pruneSuppressed(
    supMap,
    [
      { ...nSameIssue1, read: false }, // still unread -> keep
      { ...nLocal1, read: true },      // now read -> prune
      { host: "elo", workspace: "ws1", id: "expired", read: false }, // expired -> prune
    ],
    nowMs,
  );
  assert.equal(JSON.stringify(Object.keys(pruned)), JSON.stringify([suppressionKey(nSameIssue1)]));

  // diff() strictly ignores already-read items for notifications
  const d = diff(["seen1"], [
    { id: "seen1", read: false },
    { id: "already-read", read: true },
    { id: "new-unread", read: false },
  ]);
  assert.equal(d.fresh.map(x => x.id).join(","), "new-unread");

  // Multi-project merging, unreadCount & filtering
  const merged = mergedEntries(
    true,
    [
      { id: "1", project: "BI", slug: "bi", read: false, time: "2027-01-01T10:00:00Z" },
      { id: "2", project: "H5", slug: "h5", read: true, time: "2027-01-01T09:00:00Z" },
    ],
    [{ host: "elo", at: 12345, rows: [{ id: "3", project: "BI", slug: "bi", read: true, time: "2027-01-01T11:00:00Z" }] }],
    67890
  );
  assert.equal(merged.map(m => m.id).join(","), "3,1,2");
  assert.equal(unreadCount(merged), 1);
  const tabs = projectTabs(merged);
  assert.equal(JSON.stringify(tabs.map(t => [t.label, t.count, t.unread])), JSON.stringify([["All", 3, 1], ["BI", 2, 1], ["H5", 1, 0]]));
  assert.equal(filterByProject(merged, "bi").map(m => m.id).join(","), "3,1");

  const many = Array.from({ length: 25 }, (_, i) => ({
    id: `n${i}`, project: i % 2 === 0 ? "BI" : "H5", read: false, time: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString(),
  }));
  const sliced = recentRows(many, MAX_RECENT);
  assert.equal(sliced.visible.length, MAX_RECENT);

  // Adaptive popup height capped at Usage-aligned max: Math.min(480, Math.max(220, (vp || 800) - 64))
  const hEmpty = popupHeight({ ready: true, rows: [], remotes: [], viewportHeight: 900 });
  const hOne = popupHeight({ ready: true, rows: [{ id: "1", project: "BI" }], remotes: [], viewportHeight: 900 });
  const hMultiProj = popupHeight({ ready: true, rows: [{ id: "1", project: "BI" }, { id: "2", project: "H5" }], remotes: [], viewportHeight: 900 });
  const hMany = popupHeight({ ready: true, rows: many, remotes: [], viewportHeight: 900 });
  const hSmallVp = popupHeight({ ready: true, rows: many, remotes: [], viewportHeight: 360 });
  const hTinyVp = overlayHeight({ ready: true, rows: many, remotes: [], viewportHeight: 240 });
  assert.ok(hEmpty >= POPUP_SIZE.minHeight && hEmpty < 200, `unexpected empty height: ${hEmpty}`);
  assert.ok(hMultiProj > hOne, "multi-project tabs must add height");
  assert.ok(hMany <= 480, `popup height must cap at 480: ${hMany}`);
  assert.ok(hSmallVp <= 360 - 64, `small viewport cap failed: ${hSmallVp}`);
  assert.ok(hTinyVp <= 220, `tiny viewport floor cap failed: ${hTinyVp}`);

  // mod.json check
  const modJson = JSON.parse(read("mod.json"));
  assert.equal(modJson.overlay.kind, "popup");
  assert.equal(modJson.overlay.width, 360);
  assert.equal(modJson.overlay.height, 380);

  // Poll + popup open positioning tests
  const bar = Object.assign(new Inbox(), { homes: new Map(), history: new Map(), remotes: [] });
  const poll = async () => { bar.poll(cx); await task; };
  fail = false;
  rows.a.push({ id: "old", type: "mention", read: false, project_name: "BI", issue_id: "iss-1", issue_identifier: "A-1", actor_id: "ag1", actor: { name: "agent:Grace" }, title: "earlier", created_at: new Date(Date.now() - 120000).toISOString() });
  await poll();
  assert.equal(bar.ready, true);
  assert.equal(bar.rows.length, 1);

  rows.b.push({ id: "new-1", issue_identifier: "B-5", project: "H5", status: "in_review", read: false, title: "update 1", summary: "details 1", created_at: new Date(Date.now() - 30000).toISOString() });
  rows.b.push({ id: "new-2", issue_identifier: "B-5", project: "H5", status: "in_review", read: false, title: "update 2", summary: "details 2", created_at: new Date().toISOString() });
  await poll();
  assert.equal(bar.rows.length, 3);
  assert.equal(unreadCount(bar.rows), 3);

  // Open popup with explicit anchor: always pinned to left edge (x = 8) above anchor, width 360
  bar.viewport = { width: 1200, height: 800 };
  bar.anchor = { x: 240, y: 772, width: 58, height: 28 };
  bar.render();
  button();
  assert.equal(lastOverlay.kind, "popup");
  assert.equal(lastOverlay.width, 360);
  assert.ok(lastOverlay.height >= POPUP_SIZE.minHeight && lastOverlay.height <= 480);
  assert.equal(lastOverlay.at.x, 8);
  assert.equal(lastOverlay.at.y, 772 - lastOverlay.height - 6);

  // Regardless of anchor.x (0, 120, 240, or near right edge), x stays pinned at 8
  for (const ax of [0, 120, 240, 1100]) {
    sharedStore.delete("orca.bottom-popup");
    bar.anchor = { x: ax, y: 772, width: 58, height: 28 };
    bar.open();
    assert.equal(lastOverlay.at.x, 8, `expected at.x === 8 for anchor.x = ${ax}`);
    assert.equal(lastOverlay.at.y, 772 - lastOverlay.height - 6);
  }

  // Open popup without anchor (e.g. shortcut cyclePanel) also pins x = 8 above bottom bar
  sharedStore.delete("orca.bottom-popup");
  bar.anchor = null;
  bar.open();
  assert.equal(lastOverlay.at.x, 8);
  assert.equal(lastOverlay.at.y, 772 - lastOverlay.height - 6);

  // Click-to-open-URL locally suppresses ONLY that notification ID
  const panel = new Inbox();
  panel.init({}, cx);
  renderedTexts = [];
  clickById.clear();
  heightById.clear();
  hFullById.clear();
  panel.render(cx);
  assert.equal(heightById.get("multica-inbox-popup"), popup.height, "renderPopup root must call explicit .h(height)");
  assert.equal(typeof heightById.get("multica-inbox-popup"), "number");
  assert.ok(heightById.get("multica-inbox-popup") >= POPUP_SIZE.minHeight);
  assert.equal(hFullById.has("multica-inbox-popup"), false, "renderPopup root must not rely on .h_full()");

  // renderInfo root also sets explicit numeric .h(height) (with props.height and fallback)
  heightById.clear();
  hFullById.clear();
  panel.panel = "info";
  panel.render(cx);
  assert.equal(heightById.get("multica-inbox-popup"), popup.height, "renderInfo root must call explicit .h(height) from props");
  assert.equal(hFullById.has("multica-inbox-popup"), false, "renderInfo root must not rely on .h_full()");

  const prevPopup = popup;
  popup = { view: "popup", ready: true, rows: bar.rows, remotes: [], panel: "info", viewportHeight: 800 };
  heightById.clear();
  hFullById.clear();
  const infoFallbackPanel = new Inbox();
  infoFallbackPanel.init({}, cx);
  infoFallbackPanel.render(cx);
  const infoFallbackH = heightById.get("multica-inbox-popup");
  assert.equal(typeof infoFallbackH, "number", "renderInfo fallback must compute numeric height");
  assert.ok(infoFallbackH >= POPUP_SIZE.minHeight && infoFallbackH <= 480, `unexpected info fallback height: ${infoFallbackH}`);
  assert.equal(hFullById.has("multica-inbox-popup"), false);

  popup = { view: "popup", ready: true, rows: bar.rows, remotes: [], panel: "inbox", project: "all", viewportHeight: 800 };
  heightById.clear();
  hFullById.clear();
  const inboxFallbackPanel = new Inbox();
  inboxFallbackPanel.init({}, cx);
  inboxFallbackPanel.render(cx);
  const inboxFallbackH = heightById.get("multica-inbox-popup");
  assert.equal(typeof inboxFallbackH, "number", "renderPopup fallback must compute numeric height");
  assert.ok(inboxFallbackH >= POPUP_SIZE.minHeight && inboxFallbackH <= 480, `unexpected inbox fallback height: ${inboxFallbackH}`);
  assert.equal(hFullById.has("multica-inbox-popup"), false);
  popup = prevPopup;
  panel.panel = "inbox";
  renderedTexts = [];
  clickById.clear();
  panel.render(cx);
  const clickedRow = panel.rows.find(x => x.id === "new-2");
  const rowDomId = JSON.stringify([clickedRow.host ?? null, clickedRow.workspace, clickedRow.id]);
  assert.equal(typeof clickById.get(rowDomId), "function", "clickable row must bind on_click");
  openedUrls.length = 0;
  clickById.get(rowDomId)({}, cx);
  assert.equal(openedUrls.length, 1);
  assert.ok(openedUrls[0].includes("B-5"));

  // Bottom bar unread count immediately drops from 3 to 2 (new-1 on same issue B-5 stays visible!)
  popup = {};
  renderedTexts = [];
  bar.render();
  assert.ok(renderedTexts.includes("2"), `expected bottom bar count 2 after suppressing 1 of 3, got ${JSON.stringify(renderedTexts)}`);

  // Popup renders "1 hidden" footer restore chip and hides only new-2
  popup = { view: "popup", overlay: "ov-sup", ready: true, rows: bar.rows, remotes: [], panel: "inbox", project: "all" };
  const panel2 = new Inbox();
  panel2.init({}, cx);
  renderedTexts = [];
  clickById.clear();
  panel2.render(cx);
  assert.ok(renderedTexts.includes("1 hidden"), "popup footer must display 1 hidden chip");
  assert.equal(typeof clickById.get("inbox-restore-hidden"), "function");

  // deliver() skips locally suppressed item
  const eventsBeforeDeliver = events.length;
  bar.deliver(clickedRow);
  assert.equal(events.length, eventsBeforeDeliver, "suppressed notification must not fire toast/desktop alert");

  // When remote/poll marks item read, reconcileSuppressed clears it automatically
  rows.b = rows.b.map(r => r.id === "new-2" ? { ...r, read: true } : r);
  await poll();
  assert.equal(JSON.stringify(sharedStore.get("multica-inbox.suppressed")), "{}", "suppression entry must auto-prune once item becomes read");

  // Clicking "1 hidden" restores suppressed entries manually
  bar.suppressNotification(bar.rows.find(x => x.id === "new-1"), cx);
  assert.equal(Object.keys(sharedStore.get("multica-inbox.suppressed")).length, 1);
  renderedTexts = [];
  clickById.clear();
  panel2.rows = bar.rows;
  panel2.render(cx);
  assert.ok(renderedTexts.includes("1 hidden"));
  clickById.get("inbox-restore-hidden")({}, cx);
  assert.equal(JSON.stringify(sharedStore.get("multica-inbox.suppressed")), "{}");

  // Scroll pagination tests
  const bulk = Array.from({ length: 40 }, (_, i) => ({
    id: `m${i}`, workspace: "a", issue: `ISS-${i}`, project: "BI", read: false,
    status: "in_progress", time: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString(),
  }));
  const p1 = slicePage(bulk, INITIAL_VISIBLE);
  assert.equal(p1.visible.length, 12);
  assert.equal(p1.remaining, 28);
  assert.equal(shouldLoadMore({ offsetY: 170, viewportHeight: 340, contentHeight: 600, remaining: 5 }), true);
  popup = { view: "popup", ready: true, rows: bulk, remotes: [], panel: "inbox", project: "all" };
  const scrollPanel = new Inbox();
  scrollPanel.init({}, cx);
  lastScrollHandler = null;
  scrollPanel.render(cx);
  scrollPanel.scroll._content = { width: 336, height: 500 };
  scrollPanel.scroll._viewport = { width: 336, height: 340 };
  scrollPanel.scroll._offset = { x: 0, y: 120 };
  lastScrollHandler({}, cx);
  assert.equal(scrollPanel.visibleLimit, INITIAL_VISIBLE + LOAD_STEP);

  // 3-state cyclePanel: closed -> usage -> inbox -> closed -> usage
  sharedStore.clear();
  closedOverlays.length = 0;
  cmdQueue.length = 0;
  cmdWaiters.length = 0;
  popup = {};
  const cycleBar = new Inbox();
  const cycleCx = { spawn(fn) { fn(cycleCx); }, timer: { every() {} }, notify() {} };
  cycleBar.init({}, cycleCx);
  const usageOpensBefore = calls.filter(c => c[0] === "usage-limits.open").length;

  // 1) closed (null) -> usage
  pushCmd("cycle-panel");
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c[0] === "usage-limits.open").length, usageOpensBefore + 1);
  assert.equal(sharedStore.get("orca.bottom-popup").active, "usage");

  // 2) usage -> inbox
  sharedStore.set("orca.bottom-popup", { active: "usage", last: "usage", overlayId: "ov-usage-1" });
  pushCmd("cycle-panel");
  await new Promise(r => setImmediate(r));
  assert.equal(closedOverlays.at(-1), "ov-usage-1");
  const inboxState = sharedStore.get("orca.bottom-popup");
  assert.equal(inboxState.active, "inbox");
  assert.ok(inboxState.overlayId && inboxState.overlayId.startsWith("ov-inbox-"));

  // 3) inbox -> closed (active: null, overlayId: null, does NOT open usage!)
  const inboxOvId = inboxState.overlayId;
  pushCmd("cycle-panel");
  await new Promise(r => setImmediate(r));
  assert.equal(closedOverlays.at(-1), inboxOvId);
  assert.equal(calls.filter(c => c[0] === "usage-limits.open").length, usageOpensBefore + 1, "inbox -> closed must NOT reopen usage");
  assert.equal(sharedStore.get("orca.bottom-popup").active, null);
  assert.equal(sharedStore.get("orca.bottom-popup").overlayId, null);

  // 4) closed -> usage again
  pushCmd("cycle-panel");
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c[0] === "usage-limits.open").length, usageOpensBefore + 2);
  assert.equal(sharedStore.get("orca.bottom-popup").active, "usage");

  // 5) Esc / external close() clears active -> next cyclePanel opens usage cleanly
  popup = { view: "popup", overlay: "ov-inbox-99" };
  const activeInboxPopup = new Inbox();
  activeInboxPopup.init({}, cycleCx);
  const sh1 = activeInboxPopup.scroll;
  const sh2 = activeInboxPopup.infoScroll;
  sharedStore.set("orca.bottom-popup", { active: "inbox", last: "inbox", overlayId: "ov-inbox-99" });
  activeInboxPopup.close();
  assert.equal(sh1.released, true);
  assert.equal(sh2.released, true);
  assert.equal(sharedStore.get("orca.bottom-popup").active, null);
  pushCmd("cycle-panel");
  await new Promise(r => setImmediate(r));
  assert.equal(calls.filter(c => c[0] === "usage-limits.open").length, usageOpensBefore + 3);
  assert.equal(sharedStore.get("orca.bottom-popup").active, "usage");

  console.log("Multica Inbox checks passed");
})().catch(e => { console.error(e); process.exitCode = 1; });
