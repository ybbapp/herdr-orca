import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, Scrollbar } from "gpui-base";
import { checking, exec, home, machines, appHome, writeTextFile, readTextFile, props, window, theme, notify, openOverlay, closeOverlay, shared, setShared, settings, nextCommand, run } from "herdr";
import { INITIAL_VISIBLE, LOAD_STEP, AGENT_CACHE_TTL, ISSUE_CACHE_TTL, AVATAR_RETRY_COOLDOWN, ACTIVE_ISSUE_LIMIT, POPUP_SIZE, appInboxUrl, avatarInitial, parseAvatar, avatarCacheRelPath, avatarCacheFile, agentAvatarMap, normalizeStatus, workspaces, messages, diff, payload, remoteSnapshot, mergedEntries, projectTabs, filterByProject, unreadCount, planInboxSections, paginateInbox, shouldLoadMore, relativeTime, syncedAgo, channelSummary, formatError, suppressionKey, pruneSuppressed, applySuppression, popupHeight, actionKey } from "./inbox.js";

const KEY_BOTTOM_POPUP = "orca.bottom-popup";
const KEY_SUPPRESSED = "multica-inbox.suppressed";
const STORAGE_SUPPRESSED = "multica-inbox.suppressed:v1";

const invoke = (bin, args) => exec(bin, args, { timeout: 10000 });
async function json(bin, args) {
  const r = await invoke(bin, [...args, "--output", "json"]);
  if (r.code !== 0) {
    const detail = (r.stderr || r.stdout || "").trim();
    throw Error(detail ? detail.split(/\r?\n/)[0] : "Multica CLI unavailable");
  }
  return JSON.parse(r.stdout);
}
async function find(name, paths) {
  for (const path of paths) {
    if ((await invoke("test", ["-x", path]).catch(() => null))?.code === 0) return path;
  }
  return name;
}
const brew = name => ["/opt/homebrew/bin/" + name, "/usr/local/bin/" + name];

async function options() {
  const config = await readTextFile(home() + "/.config/herdr-app/multica-inbox.json").catch(() => null);
  const manifest = await readTextFile(appHome() + "/mods/multica-inbox/mod.json");
  return { ...JSON.parse(config || "{}"), ...JSON.parse(manifest || "{}").settings };
}
const cli = config => config.bin || find("multica", [...brew("multica"), home() + "/.local/bin/multica"]);

async function forward(hook, n) {
  if (!hook?.url || !/^https:\/\//i.test(hook.url)) return;
  const args = ["-fsS", "--max-time", "8", "--output", "/dev/null"];
  if (hook.format === "ntfy") {
    if (n.url) args.push("-H", "Click: " + n.url);
    args.push("--data-raw", [n.title, n.body].filter(Boolean).join("\n"));
  } else {
    args.push("-H", "Content-Type: application/json", "--data-raw", JSON.stringify(payload(hook.format, n)));
  }
  const r = await invoke("curl", [...args, "--", hook.url]);
  if (r.code) throw Error("Webhook delivery failed");
}

const snapshot = "/data/multica-inbox.json";
async function publish(rows) {
  const file = appHome() + snapshot;
  const old = await readTextFile(file);
  if (rows === null && (!old || old === "null")) return;
  await writeTextFile(file, JSON.stringify(rows && { version: 1, at: Date.now(), rows }), old);
}

const icon = (size = 13) => svg("mods/multica-inbox/inbox.svg").size(size).flex_none();

function statusColor(status, t) {
  if (status === "in_review" || status === "in_progress") return t.ansi3 ?? t.accent;
  if (status === "done") return t.ansi2 ?? t.ansi4 ?? t.foreground;
  if (status === "todo" || status === "backlog" || status === "cancelled") return t.dim;
  return null;
}

function statusLabel(status) {
  if (status === "in_review") return "In review";
  if (status === "in_progress") return "In progress";
  if (status === "done") return "Done";
  if (status === "todo") return "Todo";
  if (status === "backlog") return "Backlog";
  if (status === "cancelled") return "Cancelled";
  return "";
}

export default class Inbox extends View {
  init(_, cx) {
    const p = props() ?? {};
    this.popup = p.view === "popup" || p.view === "dialog" || Boolean(p.overlay);
    this.panel = p.panel || "inbox"; // "inbox" | "info"
    this.selectedProject = p.project || "all";
    this.rows = p.rows || [];
    this.remotes = p.remotes || [];
    this.ready = Boolean(p.ready);
    this.loading = Boolean(p.loading);
    this.error = p.error || null;
    this.syncedAt = p.syncedAt || 0;
    this.checkedAt = p.checkedAt || 0;
    this.app = p.app || "";
    this.options = p.options || null;
    this.viewportHeight = p.viewportHeight || 0;
    this.width = 0;
    this.visibleLimit = INITIAL_VISIBLE;
    this.expandedIssues = new Set();
    this.collapsedExpanded = false;
    this.scroll = checking() ? null : ScrollHandle.new();
    this.infoScroll = checking() ? null : ScrollHandle.new();
    this.pendingKeys = new Set();
    this.homes = new Map();
    this.history = new Map();
    this.agentCache = new Map();
    this.issueCache = new Map();
    this.issueInflight = new Set();
    this.avatarFiles = new Map(p.avatarFiles ? Object.entries(p.avatarFiles) : []);
    this.avatarInflight = new Set();
    this.avatarFailedAt = new Map();
    if (this.popup || checking()) return;
    this.loading = true;
    this.poll(cx);
    cx.timer.every(20000, cx => this.poll(cx));
    cx.spawn(async cx => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "refresh") this.poll(cx);
        else if (cmd === "open") this.open();
        else if (cmd === "cycle-panel") this.cyclePanel();
      }
    });
  }

  close() {
    try { this.scroll?.release?.(); } catch {}
    try { this.infoScroll?.release?.(); } catch {}
    this.scroll = null;
    this.infoScroll = null;
    if (!this.popup) return;
    const myOverlay = props()?.overlay;
    const cur = shared(KEY_BOTTOM_POPUP);
    if (cur?.overlayId && myOverlay && cur.overlayId === myOverlay) {
      setShared(KEY_BOTTOM_POPUP, { ...cur, active: null, overlayId: null });
    }
  }

  loadSuppressed() {
    const s = shared(KEY_SUPPRESSED);
    if (s && typeof s === "object" && !Array.isArray(s)) return s;
    let parsed = {};
    try {
      const raw = localStorage.getItem(STORAGE_SUPPRESSED);
      if (raw) {
        const obj = JSON.parse(raw);
        if (obj && typeof obj === "object" && !Array.isArray(obj)) parsed = obj;
      }
    } catch {}
    setShared(KEY_SUPPRESSED, parsed);
    return parsed;
  }

  saveSuppressed(map) {
    const clean = map && typeof map === "object" && !Array.isArray(map) ? map : {};
    try { localStorage.setItem(STORAGE_SUPPRESSED, JSON.stringify(clean)); } catch {}
    setShared(KEY_SUPPRESSED, clean);
    return clean;
  }

  suppressNotification(n, cx) {
    if (!n || !n.id) return;
    const key = suppressionKey(n);
    const cur = this.loadSuppressed();
    if (Object.prototype.hasOwnProperty.call(cur, key)) return;
    this.saveSuppressed({ ...cur, [key]: Date.now() });
    cx?.notify?.();
  }

  clearSuppressed(cx) {
    this.saveSuppressed({});
    cx?.notify?.();
  }

  reconcileSuppressed() {
    if (!this.ready && !this.remotes.length) return;
    const cur = this.loadSuppressed();
    if (!Object.keys(cur).length) return;
    const rawEntries = mergedEntries(this.ready, this.rows, this.remotes, this.syncedAt);
    const next = pruneSuppressed(cur, rawEntries, Date.now());
    if (JSON.stringify(next) !== JSON.stringify(cur)) {
      this.saveSuppressed(next);
    }
  }

  cyclePanel() {
    const cur = shared(KEY_BOTTOM_POPUP) ?? {};
    if (!cur.active) {
      if (cur.overlayId) closeOverlay(cur.overlayId);
      setShared(KEY_BOTTOM_POPUP, { ...cur, active: "usage", last: "usage", overlayId: null });
      run("usage-limits.open", {});
      return;
    }
    if (cur.active === "usage") {
      if (cur.overlayId) closeOverlay(cur.overlayId);
      this.open();
      return;
    }
    if (cur.overlayId) closeOverlay(cur.overlayId);
    setShared(KEY_BOTTOM_POPUP, { ...cur, active: null, overlayId: null });
  }

  async syncRemote(cx) {
    if (this.syncing || this.options?.showRemote === false) return;
    this.syncing = true;
    try {
      const hosts = machines().filter(m => m.name && m.online !== false && m.layout !== "unavailable")
        .map(m => m.name).sort();
      const groups = await Promise.all(hosts.map(async host => {
        try {
          if (!this.homes.has(host)) {
            const r = await exec("sh", ["-c", 'printf %s "${HERDR_APP_HOME:-$HOME/.config/herdr-app}"'], { on: host, timeout: 3000 });
            if (r.code || !r.stdout.startsWith("/")) return;
            this.homes.set(host, r.stdout.trim());
          }
          const raw = await readTextFile(this.homes.get(host) + snapshot, { on: host });
          const snap = remoteSnapshot(raw, host, Date.now());
          if (!snap) return;
          const result = diff(this.history.get(host), snap.rows);
          this.history.set(host, result.ids);
          if (this.options?.notifyRemote === true) for (const n of result.fresh) this.deliver(n);
          return snap;
        } catch { return; }
      }));
      this.remotes = groups.filter(Boolean);
      this.reconcileSuppressed();
      cx.notify();
    } finally { this.syncing = false; }
  }

  async setup() {
    this.bin = await cli(this.options);
    this.app = this.options.appUrl || "";
    if (!this.app) {
      const raw = await readTextFile(home() + "/.multica/config.json").catch(() => null);
      if (raw) this.app = JSON.parse(raw).app_url || "";
    }
    if (window()?.platform === "macos" && this.options.desktop !== false)
      this.notifier = await find("terminal-notifier", [
        home() + "/Applications/Herdr Notifier.app/Contents/MacOS/terminal-notifier", ...brew("terminal-notifier")]);
  }

  async getAgentMap(workspaceId) {
    this.agentCache ??= new Map();
    const nowMs = Date.now();
    const cached = this.agentCache.get(workspaceId);
    if (cached && nowMs - cached.at < AGENT_CACHE_TTL) return cached.map;
    try {
      const list = await json(this.bin, ["agent", "list", "--workspace-id", workspaceId]);
      const map = agentAvatarMap(list);
      this.agentCache.set(workspaceId, { at: nowMs, map });
      return map;
    } catch {
      return cached?.map || {};
    }
  }

  async getIssueStatuses(workspaceId, rawRows) {
    this.issueCache ??= new Map();
    const nowMs = Date.now();
    const recent = [...rawRows].sort((a, b) => (b.created_at || "").localeCompare(a.created_at || ""));
    const ids = [];
    const seen = new Set();
    for (const r of recent) {
      const id = r?.issue_id;
      if (typeof id === "string" && /^[\w-]+$/.test(id) && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
        if (ids.length >= ACTIVE_ISSUE_LIMIT) break;
      }
    }
    const out = {};
    const toFetch = [];
    for (const id of ids) {
      const cached = this.issueCache.get(id);
      if (cached && nowMs - cached.at < ISSUE_CACHE_TTL) {
        if (cached.status) out[id] = cached.status;
      } else {
        if (cached?.status) out[id] = cached.status;
        toFetch.push(id);
      }
    }
    for (let i = 0; i < toFetch.length; i += 3) {
      await Promise.all(toFetch.slice(i, i + 3).map(async id => {
        try {
          const issue = await json(this.bin, ["issue", "get", id, "--workspace-id", workspaceId]);
          const status = typeof issue?.status === "string" ? issue.status : "";
          this.issueCache.set(id, { at: Date.now(), status });
          if (status) out[id] = status;
        } catch {
          this.issueCache.set(id, { at: Date.now(), status: this.issueCache.get(id)?.status || "" });
        }
      }));
    }
    return out;
  }

  ensureIssueStatuses(visibleRows, cx) {
    if (checking() || !cx || !Array.isArray(visibleRows) || !visibleRows.length) return;
    this.issueCache ??= new Map();
    this.issueInflight ??= new Set();
    const nowMs = Date.now();
    const targets = [];
    const seen = new Set();
    for (const n of visibleRows) {
      if (!n || n.host || n.status) continue;
      const id = n.issueId;
      const ws = n.workspace;
      if (typeof id !== "string" || !/^[\w-]+$/.test(id) || typeof ws !== "string" || !/^[\w-]+$/.test(ws)) continue;
      if (seen.has(id) || this.issueInflight.has(id)) continue;
      const cached = this.issueCache.get(id);
      if (cached && nowMs - cached.at < ISSUE_CACHE_TTL) continue;
      seen.add(id);
      targets.push({ id, workspace: ws });
      if (targets.length >= 6) break;
    }
    if (!targets.length) return;
    for (const t of targets) this.issueInflight.add(t.id);
    cx.spawn(async cx => {
      try {
        if (!this.bin) this.bin = await cli(this.options || await options());
        const resolved = new Map();
        for (let i = 0; i < targets.length; i += 3) {
          await Promise.all(targets.slice(i, i + 3).map(async ({ id, workspace }) => {
            try {
              const issue = await json(this.bin, ["issue", "get", id, "--workspace-id", workspace]);
              const status = normalizeStatus(issue?.status || "");
              this.issueCache.set(id, { at: Date.now(), status });
              if (status) resolved.set(id, status);
            } catch {
              this.issueCache.set(id, { at: Date.now(), status: this.issueCache.get(id)?.status || "" });
            }
          }));
        }
        if (resolved.size > 0) {
          this.rows = this.rows.map(r => (r.issueId && resolved.has(r.issueId) ? { ...r, status: resolved.get(r.issueId) } : r));
          cx.notify();
        }
      } catch {
        // ignore transient CLI errors on background status catch-up
      } finally {
        for (const t of targets) this.issueInflight.delete(t.id);
      }
    });
  }

  ensureAvatar(url, cx) {
    this.avatarFiles ??= new Map();
    this.avatarInflight ??= new Set();
    this.avatarFailedAt ??= new Map();
    const known = this.avatarFiles.get(url);
    if (known) return known;
    if (checking() || this.avatarInflight.has(url)) return null;
    const failedAt = this.avatarFailedAt.get(url) || 0;
    if (Date.now() - failedAt < AVATAR_RETRY_COOLDOWN) return null;
    const relPath = avatarCacheRelPath(url);
    const cacheDir = appHome().replace(/\/+$/, "") + "/cache/multica-inbox/avatars";
    const dest = avatarCacheFile(url, cacheDir);
    this.avatarInflight.add(url);
    cx.spawn(async cx => {
      try {
        const exists = await invoke("test", ["-s", dest]).catch(() => null);
        if (exists?.code === 0) {
          this.avatarFiles.set(url, relPath);
          cx.notify();
          return;
        }
        await invoke("mkdir", ["-p", cacheDir]).catch(() => null);
        const tmp = dest + ".tmp-" + Date.now();
        const r = await invoke("curl", ["-fsSL", "--max-time", "8", "-o", tmp, "--", url]);
        if (r?.code === 0) {
          const conv = await invoke("sips", ["-s", "format", "png", "-Z", "64", tmp, "--out", dest]).catch(() => null);
          if (conv?.code === 0) {
            await invoke("rm", ["-f", tmp]).catch(() => null);
            this.avatarFiles.set(url, relPath);
            cx.notify();
            return;
          }
          const mv = await invoke("mv", [tmp, dest]).catch(() => null);
          if (mv?.code === 0) {
            this.avatarFiles.set(url, relPath);
            cx.notify();
            return;
          }
        }
        await invoke("rm", ["-f", tmp]).catch(() => null);
        this.avatarFailedAt.set(url, Date.now());
      } catch {
        this.avatarFailedAt.set(url, Date.now());
      } finally {
        this.avatarInflight.delete(url);
      }
    });
    return null;
  }

  poll(cx) {
    if (this.busy) { this.again = true; return; }
    this.busy = true;
    this.checkedAt = Date.now();
    if (!this.ready && !this.error) this.loading = true;
    cx.spawn(async cx => {
      try {
        this.options ??= await options();
        this.syncRemote(cx).catch(() => {});
        if (!this.bin) await this.setup();
        const count = await json(this.bin, ["inbox", "count"]);
        if (!this.list || Date.now() >= this.expire) {
          this.list = await json(this.bin, ["workspace", "list"]).catch(() => []);
          this.expire = Date.now() + 300000;
        }
        const rows = [], fresh = [];
        let ok = false;
        let lastErr = null;
        for (const w of workspaces(count, this.list)) {
          try {
            const raw = await json(this.bin, ["inbox", "list", "--workspace-id", w.id]);
            const [agentsById, statusByIssueId] = await Promise.all([
              this.getAgentMap(w.id),
              this.getIssueStatuses(w.id, raw),
            ]);
            const items = messages(raw, w, this.app, { agentsById, statusByIssueId });
            const key = "seen:" + this.app + ":" + w.id;
            const prev = localStorage.getItem(key);
            const result = diff(prev ? JSON.parse(prev) : null, items);
            const saved = JSON.stringify(result.ids);
            if (saved !== prev) localStorage.setItem(key, saved);
            fresh.push(...result.fresh);
            rows.push(...items);
            ok = true;
          } catch (e) {
            lastErr = e;
            rows.push(...this.rows.filter(n => n.workspace === w.id));
          }
        }
        this.ready = ok;
        if (ok) {
          this.syncedAt = Date.now();
          this.error = null;
        } else {
          this.error = formatError(lastErr || "No workspace data returned.");
        }
        this.rows = rows.sort((a, b) => (b.time || "").localeCompare(a.time || ""));
        this.reconcileSuppressed();
        for (const n of fresh) this.deliver(n);
      } catch (e) {
        this.ready = false;
        this.list = null;
        this.error = formatError(e);
      } finally {
        this.loading = false;
        await publish(this.ready && this.options?.shareInbox !== false ? this.rows : null).catch(() => {});
        this.busy = false;
        cx.notify();
        if (this.again) { this.again = false; this.poll(cx); }
      }
    });
  }

  deliver(n) {
    if (Object.prototype.hasOwnProperty.call(this.loadSuppressed(), suppressionKey(n))) return;
    if (n.host) {
      if (this.options.notifyRemote !== true) return;
      n = { ...n, title: "[" + n.host + "] " + n.title };
    }
    if (this.options.toast !== false) notify({ title: n.title, body: n.body || n.slug, level: "info" });
    if (this.notifier && this.options.desktop !== false) {
      const args = ["-title", n.title, "-message", n.body || n.slug || "Multica", "-group", "multica-" + (n.host || "local") + "-" + n.id];
      if (n.url) args.push("-open", n.url);
      invoke(this.notifier, args).catch(() => {});
    }
    if (!n.host) forward(this.options.webhook, n).catch(() => console.warn("Multica webhook delivery failed"));
  }

  change(n, action, cx) {
    if (n.host || !/^[\w-]+$/.test(n.id) || !/^[\w-]+$/.test(n.workspace)) return;
    const key = actionKey(n);
    if (!this.pendingKeys) this.pendingKeys = new Set();
    if (this.pendingKeys.has(key)) return;
    this.pendingKeys.add(key);
    this.pending = true;
    cx.notify();
    cx.spawn(async cx => {
      try {
        const r = await invoke(await cli(await options()), ["inbox", action, n.id, "--workspace-id", n.workspace]);
        if (r.code) throw Error();
        const matches = x => x.workspace === n.workspace && (n.issue ? n.issue === x.issue : x.id === n.id);
        this.rows = action === "read"
          ? this.rows.map(x => matches(x) ? { ...x, read: true } : x)
          : this.rows.filter(x => !matches(x));
        run("multica-inbox.refresh", {});
      } catch {
        notify({ title: "Multica", body: "Could not " + action + " notification", level: "warning" });
      } finally {
        this.pendingKeys.delete(key);
        this.pending = this.pendingKeys.size > 0;
        cx.notify();
      }
    });
  }

  open() {
    const cur = shared(KEY_BOTTOM_POPUP);
    if (cur?.overlayId) closeOverlay(cur.overlayId);
    const v = this.viewport ?? globalThis.window?.viewport_size?.();
    const viewportHeight = v?.height ?? 800;
    const suppressed = this.loadSuppressed();
    const state = {
      ready: this.ready,
      loading: this.loading,
      error: this.error,
      rows: this.ready ? this.rows : [],
      remotes: this.remotes,
      syncedAt: this.syncedAt,
      checkedAt: this.checkedAt,
      app: this.app,
      options: this.options || {},
      panel: "inbox",
      project: "all",
      viewportHeight: v?.height || 0,
      avatarFiles: Object.fromEntries(this.avatarFiles || new Map()),
    };
    const height = popupHeight({ ...state, suppressed });
    const zoom = settings()?.zoom ?? 1;
    const b = this.anchor;
    const at = {
      x: 8,
      y: Math.max(8, (b?.y ?? Math.max(8, viewportHeight - 28)) - height * zoom - 6),
    };
    const id = openOverlay({
      mod: "multica-inbox",
      kind: "popup",
      at,
      width: POPUP_SIZE.width,
      height,
      props: { view: "popup", height, ...state },
    });
    setShared(KEY_BOTTOM_POPUP, { active: "inbox", last: "inbox", overlayId: id ?? null });
  }

  toggleDialog() {
    const cur = shared(KEY_BOTTOM_POPUP);
    if (cur?.active === "inbox" && cur?.overlayId) {
      closeOverlay(cur.overlayId);
      setShared(KEY_BOTTOM_POPUP, { ...cur, active: null, overlayId: null });
      return;
    }
    this.open();
  }

  render(cx) {
    const t = theme();
    if (this.popup) return this.renderPopup(t, cx);
    this.viewport = globalThis.window?.viewport_size?.();
    const hasData = this.ready || this.remotes.length > 0;
    const rawEntries = mergedEntries(this.ready, this.rows, this.remotes, this.syncedAt);
    const { visible } = applySuppression(rawEntries, this.loadSuppressed());
    const count = unreadCount(visible);
    const countLabel = count > 99 ? "99+" : String(count);
    const syncAt = this.ready ? (this.syncedAt || this.remotes[0]?.at || 0) : (this.remotes[0]?.at || 0);
    const age = syncedAgo(syncAt, Date.now());
    const tip = hasData
      ? `Multica Inbox · ${count} unread${age ? ` · synced ${age}` : ""}`
      : "Multica Inbox";
    const fg = !hasData ? t.dim : (count > 0 ? t.foreground : t.muted);

    return h_flex().size_full().items_center().justify_center().bg(t.chrome).border_t(1).border_color(t.border)
      .child(h_flex().id("inbox").h(20).px(7).gap(5).items_center().rounded(5)
        .text_size(11.5).text_color(fg)
        .cursor_pointer().hover(s => s.bg(t.hover))
        .tooltip(tip)
        .on_mouse_move(e => { this.anchor = e.bounds; if (e.bounds?.width) this.width = e.bounds.width; })
        .on_mouse_down("left", e => { this.anchor = e.bounds ?? this.anchor; if (e.bounds?.width) this.width = e.bounds.width; })
        .on_click(() => this.toggleDialog())
        .child(icon(13).text_color(fg))
        .when(hasData && count > 0, el => el.child(div().size(5).rounded(3).bg(t.accent).flex_none()))
        .when(hasData, el => el.child(div().flex_none().when(count > 0, d => d.font_medium()).child(countLabel))));
  }

  iconButton(id, svgPath, label, onClick, t) {
    return div().id(id).size(22).rounded(5).flex().items_center().justify_center()
      .cursor_pointer().hover(s => s.bg(t.hover)).tooltip(label)
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(svg(svgPath).size(13).text_color(t.muted));
  }

  // No inner border/radius/shadow here: Herdr's overlay shell already renders them.
  shell(t, height) {
    return v_flex().id("multica-inbox-popup").w_full().h(height)
      .p(POPUP_SIZE.pad).gap(POPUP_SIZE.gap)
      .bg(t.popover)
      .text_color(t.foreground).text_size(12).overflow_hidden();
  }

  renderProjectTabs(tabs, activeKey, t) {
    return h_flex().id("inbox-project-tabs").h(POPUP_SIZE.tabs).flex_none().gap(4).items_center().overflow_x_scroll()
      .children(tabs.map(tab => {
        const active = tab.key === activeKey;
        const label = tab.unread > 0 ? `${tab.label} (${tab.unread})` : tab.label;
        return h_flex().id(`project-tab-${tab.key}`).h(20).px(7).gap(4).flex_none().items_center().rounded(10)
          .cursor_pointer()
          .bg(active ? (t.selected ?? t.raised) : t.popover)
          .text_size(10.5).text_color(active ? t.foreground : t.muted)
          .when(active, el => el.font_medium())
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => {
            this.selectedProject = tab.key;
            this.visibleLimit = INITIAL_VISIBLE;
            this.collapsedExpanded = false;
            this.scroll?.scroll_to_item?.(0);
            cx.notify();
          })
          .child(div().truncate().max_w(110).child(label));
      }));
  }

  renderPopup(t, cx) {
    if (this.panel === "info") return this.renderInfo(t);

    const nowMs = Date.now();
    const rawEntries = mergedEntries(this.ready, this.rows, this.remotes, this.syncedAt);
    const suppressed = this.loadSuppressed();
    const { visible: entries, suppressedCount } = applySuppression(rawEntries, suppressed);
    const tabs = projectTabs(entries);
    const activeTab = tabs.find(tab => tab.key === this.selectedProject) || tabs[0];
    const activeKey = activeTab?.key || "all";
    if (activeKey !== this.selectedProject) this.selectedProject = activeKey;

    const showTabs = tabs.length > 2;
    const filtered = filterByProject(entries, activeKey);
    const plan = planInboxSections(filtered);
    const limit = this.visibleLimit ?? INITIAL_VISIBLE;
    const page = paginateInbox(plan, { limit, collapsedExpanded: Boolean(this.collapsedExpanded) });
    const activeCount = activeTab?.unread ?? 0;
    const activeSlug = activeTab?.slug || (this.ready ? this.rows[0]?.slug : "") || this.remotes[0]?.rows?.[0]?.slug || "";
    const inboxUrl = appInboxUrl(this.app, activeSlug);

    if (cx && !checking()) {
      const visibleRows = [...page.primaryVisible, ...page.collapsedVisible].flatMap(g => [g.primary, ...g.extras]);
      this.ensureIssueStatuses(visibleRows, cx);
    }

    const latestSync = activeKey === "all"
      ? (this.ready ? (this.syncedAt || this.remotes[0]?.at || 0) : (this.remotes[0]?.at || 0))
      : Math.max(0, ...filtered.map(n => n.syncedAt || 0));
    const syncText = latestSync ? `Synced ${syncedAgo(latestSync, nowMs)}` : "";

    const listChildren = [];
    if (!plan.groups.length && (this.ready || this.remotes.length)) {
      listChildren.push(this.renderEmpty(nowMs, inboxUrl, activeKey === "all" ? "" : activeTab.label, t));
    } else if (!plan.groups.length) {
      listChildren.push(v_flex().h(POPUP_SIZE.state).flex_none().justify_center()
        .child(div().text_size(11.5).text_color(t.dim).child("No notifications.")));
    } else {
      for (const g of page.primaryVisible) {
        listChildren.push(this.renderGroup(g, nowMs, activeKey === "all", t, cx));
      }
      if (plan.collapsed.length > 0) {
        const expanded = Boolean(this.collapsedExpanded);
        const arrow = expanded ? "▾" : "▸";
        listChildren.push(
          h_flex().id(`collapse-${plan.collapseKind}-${activeKey}`).h(POPUP_SIZE.collapseBar).flex_none().px(6).gap(5).items_center().rounded(5)
            .cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.collapsedExpanded = !this.collapsedExpanded;
              if (this.collapsedExpanded && (this.visibleLimit ?? INITIAL_VISIBLE) <= page.primaryVisible.length) {
                this.visibleLimit = page.primaryVisible.length + LOAD_STEP;
              }
              cx.notify();
            })
            .child(div().text_size(10.5).text_color(t.dim).child(arrow))
            .child(div().text_size(11).text_color(t.muted).child(`${plan.collapseLabel} (${plan.collapsed.length})`))
            .child(div().flex_1())
        );
        if (expanded) {
          for (const g of page.collapsedVisible) {
            listChildren.push(this.renderGroup(g, nowMs, activeKey === "all", t, cx));
          }
        }
      }
      if (page.remaining > 0) {
        listChildren.push(
          h_flex().id(`load-more-${activeKey}`).h(POPUP_SIZE.more).flex_none().px(6).rounded(5).items_center().justify_center()
            .cursor_pointer().hover(s => s.bg(t.hover))
            .on_click((_e, cx) => {
              this.visibleLimit = (this.visibleLimit ?? INITIAL_VISIBLE) + LOAD_STEP;
              cx.notify();
            })
            .child(div().text_size(10.5).text_color(t.muted).child(`Load more (${page.remaining} remaining)`))
        );
      }
    }

    const onScroll = (_e, cx) => {
      if (!this.scroll || page.remaining <= 0) return;
      const off = this.scroll.offset();
      const vp = this.scroll.viewport_size();
      const cs = this.scroll.content_size();
      if (shouldLoadMore({
        offsetY: off?.y ?? 0,
        viewportHeight: vp?.height ?? 0,
        contentHeight: cs?.height ?? 0,
        remaining: page.remaining,
      })) {
        this.visibleLimit = (this.visibleLimit ?? INITIAL_VISIBLE) + LOAD_STEP;
        cx.notify();
      }
    };

    const body = div().flex_1().min_h(0).relative()
      .child(
        v_flex().id("messages").absolute().inset_0()
          .overflow_y_scroll()
          .when(this.scroll, el => el.track_scroll(this.scroll))
          .on_scroll_wheel(onScroll)
          .gap(2)
          .children(listChildren)
      )
      .child(Scrollbar.vertical("messages").absolute().inset_0());

    const height = props()?.height ?? popupHeight({
      ready: this.ready,
      rows: this.ready ? this.rows : [],
      remotes: this.remotes,
      suppressed,
      panel: "inbox",
      project: activeKey,
      viewportHeight: this.viewportHeight,
    });

    return this.shell(t, height)
      .child(h_flex().h(POPUP_SIZE.head).flex_none().gap(6).items_center()
        .child(icon(13).text_color(t.muted))
        .child(div().text_size(13).font_semibold().child("Multica Inbox"))
        .when(activeCount > 0, el => el.child(div().flex_none().px(5).py(1).rounded(4).bg(t.raised)
          .text_size(10.5).text_color(t.foreground).child(String(activeCount))))
        .child(div().flex_1())
        .when(Boolean(syncText), el => el.child(div().text_size(10.5).text_color(t.dim).whitespace_nowrap().child(syncText))))
      .when(showTabs, el => el.child(this.renderProjectTabs(tabs, activeKey, t)))
      .child(body)
      .child(this.renderFooter(inboxUrl, activeKey === "all" ? "" : activeTab.label, suppressedCount, t));
  }

  renderEmpty(nowMs, inboxUrl, projectName, t) {
    const checked = syncedAgo(this.syncedAt || this.checkedAt, nowMs);
    const remoteSummary = this.remotes.length
      ? this.remotes.map(r => r.host).join(", ") + " connected"
      : "No remote snapshots";
    const heading = projectName ? `No items in ${projectName}` : "All caught up";
    return v_flex().h(POPUP_SIZE.state).flex_none().justify_center().gap(3)
      .child(h_flex().gap(6).items_center()
        .child(div().font_medium().text_color(t.foreground).child(heading))
        .child(div().flex_1())
        .when(Boolean(inboxUrl), el => el.child(div().id("empty-open-multica").text_size(10.5).text_color(t.accent)
          .cursor_pointer().hover(s => s.opacity(0.8))
          .on_click((_e, cx) => cx.open_url(inboxUrl))
          .child("Open Multica →"))))
      .child(div().text_size(10.5).text_color(t.dim).truncate()
        .child([checked ? `Checked ${checked}` : "", remoteSummary].filter(Boolean).join(" · ")));
  }

  renderAvatar(n, isRead, t, cx) {
    const parsed = parseAvatar(n.avatar);
    if (parsed.kind === "url") {
      const localPath = cx ? this.ensureAvatar(parsed.value, cx) : this.avatarFiles.get(parsed.value);
      if (localPath) return image(localPath).size(24).rounded(12).flex_none();
    }
    if (parsed.kind === "emoji") {
      return div().size(24).rounded(12).flex_none().flex().items_center().justify_center()
        .bg(t.raised).text_size(13).child(parsed.value);
    }
    return div().size(24).rounded(12).flex_none().flex().items_center().justify_center()
      .bg(t.raised).text_size(11).font_medium().text_color(isRead ? t.dim : t.muted)
      .child(avatarInitial(n));
  }

  renderGroup(group, nowMs, showProject, t, cx) {
    if (!group.extras?.length) return this.renderRow(group.primary, nowMs, showProject, t, cx, null);
    this.expandedIssues ??= new Set();
    const expanded = this.expandedIssues.has(group.key);
    const primaryRow = this.renderRow(group.primary, nowMs, showProject, t, cx, {
      key: group.key,
      extraCount: group.extras.length,
      expanded,
    });
    if (!expanded) return primaryRow;
    return v_flex().flex_none().gap(2)
      .child(primaryRow)
      .child(v_flex().flex_none().pl(8).ml(12).border_l(1).border_color(t.border).gap(2)
        .children(group.extras.map(extra => this.renderRow(extra, nowMs, showProject, t, cx, null))));
  }

  renderRow(n, nowMs, showProject, t, cx, groupInfo = null) {
    const key = JSON.stringify([n.host, n.workspace, n.id]);
    const pKey = actionKey(n);
    const busy = this.pendingKeys?.has(pKey) ?? false;
    const when = relativeTime(n.time, nowMs);
    const dotColor = statusColor(n.status, t);
    const statusText = statusLabel(n.status);
    const isRead = Boolean(n.read);
    const titleText = n.subject || n.title || "Multica";
    const metaText = [n.actor, n.kind].filter(Boolean).join(" · ");
    const bodyText = n.body || "";
    const tip = [
      n.title,
      [n.project, n.host ? `from ${n.host}` : "Local", statusText, n.kind, n.actor].filter(Boolean).join(" · "),
      n.body,
    ].filter(Boolean).join("\n");

    const quietAction = (id, label, tipText, fn) => div().id(id).h(18).px(5)
      .flex_none().flex().items_center().justify_center().rounded(4).bg(t.raised).text_size(10).whitespace_nowrap()
      .text_color(busy ? t.dim : t.muted)
      .tooltip(busy ? "Updating…" : tipText)
      .when(busy, el => el.opacity(0.5))
      .when(!busy, el => el.cursor_pointer()
        .hover(s => s.bg(t.selected ?? t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); }))
      .child(busy ? "…" : label);

    return h_flex().id(key).flex_none().px(6).py(6).gap(8).items_start().rounded(6)
      .when(Boolean(n.url), el => el.cursor_pointer().on_click((_e, cx) => {
        this.suppressNotification(n, cx);
        cx.open_url(n.url);
      }))
      .hover(s => s.bg(t.hover))
      .tooltip(tip)
      .child(this.renderAvatar(n, isRead, t, cx))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(h_flex().gap(5).items_center()
          .when(!isRead, el => el.child(div().size(5).rounded(3).bg(t.accent).flex_none()))
          .child(div().flex_1().min_w(0).truncate().text_size(12)
            .when(!isRead, el => el.font_medium().text_color(t.foreground))
            .when(isRead, el => el.text_color(t.muted))
            .child(titleText))
          .when(Boolean(groupInfo && groupInfo.extraCount > 0), el => el.child(
            div().id("group-toggle-" + key).h(17).px(4).flex_none().flex().items_center().justify_center()
              .rounded(4).bg(t.raised).text_size(9.5).text_color(t.muted).cursor_pointer()
              .hover(s => s.bg(t.selected ?? t.hover).text_color(t.foreground))
              .tooltip(groupInfo.expanded ? "Collapse issue updates" : `Show ${groupInfo.extraCount} more for this issue`)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                this.expandedIssues ??= new Set();
                if (this.expandedIssues.has(groupInfo.key)) this.expandedIssues.delete(groupInfo.key);
                else this.expandedIssues.add(groupInfo.key);
                cx.notify();
              })
              .child(groupInfo.expanded ? `▾+${groupInfo.extraCount}` : `+${groupInfo.extraCount}`)
          ))
          .when(Boolean(dotColor), el => el.child(div().size(6).rounded(3).bg(dotColor).flex_none().tooltip(statusText)))
          .when(Boolean(when), el => el.child(div().flex_none().text_size(10).text_color(t.dim).whitespace_nowrap().child(when))))
        .child(h_flex().gap(4).items_center()
          .when(showProject && Boolean(n.project), el => el.child(div().flex_none().max_w(78).truncate().px(4).py(0.5).rounded(3).bg(t.raised)
            .text_size(9.5).text_color(t.muted).child(n.project)))
          .when(Boolean(n.host), el => el.child(div().flex_none().max_w(56).truncate().px(4).py(0.5).rounded(3).bg(t.raised)
            .text_size(9.5).text_color(t.dim).child(n.host)))
          .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child(metaText || n.issue || ""))
          .when(!n.host, el => el.child(h_flex().gap(3).items_center().flex_none()
            .when(!isRead, el => el.child(quietAction("read-" + key, "Read", "Mark issue read", cx => this.change(n, "read", cx))))
            .child(quietAction("archive-" + key, "Archive", "Archive issue notifications", cx => this.change(n, "archive", cx))))))
        .when(Boolean(bodyText), el => el.child(div().truncate().text_size(11).text_color(isRead ? t.dim : t.muted).child(bodyText))));
  }

  renderFooter(inboxUrl, projectName, suppressedCount, t) {
    const openLabel = projectName ? `Open ${projectName}` : "Open Multica";
    return h_flex().h(POPUP_SIZE.foot - 6).pt(6).border_t(1).border_color(t.border).flex_none().gap(4).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(10).text_color(t.dim).child(channelSummary(this.options || {})))
      .when(suppressedCount > 0, el => el.child(
        div().id("inbox-restore-hidden").h(18).px(5).flex_none().flex().items_center().rounded(4).bg(t.raised)
          .text_size(10).text_color(t.muted).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Temporarily hidden after clicking. Click to restore.")
          .on_click((_e, cx) => { cx.stop_propagation(); this.clearSuppressed(cx); })
          .child(`${suppressedCount} hidden`)
      ))
      .when(Boolean(inboxUrl), el => el.child(this.iconButton("inbox-open-web", "mods/live-ports/external.svg", openLabel, (cx) => cx.open_url(inboxUrl), t)))
      .child(this.iconButton("inbox-refresh", "mods/usage-limits/icons/refresh.svg", "Refresh now", () => run("multica-inbox.refresh", {}), t))
      .child(this.iconButton("inbox-info", "mods/usage-limits/icons/gear.svg", "Status & settings", (cx) => { this.panel = "info"; cx.notify(); }, t));
  }

  renderInfo(t) {
    const height = props()?.height ?? popupHeight({
      panel: "info",
      viewportHeight: this.viewportHeight,
    });
    const opts = this.options || {};
    const rows = [
      ["Herdr Toast", opts.toast !== false ? "On" : "Off"],
      ["macOS notifications", opts.desktop !== false ? "On" : "Off"],
      ["Share local inbox", opts.shareInbox !== false ? "On" : "Off"],
      ["Show remote inboxes", opts.showRemote !== false ? "On" : "Off"],
      ["Remote alerts", opts.notifyRemote === true ? "On" : "Off"],
    ];
    return this.shell(t, height)
      .child(h_flex().h(POPUP_SIZE.head).flex_none().gap(6).items_center()
        .child(this.iconButton("inbox-back", "mods/usage-limits/icons/back.svg", "Back to inbox", (cx) => { this.panel = "inbox"; cx.notify(); }, t))
        .child(div().text_size(13).font_semibold().child("Channels & sync"))
        .child(div().flex_1()))
      .child(div().flex_1().min_h(0).relative()
        .child(
          v_flex().id("inbox-info-list").absolute().inset_0()
            .overflow_y_scroll()
            .when(this.infoScroll, el => el.track_scroll(this.infoScroll))
            .gap(4)
            .children(rows.map(([label, val]) => h_flex().h(POPUP_SIZE.infoRow).flex_none().gap(8).items_center()
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(label))
              .child(div().flex_none().text_size(11).text_color(val === "On" ? t.foreground : t.dim).child(val))))
        )
        .child(Scrollbar.vertical("inbox-info-list").absolute().inset_0()))
      .child(div().flex_none().pt(6).border_t(1).border_color(t.border).text_size(10).text_color(t.dim)
        .child("Configure in Mod Settings → Multica Inbox."));
  }
}
