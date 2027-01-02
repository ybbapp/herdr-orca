// Pure persistent state, hush/auto-update policy, log sanitization, summary calculation,
// and dialog size clamping. Zero herdr/gpui-* imports.

import { CLI_ORDER, isNewerVersion } from "./catalog.js";
import { LOCAL_MACHINE } from "./runtime.js";

export const STATE_VERSION = 1;
export const MAX_LOG_ENTRIES = 20;
export const SUMMARY_SHARED_KEY = "cli-updater.summary";

export function defaultState(settingsOverride = {}) {
  const interval = Number(settingsOverride?.checkIntervalHours);
  const checkIntervalHours = Number.isFinite(interval) && interval >= 1 && interval <= 168 ? interval : 6;
  const claudeChannel = settingsOverride?.claudeChannel === "latest" ? "latest" : "stable";
  return {
    version: STATE_VERSION,
    checkedAt: 0,
    agentsCheckedAt: 0,
    config: {
      checkIntervalHours,
      claudeChannel,
      // Read-only background inspection by default; auto-update always defaults to false.
      autoUpdate: settingsOverride?.autoUpdate === true ? true : false,
      itemAutoUpdate: {}, // key: `${machine}:${cli}` -> boolean
      hushed: {}, // key: `${machine}:${cli}` -> version string muted
    },
    upstream: {}, // key: `${cli}` or `agy:${osArch}` -> { version, checkedAt, channel?, error? }
    machines: {}, // key: machine -> { name, osArch, home, isRoot, online, checkedAt, clis: { [cli]: record } }
    magpieNotice: null,
    logs: [],
  };
}

export function loadState(rawJson, settingsOverride = {}) {
  const base = defaultState(settingsOverride);
  if (!rawJson) return base;
  let parsed;
  try {
    parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  } catch {
    return base;
  }
  if (!parsed || typeof parsed !== "object") return base;
  const cfg = parsed.config && typeof parsed.config === "object" ? parsed.config : {};
  const interval = Number(settingsOverride?.checkIntervalHours ?? cfg.checkIntervalHours);
  return {
    version: STATE_VERSION,
    checkedAt: Number(parsed.checkedAt) || 0,
    agentsCheckedAt: Number(parsed.agentsCheckedAt) || 0,
    config: {
      checkIntervalHours: Number.isFinite(interval) && interval >= 1 && interval <= 168 ? interval : base.config.checkIntervalHours,
      claudeChannel: (settingsOverride?.claudeChannel ?? cfg.claudeChannel) === "latest" ? "latest" : "stable",
      autoUpdate: cfg.autoUpdate === true,
      itemAutoUpdate: cfg.itemAutoUpdate && typeof cfg.itemAutoUpdate === "object" ? { ...cfg.itemAutoUpdate } : {},
      hushed: cfg.hushed && typeof cfg.hushed === "object" ? { ...cfg.hushed } : {},
    },
    upstream: parsed.upstream && typeof parsed.upstream === "object" ? { ...parsed.upstream } : {},
    machines: parsed.machines && typeof parsed.machines === "object" ? { ...parsed.machines } : {},
    magpieNotice: parsed.magpieNotice || null,
    logs: Array.isArray(parsed.logs) ? parsed.logs.slice(0, MAX_LOG_ENTRIES) : [],
  };
}

export function serializeState(state) {
  return JSON.stringify({
    version: STATE_VERSION,
    checkedAt: state.checkedAt || 0,
    agentsCheckedAt: state.agentsCheckedAt || 0,
    config: state.config,
    upstream: state.upstream,
    machines: state.machines,
    magpieNotice: state.magpieNotice || null,
    logs: (state.logs || []).slice(0, MAX_LOG_ENTRIES),
  }, null, 2);
}

export function itemKey(machine, cli) {
  return `${machine || LOCAL_MACHINE}:${cli}`;
}

export function isAutoUpdateEnabled(state, machine, cli) {
  const k = itemKey(machine, cli);
  const perItem = state?.config?.itemAutoUpdate?.[k];
  if (typeof perItem === "boolean") return perItem;
  return state?.config?.autoUpdate === true;
}

export function toggleAutoUpdate(state, machine, cli) {
  const k = itemKey(machine, cli);
  const next = !isAutoUpdateEnabled(state, machine, cli);
  state.config.itemAutoUpdate = { ...(state.config.itemAutoUpdate || {}), [k]: next };
  return next;
}

export function isHushed(state, machine, cli, version) {
  if (!version) return false;
  const k = itemKey(machine, cli);
  return state?.config?.hushed?.[k] === String(version);
}

export function toggleHush(state, machine, cli, version) {
  const k = itemKey(machine, cli);
  const hushed = { ...(state.config.hushed || {}) };
  if (version && hushed[k] === String(version)) {
    delete hushed[k];
    state.config.hushed = hushed;
    return false;
  }
  if (version) {
    hushed[k] = String(version);
    state.config.hushed = hushed;
    return true;
  }
  return false;
}

export function sanitizeLogMessage(text, maxLen = 220) {
  let s = String(text ?? "");
  // Strip common secret / token / env-assignment patterns
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/-]+=*/gi, "$1 [REDACTED]");
  s = s.replace(/\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|AIza[0-9A-Za-z_-]{12,})\b/g, "[REDACTED]");
  s = s.replace(/\b([A-Z0-9_]*(?:KEY|TOKEN|SECRET|PASSWORD|PASS|COOKIE|AUTH)[A-Z0-9_]*)=([^\s'"]+)/gi, "$1=[REDACTED]");
  s = s.replace(/\s+/g, " ").trim();
  if (s.length > maxLen) s = s.slice(0, maxLen - 1) + "…";
  return s;
}

export function appendLog(state, { level = "info", machine = LOCAL_MACHINE, cli = "", action = "", message = "", at = Date.now() }) {
  const entry = {
    at,
    level,
    machine,
    cli,
    action,
    message: sanitizeLogMessage(message),
  };
  const next = [entry, ...(Array.isArray(state.logs) ? state.logs : [])].slice(0, MAX_LOG_ENTRIES);
  state.logs = next;
  return entry;
}

export function computeSummary(state, runningAgents = [], busy = false) {
  let cliUpdates = 0;
  const machines = state?.machines || {};
  for (const [mKey, m] of Object.entries(machines)) {
    if (!m || m.online === false) continue;
    for (const cli of CLI_ORDER) {
      const rec = m.clis?.[cli];
      if (!rec || !rec.installed || rec.excluded || rec.owner === "container") continue;
      if (!rec.version || !rec.latest) continue;
      if (!isNewerVersion(rec.latest, rec.version)) continue;
      if (isHushed(state, mKey, cli, rec.latest)) continue;
      cliUpdates += 1;
    }
  }

  let outdatedAgents = 0;
  for (const a of runningAgents || []) {
    if (!a || a.excluded || a.relation === "container") continue;
    if (a.needsRestart) outdatedAgents += 1;
  }

  return {
    cliUpdates,
    outdatedAgents,
    checkedAt: Math.max(Number(state?.checkedAt) || 0, Number(state?.agentsCheckedAt) || 0),
    busy: Boolean(busy),
  };
}

export function dialogSize(viewport) {
  const vw = Number(viewport?.width) || 1280;
  const vh = Number(viewport?.height) || 840;
  const width = Math.max(520, Math.min(960, Math.floor(vw - 48)));
  const height = Math.max(420, Math.min(680, Math.floor(vh - 48)));
  return { width, height };
}
