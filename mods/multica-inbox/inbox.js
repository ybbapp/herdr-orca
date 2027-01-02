export const MAX_RECENT = 5;
export const INITIAL_VISIBLE = 12;
export const LOAD_STEP = 10;
export const SUPPRESSION_TTL_MS = 24 * 3600 * 1000;
export const DIALOG_SIZE = {
  widthRatio: 0.92,
  heightRatio: 0.9,
  margin: 40,
};
export const AGENT_CACHE_TTL = 10 * 60 * 1000;
export const ISSUE_CACHE_TTL = 60 * 1000;
export const AVATAR_RETRY_COOLDOWN = 60 * 1000;
export const ACTIVE_ISSUE_LIMIT = 10;

export const POPUP_SIZE = {
  width: 360,
  pad: 12,
  head: 24,
  tabs: 26,
  row: 58,
  collapseBar: 24,
  more: 24,
  state: 56,
  errorBanner: 44,
  foot: 30,
  gap: 8,
  infoRow: 20,
  infoBody: 124,
  maxBody: 386,
  minHeight: 112,
};

const TYPE_LABELS = {
  assigned: "Assigned",
  issue_assigned: "Assigned",
  comment: "Comment",
  comment_created: "Comment",
  commented: "Comment",
  mention: "Mention",
  mentioned: "Mention",
  status: "Status",
  status_changed: "Status",
  priority_changed: "Priority",
  created: "Created",
  issue_created: "Created",
  updated: "Updated",
  closed: "Closed",
  reopened: "Reopened",
  resolved: "Resolved",
  pr_merged: "PR merged",
  review_requested: "Review",
};

const STATUS_MAP = {
  in_review: "in_review",
  "in review": "in_review",
  review: "in_review",
  in_progress: "in_progress",
  "in progress": "in_progress",
  doing: "in_progress",
  active: "in_progress",
  done: "done",
  completed: "done",
  complete: "done",
  resolved: "done",
  merged: "done",
  todo: "todo",
  open: "todo",
  triage: "todo",
  pending: "todo",
  unstarted: "todo",
  backlog: "backlog",
  cancelled: "cancelled",
  canceled: "cancelled",
  closed: "cancelled",
};

export function formatType(raw) {
  if (typeof raw !== "string") return "";
  const cleaned = raw.trim();
  if (!cleaned) return "";
  const key = cleaned.toLowerCase().replace(/[.\s-]+/g, "_");
  if (TYPE_LABELS[key]) return TYPE_LABELS[key];
  const last = key.split("_").filter(Boolean).slice(-2).join(" ");
  return last ? last.charAt(0).toUpperCase() + last.slice(1) : "";
}

export function extractActor(n) {
  if (!n || typeof n !== "object") return "";
  const clean = s => s.trim().replace(/^(?:agent|user):/i, "").trim().slice(0, 32);
  const candidates = [n.actor_name, n.actor, n.author_name, n.author, n.sender_name, n.sender, n.from];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) {
      const out = clean(c);
      if (out) return out;
    }
    if (c && typeof c === "object") {
      const name = c.display_name || c.name || c.username || c.login;
      if (typeof name === "string" && name.trim()) {
        const out = clean(name);
        if (out) return out;
      }
    }
  }
  return "";
}

export function extractProject(n, workspace) {
  if (n && typeof n === "object") {
    if (typeof n.project_name === "string" && n.project_name.trim()) return n.project_name.trim().slice(0, 40);
    if (n.project && typeof n.project === "object" && typeof n.project.name === "string" && n.project.name.trim()) {
      return n.project.name.trim().slice(0, 40);
    }
    if (typeof n.project === "string" && n.project.trim()) return n.project.trim().slice(0, 40);
    if (typeof n.workspace_name === "string" && n.workspace_name.trim()) return n.workspace_name.trim().slice(0, 40);
  }
  if (workspace && typeof workspace === "object") {
    if (typeof workspace.name === "string" && workspace.name.trim()) return workspace.name.trim().slice(0, 40);
    if (typeof workspace.slug === "string" && workspace.slug.trim()) return workspace.slug.trim().slice(0, 40);
  }
  return "";
}

export function normalizeStatus(raw) {
  const val = typeof raw === "string"
    ? raw
    : (raw && typeof raw === "object" ? (raw.issue_status || raw.issue?.status || raw.status || raw.state || "") : "");
  if (typeof val !== "string") return "";
  const key = val.trim().toLowerCase().replace(/[\s-]+/g, "_");
  return STATUS_MAP[key] || "";
}

export function avatarInitial(n) {
  const raw = (n?.actor || n?.project || n?.subject || n?.title || "M").trim();
  const ch = Array.from(raw)[0] || "M";
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
}


export function sanitizeAvatar(raw) {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("emoji:")) {
    const val = s.slice(6).trim();
    return val ? "emoji:" + val.slice(0, 16) : "";
  }
  if (/^https:\/\/[^\s]+$/i.test(s)) return s;
  return "";
}

export function parseAvatar(raw) {
  const s = sanitizeAvatar(raw);
  if (s.startsWith("emoji:")) return { kind: "emoji", value: s.slice(6) };
  if (s) return { kind: "url", value: s };
  return { kind: "none", value: "" };
}

export function avatarCacheRelPath(url) {
  const s = String(url || "");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
  }
  return `cache/multica-inbox/avatars/${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}.png`;
}

export function avatarCacheFile(url, cacheDir) {
  const rel = avatarCacheRelPath(url);
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  const base = String(cacheDir || "").replace(/\/+$/, "");
  return base ? `${base}/${name}` : rel;
}

export function agentAvatarMap(list) {
  const map = {};
  if (!Array.isArray(list)) return map;
  for (const a of list) {
    if (a && typeof a.id === "string" && a.id) {
      const av = sanitizeAvatar(a.avatar_url || a.avatar);
      if (av) map[a.id] = av;
    }
  }
  return map;
}

export function appInboxUrl(app, slug = "") {
  const base = /^https?:\/\/[^\s]+$/i.test(app || "") ? app.replace(/\/+$/, "") : "";
  if (!base) return "";
  const seg = slug ? "/" + encodeURIComponent(slug) : "";
  return base + seg + "/inbox";
}

export function workspaces(count, list) {
  const all = new Map();
  for (const w of [count, ...(count.workspaces || []), ...list]) {
    const id = w.workspace_id || w.id;
    if (typeof id === "string" && /^[\w-]+$/.test(id)) {
      const prev = all.get(id);
      all.set(id, {
        id,
        slug: w.slug || w.workspace_slug || prev?.slug || "",
        name: w.name || w.workspace_name || prev?.name || "",
      });
    }
  }
  return [...all.values()];
}

export function messages(rows, workspace, app, meta = {}) {
  const base = /^https?:\/\/[^\s]+$/i.test(app) ? app.replace(/\/+$/, "") : "";
  const slug = workspace.slug ? "/" + encodeURIComponent(workspace.slug) : "";
  const agents = meta?.agentsById || {};
  const statuses = meta?.statusByIssueId || {};
  const seen = new Set();
  return rows.filter(n => {
    if (typeof n.id !== "string" || !/^[\w-]+$/.test(n.id) || seen.has(n.id)) return false;
    seen.add(n.id);
    return true;
  }).map(n => {
    const issueId = typeof n.issue_id === "string" ? n.issue_id : "";
    const issue = n.issue_identifier || issueId;
    const actorId = typeof n.actor_id === "string" ? n.actor_id : "";
    const kind = formatType(n.type || n.reason || n.event_type);
    const actor = extractActor(n);
    const project = extractProject(n, workspace);
    const status = normalizeStatus(issueId && statuses[issueId]) || normalizeStatus(n);
    const avatar = sanitizeAvatar(n.avatar || n.avatar_url || (actorId && agents[actorId]) || "");
    const subject = n.title || n.issue_title || kind || "Multica";
    return {
      id: n.id, workspace: workspace.id, slug: workspace.slug, issue, issueId, actorId,
      project, status, avatar, kind, actor, subject, read: Boolean(n.read),
      title: [n.issue_identifier, n.title || n.type].filter(Boolean).join(" · ") || "Multica",
      body: String(n.summary || "").slice(0, 300), time: n.created_at || "",
      url: base ? base + slug + (issue ? "/issues/" + encodeURIComponent(issue) : "/inbox") : "",
    };
  });
}

// Keep every active ID plus recent history. An empty first poll is a valid baseline.
export function unreadCount(rows = []) {
  return rows.filter(n => !n.read).length;
}

export function diff(previous, rows) {
  const old = new Set(previous);
  const ids = rows.map(n => n.id);
  const fresh = previous == null ? [] : rows.filter(n => !n.read && !old.has(n.id));
  return { fresh, ids: [...new Set([...ids, ...old])].slice(0, ids.length + 500) };
}

export function payload(format, n) {
  if (format === "feishu") return { msg_type: "text", content: { text: [n.title, n.body, n.url].filter(Boolean).join("\n") } };
  if (format === "bark") return { title: n.title, body: n.body || n.title, url: n.url };
  return n;
}

export function remoteSnapshot(raw, host, now) {
  const data = JSON.parse(raw);
  if (data?.version !== 1 || !Number.isFinite(data.at) || Math.abs(now - data.at) > 90000 ||
      !Array.isArray(data.rows)) return null;
  const rows = data.rows.map(n => {
    if (![n.id, n.workspace, n.title, n.body, n.slug, n.url].every(x => typeof x === "string"))
      throw Error("Invalid inbox snapshot");
    return {
      host, id: n.id, workspace: n.workspace, title: n.title, body: n.body,
      slug: n.slug,
      project: extractProject(n, { slug: n.slug }),
      status: normalizeStatus(n),
      avatar: sanitizeAvatar(n.avatar),
      issue: typeof n.issue === "string" ? n.issue : "",
      kind: typeof n.kind === "string" ? n.kind : "",
      actor: typeof n.actor === "string" ? n.actor : "",
      subject: typeof n.subject === "string" ? n.subject : "",
      read: Boolean(n.read),
      time: typeof n.time === "string" ? n.time : "",
      url: /^https?:\/\/[^\s]+$/i.test(n.url) ? n.url : "",
    };
  });
  return { host, at: data.at, rows };
}

export function remoteRows(raw, host, now) {
  return remoteSnapshot(raw, host, now)?.rows ?? null;
}

export function projectKey(n) {
  const label = (n?.project || n?.slug || "").trim();
  return label ? label.toLowerCase() : "general";
}

export function projectLabel(n) {
  return (n?.project || n?.slug || "").trim() || "General";
}

export function mergedEntries(ready, localRows = [], remotes = [], syncedAt = 0) {
  const out = [];
  if (ready) {
    for (const n of localRows) out.push({ ...n, host: null, syncedAt });
  }
  for (const r of remotes) {
    for (const n of r.rows || []) out.push({ ...n, host: r.host, syncedAt: r.at || 0 });
  }
  return out.sort((a, b) => (b.time || "").localeCompare(a.time || ""));
}

export function projectTabs(entries = []) {
  const map = new Map();
  for (const n of entries) {
    const key = projectKey(n);
    const label = projectLabel(n);
    const isUnread = !n.read;
    const prev = map.get(key);
    if (prev) {
      prev.count += 1;
      if (isUnread) prev.unread += 1;
      if (!prev.slug && n.slug) prev.slug = n.slug;
    } else {
      map.set(key, { key, label, count: 1, unread: isUnread ? 1 : 0, slug: n.slug || "" });
    }
  }
  const rest = [...map.values()].sort((a, b) => (b.unread - a.unread) || (b.count - a.count) || a.label.localeCompare(b.label));
  return [{ key: "all", label: "All", count: entries.length, unread: unreadCount(entries), slug: rest[0]?.slug || "" }, ...rest];
}

export function filterByProject(entries = [], key = "all") {
  if (!key || key === "all") return entries;
  return entries.filter(n => projectKey(n) === key);
}

export function recentRows(rows, limit = MAX_RECENT) {
  const sorted = [...(rows || [])].sort((a, b) => (b.time || "").localeCompare(a.time || ""));
  const visible = sorted.slice(0, Math.max(0, limit));
  return { visible, hidden: Math.max(0, sorted.length - visible.length), total: sorted.length };
}

export function isCompletedStatus(status) {
  return status === "done" || status === "cancelled";
}

export function issueGroupKey(n, idx = 0) {
  const issue = typeof n?.issue === "string" ? n.issue.trim() : "";
  if (issue) return JSON.stringify([n.host || "", n.workspace || "", issue]);
  return JSON.stringify([n?.host || "", n?.workspace || "", "id:" + (n?.id || String(idx))]);
}

export function groupByIssue(rows = []) {
  const sorted = [...(rows || [])].sort((a, b) => (b.time || "").localeCompare(a.time || ""));
  const map = new Map();
  const out = [];
  for (let i = 0; i < sorted.length; i++) {
    const n = sorted[i];
    const key = issueGroupKey(n, i);
    const existing = map.get(key);
    if (existing) {
      existing.extras.push(n);
      existing.count += 1;
      if (!n.read) existing.unread = true;
      if (!existing.status && n.status) existing.status = n.status;
    } else {
      const group = {
        key,
        primary: n,
        extras: [],
        count: 1,
        unread: !n.read,
        status: n.status || "",
      };
      map.set(key, group);
      out.push(group);
    }
  }
  return out;
}

export function planInboxSections(rows = []) {
  const groups = groupByIssue(rows);
  if (!groups.length) {
    return { groups, primary: [], collapsed: [], collapseKind: null, collapseLabel: "", totalGroups: 0 };
  }
  const hasUnread = groups.some(g => g.unread);
  if (hasUnread) {
    const primary = groups.filter(g => g.unread);
    const collapsed = groups.filter(g => !g.unread);
    return {
      groups,
      primary,
      collapsed,
      collapseKind: collapsed.length ? "read" : null,
      collapseLabel: collapsed.length ? "Read" : "",
      totalGroups: groups.length,
    };
  }
  const active = groups.filter(g => !isCompletedStatus(g.status));
  const completed = groups.filter(g => isCompletedStatus(g.status));
  if (active.length > 0 && completed.length > 0) {
    return {
      groups,
      primary: active,
      collapsed: completed,
      collapseKind: "completed",
      collapseLabel: "Completed",
      totalGroups: groups.length,
    };
  }
  return {
    groups,
    primary: groups,
    collapsed: [],
    collapseKind: null,
    collapseLabel: "",
    totalGroups: groups.length,
  };
}

export function slicePage(items = [], limit = INITIAL_VISIBLE) {
  const cap = Math.max(0, Number.isFinite(limit) ? Math.floor(limit) : INITIAL_VISIBLE);
  const visible = items.slice(0, cap);
  return { visible, remaining: Math.max(0, items.length - visible.length), total: items.length };
}

export function paginateInbox(plan, { limit = INITIAL_VISIBLE, collapsedExpanded = false } = {}) {
  const cap = Math.max(0, Number.isFinite(limit) ? Math.floor(limit) : INITIAL_VISIBLE);
  const primaryList = plan?.primary || [];
  const collapsedList = plan?.collapsed || [];
  const primaryVisible = primaryList.slice(0, cap);
  const primaryRemaining = Math.max(0, primaryList.length - primaryVisible.length);
  if (!collapsedExpanded) {
    return {
      primaryVisible,
      primaryRemaining,
      collapsedVisible: [],
      collapsedRemaining: collapsedList.length,
      remaining: primaryRemaining,
    };
  }
  const remCap = Math.max(0, cap - primaryVisible.length);
  const collapsedVisible = collapsedList.slice(0, remCap);
  const collapsedRemaining = Math.max(0, collapsedList.length - collapsedVisible.length);
  return {
    primaryVisible,
    primaryRemaining,
    collapsedVisible,
    collapsedRemaining,
    remaining: primaryRemaining + collapsedRemaining,
  };
}

export function shouldLoadMore({ offsetY = 0, viewportHeight = 0, contentHeight = 0, remaining = 0, threshold = 96 } = {}) {
  return Boolean(
    remaining > 0 &&
    Number.isFinite(contentHeight) && contentHeight > 0 &&
    Number.isFinite(viewportHeight) && viewportHeight > 0 &&
    Number.isFinite(offsetY) &&
    (offsetY + viewportHeight >= contentHeight - threshold)
  );
}

export function relativeTime(value, nowMs = Date.now()) {
  if (!value) return "";
  const ms = typeof value === "number" ? value : Date.parse(value);
  if (!Number.isFinite(ms)) return "";
  const sec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (sec < 60) return "now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d`;
  const date = new Date(ms);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[date.getUTCMonth()]} ${date.getUTCDate()}`;
}

export function syncedAgo(atMs, nowMs = Date.now()) {
  if (!Number.isFinite(atMs) || atMs <= 0) return "";
  const sec = Math.max(0, Math.floor((nowMs - atMs) / 1000));
  if (sec < 5) return "just now";
  if (sec < 60) return `${sec}s ago`;
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  return `${hr}h ago`;
}

export function channelSummary(opts = {}) {
  const on = [];
  if (opts.toast !== false) on.push("Toast");
  if (opts.desktop !== false) on.push("Desktop");
  if (opts.notifyRemote === true) on.push("Remote");
  if (opts.webhook?.url) on.push("Webhook");
  return on.length ? on.join(" · ") : "Alerts muted";
}

export function formatError(err) {
  const raw = String(err?.message ?? err ?? "").trim();
  if (!raw) return "Unable to reach Multica CLI.";
  const line = raw.split(/\r?\n/)[0].trim();
  return line.length > 140 ? line.slice(0, 137) + "…" : line;
}

export function suppressionKey(n) {
  return JSON.stringify([n?.host || "local", n?.workspace || "", n?.id || ""]);
}

export function pruneSuppressed(suppressedMap, rawEntries = [], nowMs = Date.now(), ttlMs = SUPPRESSION_TTL_MS) {
  if (!suppressedMap || typeof suppressedMap !== "object") return {};
  const byKey = new Map();
  for (const n of rawEntries || []) {
    if (!n || typeof n !== "object") continue;
    byKey.set(suppressionKey(n), n);
  }
  const out = {};
  for (const [k, ts] of Object.entries(suppressedMap)) {
    if (!Number.isFinite(ts) || nowMs - ts > ttlMs) continue;
    const entry = byKey.get(k);
    if (!entry || entry.read === true) continue;
    out[k] = ts;
  }
  return out;
}

export function applySuppression(entries = [], suppressedMap = null) {
  if (!suppressedMap || typeof suppressedMap !== "object") {
    return { visible: [...(entries || [])], suppressedCount: 0 };
  }
  const visible = [];
  let suppressedCount = 0;
  for (const n of entries || []) {
    if (Object.prototype.hasOwnProperty.call(suppressedMap, suppressionKey(n))) {
      suppressedCount += 1;
    } else {
      visible.push(n);
    }
  }
  return { visible, suppressedCount };
}

export function popupHeight({ ready = false, rows = [], remotes = [], suppressed = null, panel = "inbox", project = "all", viewportHeight = 0 } = {}) {
  const chrome = POPUP_SIZE.pad * 2 + POPUP_SIZE.head + POPUP_SIZE.foot + POPUP_SIZE.gap * 2;
  const maxPopup = Math.min(480, Math.max(220, ((Number.isFinite(viewportHeight) && viewportHeight > 0 ? Math.floor(viewportHeight) : 800) - 64)));
  if (panel === "info") return Math.min(chrome + POPUP_SIZE.infoBody, maxPopup);
  const rawEntries = mergedEntries(ready, rows, remotes, 0);
  const { visible: entries } = applySuppression(rawEntries, suppressed);
  const tabs = projectTabs(entries);
  const showTabs = tabs.length > 2;
  const activeProject = tabs.some(t => t.key === project) ? project : "all";
  const filtered = filterByProject(entries, activeProject);
  let body = 0;
  if (showTabs) body += POPUP_SIZE.tabs + 6;
  if (!entries.length || !filtered.length) {
    body += POPUP_SIZE.state;
  } else {
    const plan = planInboxSections(filtered);
    const page = paginateInbox(plan, { limit: INITIAL_VISIBLE, collapsedExpanded: false });
    body += page.primaryVisible.length * POPUP_SIZE.row
      + (plan.collapsed.length > 0 ? POPUP_SIZE.collapseBar : 0)
      + (page.remaining > 0 ? POPUP_SIZE.more : 0);
  }
  const clamped = Math.min(POPUP_SIZE.maxBody, body);
  return Math.min(Math.max(POPUP_SIZE.minHeight, chrome + clamped), maxPopup);
}

export function overlayHeight(state = {}) {
  return Math.max(
    popupHeight({ ...state, panel: "inbox" }),
    popupHeight({ panel: "info", viewportHeight: state.viewportHeight }),
  );
}

export function dialogSize(viewport = null) {
  let width = DIALOG_SIZE.widthRatio;
  let height = DIALOG_SIZE.heightRatio;
  if (viewport && Number.isFinite(viewport.width) && viewport.width > 0) {
    const maxRatioW = (viewport.width - DIALOG_SIZE.margin) / viewport.width;
    width = Math.min(DIALOG_SIZE.widthRatio, Math.max(0.5, maxRatioW));
  }
  if (viewport && Number.isFinite(viewport.height) && viewport.height > 0) {
    const maxRatioH = (viewport.height - DIALOG_SIZE.margin) / viewport.height;
    height = Math.min(DIALOG_SIZE.heightRatio, Math.max(0.5, maxRatioH));
  }
  return {
    width: Math.round(width * 1000) / 1000,
    height: Math.round(height * 1000) / 1000,
  };
}

export function actionKey(n) {
  return JSON.stringify([n.workspace || "", n.issue || n.id || ""]);
}
