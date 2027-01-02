// Pure runtime agent inspection, PID/inode/version matching, safe restart planning,
// and local Magpie update banner parsing. Zero herdr/gpui-* imports.

import { cliKeyFromArgvOrApp, compareSemver, extractVersionFromPath, isNewerVersion } from "./catalog.js";

export const LOCAL_MACHINE = "local";

export function machineOf(address) {
  const s = String(address || "");
  if (!s.includes("/")) return LOCAL_MACHINE;
  const host = s.split("/")[0].trim();
  return host || LOCAL_MACHINE;
}

export function sortMachinesLocalFirst(list) {
  return [...list].sort((a, b) => {
    const ka = typeof a === "string" ? a : a?.machine || LOCAL_MACHINE;
    const kb = typeof b === "string" ? b : b?.machine || LOCAL_MACHINE;
    const aLocal = !ka || ka === LOCAL_MACHINE;
    const bLocal = !kb || kb === LOCAL_MACHINE;
    if (aLocal && !bLocal) return -1;
    if (!aLocal && bLocal) return 1;
    return String(ka).localeCompare(String(kb));
  });
}

// Parse Darwin batch probe output formatted as:
// ---LSOF---
// p12345
// ftxt
// n/path/to/binary
// ---STAT---
// 987654 /path/to/binary
export function parseDarwinBatchProbe(stdout) {
  const byPid = {};
  const byPath = {};
  if (!stdout || typeof stdout !== "string") return { byPid, byPath };

  let section = "";
  let currentPid = null;
  let expectingTxtName = false;

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line === "---LSOF---") {
      section = "lsof";
      currentPid = null;
      expectingTxtName = false;
      continue;
    }
    if (line === "---STAT---") {
      section = "stat";
      continue;
    }
    if (!line) continue;

    if (section === "lsof") {
      const tag = line[0];
      const val = line.slice(1);
      if (tag === "p") {
        currentPid = val.trim();
        expectingTxtName = false;
      } else if (tag === "f") {
        expectingTxtName = val.trim() === "txt";
      } else if (tag === "n" && currentPid && expectingTxtName) {
        if (!byPid[currentPid]) {
          const deleted = /\(deleted\)$/.test(val) || /\.old(?:\b|$)/.test(val);
          byPid[currentPid] = {
            pid: Number(currentPid) || currentPid,
            exePath: val.trim(),
            inode: null,
            deleted,
          };
        }
        expectingTxtName = false;
      }
    } else if (section === "stat") {
      const m = line.match(/^(\d+)\s+(.+)$/);
      if (m) {
        byPath[m[2].trim()] = { inode: m[1] };
      }
    }
  }

  for (const pid of Object.keys(byPid)) {
    const p = byPid[pid];
    const clean = p.exePath.replace(/\s+\(deleted\)$/, "").trim();
    if (byPath[clean]?.inode) p.inode = byPath[clean].inode;
  }

  return { byPid, byPath };
}

// Parse Linux batch probe output formatted as:
// ---PROC---
// 12345|987654|/path/to/binary (deleted)
// ---STAT---
// 987654 /path/to/binary
export function parseLinuxBatchProbe(stdout) {
  const byPid = {};
  const byPath = {};
  if (!stdout || typeof stdout !== "string") return { byPid, byPath };

  let section = "";
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (line === "---PROC---") {
      section = "proc";
      continue;
    }
    if (line === "---STAT---") {
      section = "stat";
      continue;
    }
    if (!line) continue;

    if (section === "proc") {
      const first = line.indexOf("|");
      const second = first >= 0 ? line.indexOf("|", first + 1) : -1;
      if (first <= 0 || second <= first) continue;
      const pid = line.slice(0, first).trim();
      const inode = line.slice(first + 1, second).trim() || null;
      const exePath = line.slice(second + 1).trim();
      if (!pid || !exePath) continue;
      const deleted = /\(deleted\)$/.test(exePath) || /\.old(?:\b|$)/.test(exePath);
      byPid[pid] = {
        pid: Number(pid) || pid,
        exePath,
        inode: inode && /^\d+$/.test(inode) ? inode : null,
        deleted,
      };
    } else if (section === "stat") {
      const m = line.match(/^(\d+)\s+(.+)$/);
      if (m) {
        byPath[m[2].trim()] = { inode: m[1] };
      }
    }
  }

  for (const pid of Object.keys(byPid)) {
    const p = byPid[pid];
    if (!p.inode) {
      const clean = p.exePath.replace(/\s+\(deleted\)$/, "").trim();
      if (byPath[clean]?.inode) p.inode = byPath[clean].inode;
    }
  }

  return { byPid, byPath };
}

export function classifyAgentRuntime({ cli, procInfo, cliRecord }) {
  const disk = cliRecord?.version || null;
  const latest = cliRecord?.latest || null;

  if (cliRecord?.excluded || cliRecord?.owner === "container") {
    return {
      running: null,
      runningLabel: "Container (excluded)",
      disk,
      latest,
      relation: "container",
      evidence: "container-wrapper",
      needsRestart: false,
      excluded: true,
    };
  }

  if (!procInfo || !procInfo.exePath) {
    return {
      running: null,
      runningLabel: "Unknown",
      disk,
      latest,
      relation: "unknown",
      evidence: "no-proc",
      needsRestart: false,
      excluded: false,
    };
  }

  const exePath = String(procInfo.exePath);
  const isDeletedOrOld = Boolean(procInfo.deleted) || /\(deleted\)$/.test(exePath) || /\.old(?:\b|$)/.test(exePath);
  const pathVer = extractVersionFromPath(cli, exePath);

  if (isDeletedOrOld) {
    return {
      running: pathVer || null,
      runningLabel: pathVer ? `${pathVer} (old binary)` : "Old binary (restart needed)",
      disk,
      latest,
      relation: "replaced",
      evidence: "deleted-or-old",
      needsRestart: true,
      excluded: false,
    };
  }

  if (pathVer) {
    const olderThanDisk = disk ? compareSemver(disk, pathVer) > 0 : false;
    const relation = olderThanDisk ? "older" : "same";
    return {
      running: pathVer,
      runningLabel: pathVer,
      disk,
      latest,
      relation,
      evidence: "versioned-exe",
      needsRestart: olderThanDisk,
      excluded: false,
    };
  }

  const diskInode = cliRecord?.inode ? String(cliRecord.inode) : null;
  const procInode = procInfo.inode ? String(procInfo.inode) : null;
  const diskReal = cliRecord?.realPath || cliRecord?.entry || "";

  if (diskInode && procInode) {
    if (diskInode === procInode) {
      return {
        running: disk,
        runningLabel: disk || "Current binary",
        disk,
        latest,
        relation: "same",
        evidence: "same-file",
        needsRestart: false,
        excluded: false,
      };
    }
    return {
      running: null,
      runningLabel: "Old binary (restart needed)",
      disk,
      latest,
      relation: "replaced",
      evidence: "inode-mismatch",
      needsRestart: true,
      excluded: false,
    };
  }

  if (diskReal && exePath === diskReal) {
    return {
      running: disk,
      runningLabel: disk || "Current binary",
      disk,
      latest,
      relation: "same",
      evidence: "same-path",
      needsRestart: false,
      excluded: false,
    };
  }

  return {
    running: null,
    runningLabel: "Unknown",
    disk,
    latest,
    relation: "unknown",
    evidence: "unverified",
    needsRestart: false,
    excluded: false,
  };
}

export function evaluateRestartEligibility(agent, liveStatus = null) {
  const status = String(liveStatus ?? agent?.status ?? "").toLowerCase();
  if (!agent) return { allowed: false, reason: "Missing agent record." };
  if (agent.excluded || agent.relation === "container") {
    return { allowed: false, reason: "Container-wrapped agent is excluded." };
  }
  if (status === "working" || status === "blocked") {
    return { allowed: false, reason: `Agent is currently ${status}; never interrupt active work.` };
  }
  if (!agent.needsRestart) {
    return { allowed: false, reason: "Agent is already running the current disk binary." };
  }
  if (status !== "idle" && status !== "done" && status !== "waiting" && status !== "") {
    return { allowed: false, reason: `Agent status "${status}" is not idle/done.` };
  }
  return { allowed: true, reason: "" };
}

export function filterRestartableIdleAgents(agents) {
  if (!Array.isArray(agents)) return [];
  return agents.filter((a) => evaluateRestartEligibility(a).allowed);
}

const KEEP_FLAGS = {
  claude: {
    flags: ["--dangerously-skip-permissions", "--verbose"],
    valued: ["--model", "--permission-mode", "--add-dir", "--agent"],
  },
  codex: {
    flags: ["--dangerously-bypass-approvals-and-sandbox", "--yolo", "--search"],
    valued: ["--model", "-m", "--profile", "-p", "--sandbox", "-s"],
  },
};

function keptArgs(argv, cli) {
  const spec = KEEP_FLAGS[cli];
  if (!spec || !Array.isArray(argv)) return [];
  const out = [];
  for (let i = 1; i < argv.length; i++) {
    if (spec.flags.includes(argv[i])) out.push(argv[i]);
    else if (spec.valued.includes(argv[i]) && i + 1 < argv.length) out.push(argv[i], argv[++i]);
  }
  return out;
}

const shellQuote = (s) => (/^[\w@%+=:,./-]+$/.test(String(s)) ? String(s) : `'${String(s).replace(/'/g, `'\\''`)}'`);

// Strictly requires a proven exact CLI session ID before emitting an automated resume command.
// Never guesses `--continue` or `--last`.
export function buildSafeResumePlan(agent, sessionId, binPath = "") {
  const cli = agent?.cli;
  const cleanSession = typeof sessionId === "string" && /^[0-9A-Za-z._-]{8,}$/.test(sessionId.trim()) ? sessionId.trim() : null;
  const targetBin = binPath || cli;
  const cwdPart = agent?.cwd ? `cd ${shellQuote(agent.cwd)} && ` : "";

  if (cleanSession && cli === "claude") {
    const argv = [targetBin, ...keptArgs(agent.argv, "claude"), "--resume", cleanSession];
    return {
      mode: "resume",
      sessionId: cleanSession,
      exitKeys: ["/exit", "enter"],
      command: `${cwdPart}${argv.map(shellQuote).join(" ")}`,
    };
  }

  if (cleanSession && cli === "codex") {
    const argv = [targetBin, "resume", "--no-daemon", ...keptArgs(agent.argv, "codex"), cleanSession];
    return {
      mode: "resume",
      sessionId: cleanSession,
      exitKeys: ["/quit", "enter"],
      command: `${cwdPart}${argv.map(shellQuote).join(" ")}`,
    };
  }

  const exitHint = cli === "claude" ? "/exit" : cli === "codex" ? "/quit" : "Ctrl-C / exit";
  return {
    mode: "manual-guide",
    sessionId: null,
    reason: "Exact CLI session ID could not be proven; never guessing --continue.",
    guidance: `Focused ${agent?.address || "terminal"}. Exit (${exitHint}) and restart ${cli || "CLI"} manually to pick up the new binary.`,
  };
}

export function filterCandidateAddresses({ herdrAgents = [], herdrTerminals = [], hcList = [] } = {}) {
  const out = new Set();
  for (const a of herdrAgents || []) {
    if (a?.address) out.add(a.address);
  }
  for (const t of herdrTerminals || []) {
    if (!t?.address) continue;
    const prog = t.program || {};
    if (prog.agent || cliKeyFromArgvOrApp(prog.agent || prog.name || "", prog.argv?.[0], prog.argv)) {
      out.add(t.address);
    }
  }
  for (const item of hcList || []) {
    if (!item?.address) continue;
    const app = item.status?.app || "";
    const agent = item.agent || "";
    if (agent || cliKeyFromArgvOrApp(app)) {
      out.add(item.address);
    }
  }
  return [...out];
}

export function mergeRunningAgents({
  herdrAgents = [],
  herdrTerminals = [],
  hcList = [],
  hcDetailsByAddr = {},
  procByMachine = {},
  cliRecordsByMachine = {},
  spaceNames = {},
  tabNames = {},
}) {
  const byAddr = new Map();

  for (const t of herdrTerminals || []) {
    if (!t?.address) continue;
    byAddr.set(t.address, {
      address: t.address,
      machine: machineOf(t.address),
      pane: t.pane || null,
      space: t.space || null,
      tab: t.tab || null,
      space_name: t.space_name || null,
      tab_name: t.tab_name || null,
      status: t.status || "",
      app: t.program?.agent || t.program?.name || "",
      argv: t.program?.argv || [],
      pid: t.program?.pid || null,
      cwd: t.cwd || "",
    });
  }

  for (const a of herdrAgents || []) {
    if (!a?.address) continue;
    const prev = byAddr.get(a.address) || { address: a.address, machine: machineOf(a.address) };
    byAddr.set(a.address, {
      ...prev,
      pane: a.pane ?? prev.pane ?? null,
      space: a.space ?? prev.space ?? null,
      tab: a.tab ?? prev.tab ?? null,
      space_name: a.space_name ?? prev.space_name ?? null,
      tab_name: a.tab_name ?? prev.tab_name ?? null,
      status: a.status ?? prev.status ?? "",
      app: a.agent || a.app || a.kind || prev.app || "",
      cwd: a.cwd || prev.cwd || "",
    });
  }

  for (const item of hcList || []) {
    if (!item?.address) continue;
    const prev = byAddr.get(item.address) || { address: item.address, machine: machineOf(item.address) };
    byAddr.set(item.address, {
      ...prev,
      space: item.labels?.["herdr.space"] ?? prev.space ?? null,
      tab: item.labels?.["herdr.tab"] ?? prev.tab ?? null,
      status: item.status?.state ?? prev.status ?? "",
      app: item.status?.app || prev.app || "",
      cwd: item.cwd || prev.cwd || "",
    });
  }

  for (const [addr, detail] of Object.entries(hcDetailsByAddr || {})) {
    if (!detail) continue;
    const prev = byAddr.get(addr) || { address: addr, machine: machineOf(addr) };
    const fg = detail.foreground || null;
    byAddr.set(addr, {
      ...prev,
      space: detail.labels?.["herdr.space"] ?? prev.space ?? null,
      tab: detail.labels?.["herdr.tab"] ?? prev.tab ?? null,
      status: detail.status?.state ?? prev.status ?? "",
      app: detail.status?.app || fg?.name || prev.app || "",
      argv: fg?.argv || prev.argv || [],
      pid: fg?.pid ?? prev.pid ?? null,
      cwd: fg?.cwd || detail.cwd || prev.cwd || "",
      state: detail.state || "live",
    });
  }

  const out = [];
  for (const entry of byAddr.values()) {
    if (entry.state && entry.state !== "live") continue;
    const cli = cliKeyFromArgvOrApp(entry.app, entry.argv?.[0], entry.argv);
    if (!cli) continue; // skip ordinary shells or non-managed programs

    const machineKey = entry.machine || LOCAL_MACHINE;
    const machineClis = cliRecordsByMachine[machineKey] || {};
    const cliRecord = machineClis[cli] || null;
    const machineProcs = procByMachine[machineKey]?.byPid || {};
    const procInfo = entry.pid != null ? machineProcs[String(entry.pid)] || null : null;

    const runtime = classifyAgentRuntime({ cli, procInfo, cliRecord });
    const status = String(entry.status || "idle").toLowerCase();
    const spaceName = (entry.space && spaceNames?.[entry.space]) || entry.space_name || null;
    const tabName = (entry.tab && tabNames?.[entry.tab]) || entry.tab_name || null;
    const record = {
      address: entry.address,
      machine: machineKey,
      pane: entry.pane || null,
      space: entry.space || null,
      tab: entry.tab || null,
      spaceName,
      tabName,
      space_name: spaceName,
      tab_name: tabName,
      cli,
      status,
      pid: entry.pid || null,
      argv: entry.argv || [],
      cwd: entry.cwd || "",
      exePath: procInfo?.exePath || "",
      ...runtime,
    };
    const elig = evaluateRestartEligibility(record);
    record.canRestart = elig.allowed;
    record.restartBlockedReason = elig.reason;
    out.push(record);
  }

  return out.sort((a, b) => {
    const aLocal = a.machine === LOCAL_MACHINE;
    const bLocal = b.machine === LOCAL_MACHINE;
    if (aLocal !== bLocal) return aLocal ? -1 : 1;
    if (a.machine !== b.machine) return a.machine.localeCompare(b.machine);
    if (a.needsRestart !== b.needsRestart) return a.needsRestart ? -1 : 1;
    return a.address.localeCompare(b.address);
  });
}

// Safely parse local Magpie update state files (~/.config/magpie/*) for banner notice only.
export function parseMagpieUpdateState({ lastVersionRaw = null, updateBehindRaw = null, pluginUpdatesRaw = null, nowMs = Date.now() } = {}) {
  let current = null;
  let latest = null;
  let coreHushed = false;
  let pluginsBehind = 0;

  if (typeof lastVersionRaw === "string" && lastVersionRaw.trim()) {
    const trimmed = lastVersionRaw.trim();
    try {
      const parsed = JSON.parse(trimmed);
      current = typeof parsed === "string" ? parsed : parsed?.version || null;
    } catch {
      current = trimmed.split(/\r?\n/)[0].trim() || null;
    }
  }

  if (typeof updateBehindRaw === "string" && updateBehindRaw.trim()) {
    try {
      const data = JSON.parse(updateBehindRaw);
      if (data && typeof data === "object") {
        current = data.base || data.current || data.installed || data.local || current;
        latest = data.urgent || data.latest || data.available || data.remote || data.version || null;
        if (typeof data.hushed === "string" && data.hushed.trim()) {
          const hushedMs = Date.parse(data.hushed);
          if (Number.isFinite(hushedMs) && hushedMs > nowMs) coreHushed = true;
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  if (typeof pluginUpdatesRaw === "string" && pluginUpdatesRaw.trim()) {
    try {
      const data = JSON.parse(pluginUpdatesRaw);
      if (data && typeof data === "object" && !Array.isArray(data) && "waiting" in data) {
        const w = data.waiting;
        if (Array.isArray(w)) pluginsBehind = w.length;
        else if (w && typeof w === "object") pluginsBehind = Object.keys(w).length;
        else if (typeof w === "number" && w > 0) pluginsBehind = w;
        else if (typeof w === "string" && w.trim()) pluginsBehind = 1;
      } else if (Array.isArray(data)) {
        pluginsBehind = data.length;
      } else if (Array.isArray(data?.updates)) {
        pluginsBehind = data.updates.length;
      } else if (Array.isArray(data?.plugins)) {
        pluginsBehind = data.plugins.filter((p) => p?.behind || p?.updateAvailable || p?.latest).length;
      } else if (typeof data?.count === "number") {
        pluginsBehind = data.count;
      }
    } catch {
      // ignore malformed JSON
    }
  }

  const coreBehind = Boolean(!coreHushed && current && latest && isNewerVersion(latest, current));
  if (!coreBehind && pluginsBehind <= 0) return null;

  const parts = [];
  if (coreBehind) parts.push(`magpie ${current} → ${latest}`);
  if (pluginsBehind > 0) parts.push(`${pluginsBehind} plugin update${pluginsBehind > 1 ? "s" : ""}`);

  return {
    hasUpdate: true,
    current,
    latest,
    pluginsBehind,
    summary: parts.join(" · "),
  };
}
