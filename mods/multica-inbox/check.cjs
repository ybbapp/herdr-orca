const fs = require("node:fs");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const read = name => fs.readFileSync(__dirname + "/" + name, "utf8");
const source = read("inbox.js").replace(/^export /gm, "") + "\n" +
  read("main.js").replace(/^import .*;$/gm, "").replace("export default class", "class") +
  "\n({ Inbox, MAX_RECENT, INITIAL_VISIBLE, LOAD_STEP, POPUP_SIZE, formatType, extractActor, extractProject, normalizeStatus, avatarInitial, sanitizeAvatar, parseAvatar, avatarCacheRelPath, avatarCacheFile, agentAvatarMap, appInboxUrl, mergedEntries, projectTabs, filterByProject, unreadCount, diff, recentRows, isCompletedStatus, groupByIssue, planInboxSections, slicePage, paginateInbox, shouldLoadMore, relativeTime, syncedAgo, channelSummary, formatError, popupHeight, overlayHeight, actionKey, remoteRows, remoteSnapshot })";
const store = new Map(), calls = [], events = [], rows = { a: [], b: [] };
let popup = {}, fail = false, task, button, lastOverlay, lastScrollHandler;
function el() {
  const node = new Proxy({}, { get: (_, k) => (...args) => {
    if (k === "when" && args[0]) args[1](node);
    if (k === "on_click" && !popup.view) button = args[0];
    if (k === "on_scroll_wheel") lastScrollHandler = args[0];
    return node;
  } });
  return node;
}
const Scrollbar = { new: el, vertical: el, horizontal: el };
const ScrollHandle = {
  new: () => ({
    _offset: { x: 0, y: 0 },
    _viewport: { width: 368, height: 340 },
    _content: { width: 368, height: 0 },
    offset() { return this._offset; },
    viewport_size() { return this._viewport; },
    content_size() { return this._content; },
    scroll_to_item() {},
    release() { return true; },
  }),
};
let remote = [], published;
const env = {
  machines: () => [{ name: "elo", online: true }], appHome: () => "/app",
  writeTextFile: async (_, text) => { published = JSON.parse(text); },
  View: class {}, div: el, image: el, svg: el, h_flex: el, v_flex: el, ScrollHandle, Scrollbar, theme: () => ({}), settings: () => ({}),
  checking: () => false, home: () => "/home", window: () => ({ platform: "macos" }),
  readTextFile: async (path, opts) => opts?.on ? JSON.stringify({ version: 1, at: Date.now(), rows: remote }) :
    JSON.stringify(path.includes(".multica/") ? { app_url: "https://example.test/" }
    : { webhook: { url: "https://hooks.invalid/test" } }),
  localStorage: { getItem: key => store.get(key) ?? null, setItem: (key, val) => store.set(key, val) },
  props: () => popup, openOverlay: spec => { lastOverlay = spec; popup = spec.props; },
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
  Inbox, MAX_RECENT, INITIAL_VISIBLE, LOAD_STEP, POPUP_SIZE, formatType, extractActor, extractProject,
  normalizeStatus, avatarInitial, sanitizeAvatar, parseAvatar, avatarCacheRelPath, avatarCacheFile, agentAvatarMap, appInboxUrl, mergedEntries, projectTabs,
  filterByProject, unreadCount, diff, recentRows, isCompletedStatus, groupByIssue, planInboxSections, slicePage, paginateInbox, shouldLoadMore, relativeTime, syncedAgo, channelSummary,
  formatError, popupHeight, overlayHeight, actionKey,
} = vm.runInNewContext(source, env);
const cx = { spawn(fn) { task = fn(cx); }, notify() {} };
(async () => {
  // Helper tests: formatType, extractActor (prefix stripping), extractProject, normalizeStatus, avatarInitial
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
  const cachePng = avatarCacheFile("https://example.test/api/avatars/y.png", "/cache/avatars");
  const relA = avatarCacheRelPath("https://example.test/api/avatars/x.webp?v=1");
  assert.equal(cacheA, cacheB);
  assert.ok(cacheA.startsWith("/cache/avatars/") && cacheA.endsWith(".png"));
  assert.ok(cachePng.endsWith(".png"));
  assert.ok(!relA.startsWith("/") && relA.startsWith("cache/multica-inbox/avatars/") && relA.endsWith(".png"));
  assert.equal(agentAvatarMap([{ id: "a1", avatar_url: "emoji:🚀" }, { id: "a2", avatar_url: "http://bad" }]).a1, "emoji:🚀");
  assert.equal(normalizeStatus({ status: "in_review" }), "in_review");
  assert.equal(normalizeStatus({ status: "backlog" }), "backlog");
  assert.equal(normalizeStatus({ status: "cancelled" }), "cancelled");

  assert.equal(appInboxUrl("https://example.test/", "my team"), "https://example.test/my%20team/inbox");
  assert.equal(appInboxUrl("file:///bad"), "");

  // diff() strictly ignores already-read items for notifications
  const d = diff(["seen1"], [
    { id: "seen1", read: false },
    { id: "already-read", read: true },
    { id: "new-unread", read: false },
  ]);
  assert.equal(d.fresh.map(x => x.id).join(","), "new-unread");

  // Multi-project merging, unreadCount & filtering across local and remote hosts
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
  assert.equal(filterByProject(merged, "h5").map(m => m.id).join(","), "2");
  assert.equal(filterByProject(merged, "all").length, 3);

  const many = Array.from({ length: MAX_RECENT + 3 }, (_, i) => ({
    id: `n${i}`, project: i % 2 === 0 ? "BI" : "H5", read: i % 3 === 0, time: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString(),
  }));
  const sliced = recentRows(many, MAX_RECENT);
  assert.equal(sliced.visible.length, MAX_RECENT);
  assert.equal(sliced.hidden, 3);
  assert.equal(sliced.total, MAX_RECENT + 3);
  assert.equal(sliced.visible[0].id, `n${MAX_RECENT + 2}`);

  const base = Date.UTC(2027, 0, 1, 12, 0, 0);
  assert.equal(relativeTime("", base), "");
  assert.equal(relativeTime("not-a-date", base), "");
  assert.equal(relativeTime(new Date(base - 15 * 1000).toISOString(), base), "now");
  assert.equal(relativeTime(new Date(base - 5 * 60 * 1000).toISOString(), base), "5m");
  assert.equal(relativeTime(new Date(base - 3 * 3600 * 1000).toISOString(), base), "3h");
  assert.equal(relativeTime(new Date(base - 4 * 86400 * 1000).toISOString(), base), "4d");
  assert.equal(relativeTime(new Date(base - 45 * 86400 * 1000).toISOString(), base), "Nov 17");
  assert.equal(syncedAgo(base - 2000, base), "just now");
  assert.equal(syncedAgo(base - 12000, base), "12s ago");
  assert.equal(syncedAgo(base - 180000, base), "3m ago");
  assert.equal(channelSummary({ toast: true, desktop: true, notifyRemote: false }), "Toast · Desktop");
  assert.equal(channelSummary({ toast: false, desktop: false }), "Alerts muted");
  assert.equal(formatError(Error("line1\nline2")), "line1");
  assert.equal(formatError(""), "Unable to reach Multica CLI.");

  const hLoading = popupHeight({ ready: false, loading: true, error: null, rows: [], remotes: [] });
  const hError = popupHeight({ ready: false, loading: false, error: "unsigned", rows: [], remotes: [] });
  const hEmpty = popupHeight({ ready: true, rows: [], remotes: [] });
  const hOne = popupHeight({ ready: true, rows: [{ id: "1", project: "BI" }], remotes: [] });
  const hMultiProj = popupHeight({ ready: true, rows: [{ id: "1", project: "BI" }, { id: "2", project: "H5" }], remotes: [] });
  const hMany = popupHeight({ ready: true, rows: many, remotes: [] });
  const hInfo = popupHeight({ panel: "info" });
  assert.ok(hLoading >= POPUP_SIZE.minHeight && hLoading < 200, `unexpected loading height: ${hLoading}`);
  assert.ok(hError >= POPUP_SIZE.minHeight && hError < 200, `unexpected error height: ${hError}`);
  assert.ok(hEmpty >= POPUP_SIZE.minHeight && hEmpty < 200, `unexpected empty height: ${hEmpty}`);
  assert.ok(hMultiProj > hOne, "multi-project tabs must add height");
  assert.ok(hMany <= POPUP_SIZE.pad * 2 + POPUP_SIZE.head + POPUP_SIZE.foot + POPUP_SIZE.gap * 2 + POPUP_SIZE.maxBody);
  assert.ok(hInfo > hEmpty);

  const bar = Object.assign(new Inbox(), { homes: new Map(), history: new Map(), remotes: [] });
  const poll = async () => { bar.poll(cx); await task; };
  fail = true;
  await poll();
  assert.equal(bar.ready, false);
  assert.equal(bar.error, "unsigned");
  button = null;
  bar.render();
  assert.equal(typeof button, "function");

  fail = false;
  rows.a.push({ id: "old", type: "mention", read: false, project_name: "BI", issue_id: "iss-1", actor_id: "ag1", actor: { name: "agent:Grace" }, title: "earlier", created_at: new Date(Date.now() - 120000).toISOString() });
  await poll();
  // Verify poll command does NOT pass --unread
  const listCalls = calls.filter(c => c[1] === "inbox" && c[2] === "list");
  assert.ok(listCalls.length > 0 && listCalls.every(c => !c.includes("--unread")), "poll must fetch all unarchived items (no --unread)");
  assert.equal(bar.ready, true);
  assert.equal(bar.error, null);
  assert.ok(bar.syncedAt > 0);
  assert.equal(bar.rows.length, 1);
  assert.equal(bar.rows[0].project, "BI");
  assert.equal(bar.rows[0].status, "in_review");
  assert.equal(bar.rows[0].avatar, "emoji:🦄");
  assert.equal(bar.rows[0].kind, "Mention");
  assert.equal(bar.rows[0].actor, "Grace");
  assert.equal(bar.rows[0].subject, "earlier");
  assert.equal(bar.rows[0].read, false);
  assert.equal(events.length, 0);

  // Add one already-read item and one new unread item: only unread item notifies
  rows.b.push({ id: "read-item", issue_identifier: "B-4", project: "H5", status: "todo", read: true, title: "seen earlier", summary: "ok", created_at: new Date(Date.now() - 60000).toISOString() });
  rows.b.push({ id: "new", issue_identifier: "B-5", project: "H5", status: "done", read: false, title: "update", summary: "details", created_at: new Date().toISOString() });
  const agentCallsBefore = calls.filter(c => c[1] === "agent" && c[2] === "list").length;
  const issue1CallsBefore = calls.filter(c => c[1] === "issue" && c[2] === "get" && c[3] === "iss-1").length;
  await poll();
  await poll();
  assert.equal(calls.filter(c => c[1] === "agent" && c[2] === "list").length, agentCallsBefore, "agent list must hit TTL cache");
  assert.equal(calls.filter(c => c[1] === "issue" && c[2] === "get" && c[3] === "iss-1").length, issue1CallsBefore, "issue get must hit TTL cache");
  assert.equal(bar.rows.length, 3);
  assert.equal(unreadCount(bar.rows), 2);
  assert.equal(events.length, 1);
  assert.ok(events[0].title.includes("B-5"));
  assert.equal(calls.filter(c => c[0] === "curl").length, 1);
  assert.ok(calls.some(c => c.includes("-open") && c.includes("https://example.test/second/issues/B-5")));

  const restarted = new Inbox();
  restarted.poll(cx); await task;
  assert.equal(events.length, 1);
  bar.render(); button();
  assert.equal(lastOverlay.width, POPUP_SIZE.width);
  assert.equal(lastOverlay.height, overlayHeight({ ready: true, rows: bar.rows, remotes: bar.remotes }));
  assert.ok(lastOverlay.height >= popupHeight({ panel: "info" }));
  assert.ok(popup.syncedAt > 0);
  assert.equal(popup.panel, "inbox");
  assert.equal(popup.project, "all");

  const panel = new Inbox();
  panel.init({}, cx);
  panel.render();
  panel.selectedProject = "bi";
  panel.render();
  panel.selectedProject = "all";
  panel.panel = "info";
  panel.render();
  panel.panel = "inbox";

  // Read keeps item in list with read: true; Archive removes it
  const target = panel.rows.find(x => x.id === "new");
  const beforeRead = calls.length;
  panel.change(target, "read", cx);
  assert.ok(panel.pendingKeys.has(actionKey(target)));
  panel.change(target, "read", cx);
  await task;
  assert.equal(panel.pendingKeys.has(actionKey(target)), false);
  assert.equal(calls.slice(beforeRead).filter(c => c[2] === "read" && c[3] === target.id && c[5] === target.workspace).length, 1);
  assert.equal(panel.rows.find(x => x.id === "new").read, true);
  assert.equal(panel.rows.length, 3);

  panel.change(target, "archive", cx);
  await task;
  assert.equal(panel.rows.some(x => x.id === "new"), false);
  assert.equal(panel.rows.length, 2);
  assert.equal(calls.filter(c => c[0] === "multica-inbox.refresh").length, 2);

  // Remote snapshot preserves read field (defaults false for legacy snapshots)
  const item = { ...bar.rows[0], id: "foreign", avatar: "https://example.test/api/avatars/a/b.webp", read: true, url: "file:///tmp/no" };
  remote = [item];
  await bar.syncRemote(cx);
  assert.equal(bar.remotes[0].rows[0].url, "");
  assert.equal(bar.remotes[0].rows[0].read, true);
  assert.equal(bar.remotes[0].rows[0].avatar, "https://example.test/api/avatars/a/b.webp");
  assert.ok(Number.isFinite(bar.remotes[0].at));
  assert.equal(bar.remotes[0].rows[0].project, "H5");
  assert.equal(bar.remotes[0].rows[0].status, "done");
  assert.equal(typeof bar.remotes[0].rows[0].time, "string");
  const itemNoTime = { id: "legacy", workspace: "a", title: "t", body: "b", slug: "legacy-ws", url: "https://example.test/i" };
  const legacyRow = env.remoteRows(JSON.stringify({ version: 1, at: Date.now(), rows: [itemNoTime] }), "elo", Date.now())[0];
  assert.equal(legacyRow.time, "");
  assert.equal(legacyRow.kind, "");
  assert.equal(legacyRow.project, "legacy-ws");
  assert.equal(legacyRow.status, "");
  assert.equal(legacyRow.read, false);
  assert.equal(legacyRow.avatar, "");

  const before = calls.length;
  panel.change(bar.remotes[0].rows[0], "read", cx);
  panel.change(bar.remotes[0].rows[0], "archive", cx);
  assert.equal(calls.length, before);
  assert.equal(events.length, 1);
  assert.ok(!published.rows.some(n => n.id === "foreign"));
  bar.options.notifyRemote = true;
  await bar.syncRemote(cx);
  assert.equal(events.length, 1);
  remote.push({ ...item, id: "more-read", read: true });
  await bar.syncRemote(cx);
  assert.equal(events.length, 1, "read remote item must not trigger notification");
  remote.push({ ...item, id: "more-unread", read: false });
  await bar.syncRemote(cx);
  await bar.syncRemote(cx);
  assert.equal(events.length, 2);
  assert.ok(events[1].title.startsWith("[elo]"));
  assert.equal(calls.filter(c => c[0] === "curl").length, 1);

  fail = true;
  await poll();
  assert.equal(bar.ready, false);
  assert.equal(bar.error, "unsigned");
  popup = {};
  bar.render(); button();
  assert.equal(popup.rows.length, 0);
  assert.equal(popup.remotes.length, 1);
  assert.equal(popup.error, "unsigned");
  assert.equal(published, null);
  assert.equal(env.remoteRows(JSON.stringify({ version: 1, at: 1, rows: remote }), "elo", 100000), null);

  // Incremental pagination tests (INITIAL_VISIBLE, LOAD_STEP, remaining, shouldLoadMore)
  assert.equal(INITIAL_VISIBLE, 8);
  assert.ok(LOAD_STEP >= 8);
  const bulk = Array.from({ length: 25 }, (_, i) => ({
    id: `m${i}`, workspace: "a", issue: `ISS-${i}`, project: "BI", read: false,
    status: "in_progress", time: new Date(Date.UTC(2027, 0, 1, 0, i)).toISOString(),
  }));
  const p1 = slicePage(bulk, INITIAL_VISIBLE);
  assert.equal(p1.visible.length, INITIAL_VISIBLE);
  assert.equal(p1.remaining, 25 - INITIAL_VISIBLE);
  assert.equal(p1.total, 25);
  const p2 = slicePage(bulk, INITIAL_VISIBLE + LOAD_STEP);
  assert.equal(p2.visible.length, INITIAL_VISIBLE + LOAD_STEP);
  assert.equal(p2.remaining, 25 - INITIAL_VISIBLE - LOAD_STEP);
  assert.equal(shouldLoadMore({ offsetY: 0, viewportHeight: 340, contentHeight: 0, remaining: 5 }), false);
  assert.equal(shouldLoadMore({ offsetY: 0, viewportHeight: 340, contentHeight: 600, remaining: 0 }), false);
  assert.equal(shouldLoadMore({ offsetY: 100, viewportHeight: 340, contentHeight: 600, remaining: 5 }), false);
  assert.equal(shouldLoadMore({ offsetY: 170, viewportHeight: 340, contentHeight: 600, remaining: 5 }), true);

  // Auto-collapse: same-issue grouping
  const grouped = groupByIssue([
    { id: "1", workspace: "a", issue: "BUG-1", read: true, status: "in_progress", time: "2027-01-01T08:00:00Z" },
    { id: "2", workspace: "a", issue: "BUG-1", read: false, status: "in_progress", time: "2027-01-01T10:00:00Z" },
    { id: "3", workspace: "a", issue: "BUG-1", read: true, status: "in_progress", time: "2027-01-01T09:00:00Z" },
    { id: "4", workspace: "a", issue: "", read: false, time: "2027-01-01T07:00:00Z" },
    { id: "5", workspace: "a", issue: "", read: false, time: "2027-01-01T06:00:00Z" },
  ]);
  assert.equal(grouped.length, 3, "same-issue items merge; empty-issue items stay separate");
  assert.equal(grouped[0].primary.id, "2");
  assert.equal(grouped[0].extras.map(x => x.id).join(","), "3,1");
  assert.equal(grouped[0].count, 3);
  assert.equal(grouped[0].unread, true);
  assert.equal(grouped[1].extras.length, 0);
  assert.equal(grouped[2].extras.length, 0);

  // Auto-collapse: unread + read split
  const mixedPlan = planInboxSections([
    { id: "u1", workspace: "a", issue: "A-1", read: false, status: "in_progress", time: "2027-01-01T10:00:00Z" },
    { id: "r1", workspace: "a", issue: "A-2", read: true, status: "in_progress", time: "2027-01-01T09:00:00Z" },
    { id: "r2", workspace: "a", issue: "A-3", read: true, status: "done", time: "2027-01-01T08:00:00Z" },
  ]);
  assert.equal(mixedPlan.primary.length, 1);
  assert.equal(mixedPlan.collapsed.length, 2);
  assert.equal(mixedPlan.collapseKind, "read");
  assert.equal(mixedPlan.collapseLabel, "Read");
  const pagedCollapsed = paginateInbox(mixedPlan, { limit: 2, collapsedExpanded: false });
  assert.equal(pagedCollapsed.primaryVisible.length, 1);
  assert.equal(pagedCollapsed.collapsedVisible.length, 0);
  assert.equal(pagedCollapsed.remaining, 0);
  const pagedExpanded = paginateInbox(mixedPlan, { limit: 2, collapsedExpanded: true });
  assert.equal(pagedExpanded.primaryVisible.length, 1);
  assert.equal(pagedExpanded.collapsedVisible.length, 1);
  assert.equal(pagedExpanded.remaining, 1);

  // Auto-collapse: all-read active + completed split
  const allReadMixed = planInboxSections([
    { id: "a1", workspace: "a", issue: "A-1", read: true, status: "in_progress", time: "2027-01-01T10:00:00Z" },
    { id: "c1", workspace: "a", issue: "A-2", read: true, status: "done", time: "2027-01-01T09:00:00Z" },
    { id: "c2", workspace: "a", issue: "A-3", read: true, status: "cancelled", time: "2027-01-01T08:00:00Z" },
  ]);
  assert.equal(allReadMixed.primary.length, 1);
  assert.equal(allReadMixed.collapsed.length, 2);
  assert.equal(allReadMixed.collapseKind, "completed");
  assert.equal(allReadMixed.collapseLabel, "Completed");

  // Auto-collapse: homogeneous fallback (all completed OR all without status)
  const allDone = planInboxSections([
    { id: "d1", workspace: "a", issue: "A-1", read: true, status: "done", time: "2027-01-01T10:00:00Z" },
    { id: "d2", workspace: "a", issue: "A-2", read: true, status: "cancelled", time: "2027-01-01T09:00:00Z" },
  ]);
  assert.equal(allDone.primary.length, 2);
  assert.equal(allDone.collapsed.length, 0);
  assert.equal(allDone.collapseKind, null);
  const allNoStatus = planInboxSections([
    { id: "n1", workspace: "a", issue: "A-1", read: true, status: "", time: "2027-01-01T10:00:00Z" },
    { id: "n2", workspace: "a", issue: "A-2", read: true, status: "", time: "2027-01-01T09:00:00Z" },
  ]);
  assert.equal(allNoStatus.primary.length, 2);
  assert.equal(allNoStatus.collapsed.length, 0);

  // Bounded height with many rows and viewportHeight cap
  const chrome = POPUP_SIZE.pad * 2 + POPUP_SIZE.head + POPUP_SIZE.foot + POPUP_SIZE.gap * 2;
  const hBulk = popupHeight({ ready: true, rows: bulk, remotes: [] });
  assert.ok(hBulk <= chrome + POPUP_SIZE.maxBody, `bulk height must stay bounded: ${hBulk}`);
  const hSmallVp = popupHeight({ ready: true, rows: bulk, remotes: [], viewportHeight: 360 });
  assert.ok(hSmallVp <= 360 - 64, `small viewport cap failed: ${hSmallVp}`);
  const hTinyVp = overlayHeight({ ready: true, rows: bulk, remotes: [], viewportHeight: 260 });
  assert.ok(hTinyVp <= 240, `tiny viewport floor cap failed: ${hTinyVp}`);

  // Interactive scroll-to-load trigger on popup view
  popup = { view: "popup", ready: true, rows: bulk, remotes: [], panel: "inbox", project: "all" };
  const scrollPanel = new Inbox();
  scrollPanel.init({}, cx);
  assert.equal(scrollPanel.visibleLimit, INITIAL_VISIBLE);
  lastScrollHandler = null;
  scrollPanel.render(cx);
  assert.equal(typeof lastScrollHandler, "function");
  scrollPanel.scroll._content = { width: 368, height: 500 };
  scrollPanel.scroll._viewport = { width: 368, height: 340 };
  scrollPanel.scroll._offset = { x: 0, y: 120 };
  lastScrollHandler({}, cx);
  assert.equal(scrollPanel.visibleLimit, INITIAL_VISIBLE + LOAD_STEP, "scroll near bottom must load next batch");

  // Schema & UI structure checks
  const schema = JSON.parse(read("mod.schema.json"));
  assert.ok(schema.$schema && schema.title && schema.description);
  assert.ok(schema.properties.settings.properties.desktop.description.includes("Herdr Notifier.app"));
  const mainSrc = read("main.js");
  const shellBlock = mainSrc.slice(mainSrc.indexOf("shell(t, height)"), mainSrc.indexOf("renderProjectTabs("));
  assert.ok(!shellBlock.includes(".border(") && !shellBlock.includes(".rounded(") && !shellBlock.includes(".shadow_lg()"), "shell must not duplicate overlay border/radius/shadow");
  assert.ok(mainSrc.includes('id("messages").absolute().inset_0()'), "messages list must use absolute scroll container");
  assert.ok(mainSrc.includes('Scrollbar.vertical("messages").absolute().inset_0()'), "messages list must pair with Scrollbar.vertical");
  assert.ok(mainSrc.includes('id("inbox-info-list").absolute().inset_0()'), "info list must use absolute scroll container");
  assert.ok(mainSrc.includes('Scrollbar.vertical("inbox-info-list").absolute().inset_0()'), "info list must pair with Scrollbar.vertical");
  assert.ok(!mainSrc.includes("overflow_y_scrollbar"), "must replace overflow_y_scrollbar with overflow_y_scroll + Scrollbar.vertical");
  assert.ok(mainSrc.includes("overflow_x_scroll()"), "project tabs must stay single-line horizontally scrollable");
  assert.ok(!mainSrc.includes("Local inbox unavailable"), "must not show local error banner");
  assert.ok(!mainSrc.includes("Unavailable"), "must not show Unavailable text");
  assert.ok(!mainSrc.includes("Checking Multica inbox"), "must not show Checking prompt");
  assert.ok(!mainSrc.includes("Boolean(this.error)"), "bar button must not show error dot");
  assert.ok(mainSrc.includes('.when(!isRead, el => el.child(quietAction("read-" + key'), "Read button must only show on unread items");
  assert.equal(popupHeight({ ready: false, error: "unsigned", rows: [], remotes: [] }), popupHeight({ ready: true, rows: [], remotes: [] }));
  assert.ok(mainSrc.includes("image(localPath)"), "must use gpui-kit image()");
  assert.ok(mainSrc.includes("this.avatarFiles.set(url, relPath)"), "avatarFiles must store relative path for image()");
  assert.ok(mainSrc.includes('"sips", ["-s", "format", "png", "-Z", "64"'), "must convert avatar to 64x64 PNG via sips");
  assert.ok(!mainSrc.includes("img("), "must not call undefined img()");
  console.log("Multica Inbox checks passed");
})().catch(e => { console.error(e); process.exitCode = 1; });
