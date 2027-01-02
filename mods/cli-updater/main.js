import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle, Scrollbar } from "gpui-base";
import {
  agents,
  appHome,
  checking,
  closeOverlay,
  exec,
  hc,
  home,
  machines,
  nextCommand,
  notify,
  openOverlay,
  props,
  readTextFile,
  run,
  setShared,
  settings,
  shared,
  spaces,
  terminals,
  theme,
  writeTextFile,
} from "herdr";
import {
  CLI_ORDER,
  CLIS,
  buildUpdatePlan,
  classifyInstall,
  isNewerVersion,
  normalizeOsArch,
  parseUpstreamResponse,
  upstreamSpec,
} from "./lib/catalog.js";
import {
  LOCAL_MACHINE,
  buildSafeResumePlan,
  evaluateRestartEligibility,
  filterCandidateAddresses,
  filterRestartableIdleAgents,
  machineOf,
  mergeRunningAgents,
  parseDarwinBatchProbe,
  parseLinuxBatchProbe,
  parseMagpieUpdateState,
  sortMachinesLocalFirst,
} from "./lib/runtime.js";
import {
  SUMMARY_SHARED_KEY,
  appendLog,
  computeSummary,
  dialogSize,
  isAutoUpdateEnabled,
  isHushed,
  loadState,
  serializeState,
  toggleAutoUpdate,
  toggleHush,
} from "./lib/state.js";

const SNAPSHOT_PATH = "/data/cli-updates.json";
const SNAPSHOT_SHARED_KEY = "cli-updater.snapshot";
const AGENT_POLL_MS = 60 * 1000;
const INITIAL_DELAY_MS = 4000;
const ICON_PATH = "mods/cli-updater/icon.svg";

const q = (s) => `'${String(s ?? "").replace(/'/g, `'\\''`)}'`;

async function runBatched(items, limit, fn) {
  const out = new Array(items.length);
  const step = Math.max(1, limit || 1);
  for (let i = 0; i < items.length; i += step) {
    const slice = items.slice(i, i + step);
    const res = await Promise.all(slice.map((item, idx) => fn(item, i + idx)));
    for (let j = 0; j < res.length; j++) out[i + j] = res[j];
  }
  return out;
}

function machineOpts(machineKey, timeout = 15000) {
  return machineKey && machineKey !== LOCAL_MACHINE
    ? { on: machineKey, timeout }
    : { timeout };
}

function formatAge(ts, nowMs = Date.now()) {
  if (!ts) return "never";
  const sec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 48) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

// Single batched shell probe per machine for all 4 CLIs.
// Handles non-interactive PATH by probing $HOME/.local/bin, $HOME/.opencode/bin, /opt/homebrew/bin, /usr/local/bin.
function buildMachineProbeScript() {
  return [
    'H="${HOME:-$(eval echo ~)}"',
    'OS="$(uname -s 2>/dev/null || echo unknown)"',
    'ARCH="$(uname -m 2>/dev/null || echo unknown)"',
    'UIDV="$(id -u 2>/dev/null || echo 1000)"',
    'printf "META|%s|%s|%s|%s\\n" "$H" "$OS" "$ARCH" "$UIDV"',
    'export PATH="$H/.local/bin:$H/.opencode/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
    'stat_inode() {',
    '  if [ "$OS" = "Darwin" ]; then stat -L -f "%i" "$1" 2>/dev/null || stat -f "%i" "$1" 2>/dev/null || true',
    '  else stat -L -c "%i" "$1" 2>/dev/null || stat -c "%i" "$1" 2>/dev/null || true; fi',
    '}',
    'real_path() {',
    '  if command -v realpath >/dev/null 2>&1; then realpath "$1" 2>/dev/null || printf "%s" "$1"',
    '  elif command -v python3 >/dev/null 2>&1; then python3 -c "import os,sys; print(os.path.realpath(sys.argv[1]))" "$1" 2>/dev/null || printf "%s" "$1"',
    '  else readlink "$1" 2>/dev/null || printf "%s" "$1"; fi',
    '}',
    'probe_one() {',
    '  KEY="$1"; shift',
    '  FOUND=""',
    '  ENTRY=""',
    '  for P in "$@"; do',
    '    if [ -n "$P" ] && [ -x "$P" ] && [ ! -d "$P" ]; then',
    '      [ -z "$ENTRY" ] && ENTRY="$P"',
    '      case ":$FOUND:" in *":$P:"*) ;; *) FOUND="${FOUND:+$FOUND:}$P" ;; esac',
    '    fi',
    '  done',
    '  CV="$(command -v "$KEY" 2>/dev/null || true)"',
    '  if [ -n "$CV" ] && [ -x "$CV" ] && [ ! -d "$CV" ]; then',
    '    [ -z "$ENTRY" ] && ENTRY="$CV"',
    '    case ":$FOUND:" in *":$CV:"*) ;; *) FOUND="${FOUND:+$FOUND:}$CV" ;; esac',
    '  fi',
    '  printf "CLI_START|%s\\n" "$KEY"',
    '  printf "ENTRY|%s\\n" "$ENTRY"',
    '  printf "FOUND|%s\\n" "$FOUND"',
    '  if [ -n "$ENTRY" ]; then',
    '    RP="$(real_path "$ENTRY")"',
    '    INO="$(stat_inode "$ENTRY")"',
    '    printf "REAL|%s\\n" "$RP"',
    '    printf "INODE|%s\\n" "$INO"',
    '    HEAD_B64="$(head -c 1024 "$ENTRY" 2>/dev/null | base64 | tr -d "\\r\\n")"',
    '    printf "HEAD|%s\\n" "$HEAD_B64"',
    '    IS_CONT="$(head -c 1024 "$ENTRY" 2>/dev/null | grep -Eiq "(docker|podman|nerdctl)[[:space:]]+(exec|run)|kubectl[[:space:]]+exec" && echo 1 || echo 0)"',
    '    if [ "$IS_CONT" = "0" ]; then',
    '      VER="$("$ENTRY" --version 2>&1 | head -n 3 | tr "\\r\\n" "  ")"',
    '      printf "VER|%s\\n" "$VER"',
    '    fi',
    '  fi',
    '  if [ "$KEY" = "agy" ] && [ -x "$H/.local/bin/agy_cli" ]; then',
    '    printf "AGY_CLI|%s|%s\\n" "$H/.local/bin/agy_cli" "$(stat_inode "$H/.local/bin/agy_cli")"',
    '  fi',
    '  if [ "$KEY" = "opencode" ] && [ -x "$H/.opencode/bin/opencode" ]; then',
    '    printf "OC_STANDALONE|%s|%s\\n" "$(real_path "$H/.opencode/bin/opencode")" "$(stat_inode "$H/.opencode/bin/opencode")"',
    '  fi',
    '  printf "CLI_END|%s\\n" "$KEY"',
    '}',
    'probe_one claude "$H/.local/bin/claude" "/opt/homebrew/bin/claude" "/usr/local/bin/claude"',
    'probe_one codex "$H/.local/bin/codex" "/opt/homebrew/bin/codex" "/usr/local/bin/codex"',
    'probe_one agy "$H/.local/bin/agy" "$H/.local/bin/agy_cli" "/opt/homebrew/bin/agy" "/usr/local/bin/agy"',
    'probe_one opencode "$H/.opencode/bin/opencode" "$H/.local/bin/opencode" "/opt/homebrew/bin/opencode" "/usr/local/bin/opencode"',
  ].join("\n");
}

function decodeBase64Safe(b64) {
  if (!b64) return "";
  try {
    if (typeof atob === "function") return atob(b64);
  } catch {}
  try {
    if (typeof Buffer !== "undefined") return Buffer.from(b64, "base64").toString("utf8");
  } catch {}
  return "";
}

function parseMachineProbeOutput(stdout) {
  const meta = { home: "", os: "", arch: "", osArch: null, isRoot: false };
  const rawClis = {};
  let cur = null;

  for (const rawLine of String(stdout || "").split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line) continue;
    if (line.startsWith("META|")) {
      const parts = line.split("|");
      meta.home = parts[1] || "";
      meta.os = parts[2] || "";
      meta.arch = parts[3] || "";
      meta.isRoot = parts[4] === "0";
      meta.osArch = normalizeOsArch(meta.os, meta.arch);
      continue;
    }
    if (line.startsWith("CLI_START|")) {
      const key = line.slice("CLI_START|".length).trim();
      cur = {
        key,
        entry: "",
        foundPaths: [],
        realPath: "",
        inode: null,
        headText: "",
        versionOutput: "",
        agyCliPath: "",
        agyCliInode: null,
        standaloneRealPath: "",
        standaloneInode: null,
      };
      rawClis[key] = cur;
      continue;
    }
    if (line.startsWith("CLI_END|")) {
      cur = null;
      continue;
    }
    if (!cur) continue;
    const sep = line.indexOf("|");
    if (sep <= 0) continue;
    const tag = line.slice(0, sep);
    const val = line.slice(sep + 1);
    if (tag === "ENTRY") cur.entry = val.trim();
    else if (tag === "FOUND") cur.foundPaths = val.split(":").map((s) => s.trim()).filter(Boolean);
    else if (tag === "REAL") cur.realPath = val.trim();
    else if (tag === "INODE") cur.inode = val.trim() || null;
    else if (tag === "HEAD") cur.headText = decodeBase64Safe(val.trim());
    else if (tag === "VER") cur.versionOutput = val.trim();
    else if (tag === "AGY_CLI") {
      const [p, ino] = val.split("|");
      cur.agyCliPath = (p || "").trim();
      cur.agyCliInode = (ino || "").trim() || null;
    } else if (tag === "OC_STANDALONE") {
      const [p, ino] = val.split("|");
      cur.standaloneRealPath = (p || "").trim();
      cur.standaloneInode = (ino || "").trim() || null;
    }
  }

  const clis = {};
  for (const key of CLI_ORDER) {
    clis[key] = classifyInstall(key, rawClis[key] || {});
  }
  return { meta, clis };
}

function buildBatchProcScript(osArch, pids, diskPaths) {
  const cleanPids = pids.map((p) => String(p)).filter((p) => /^\d+$/.test(p));
  const cleanPaths = [...new Set((diskPaths || []).filter(Boolean))];
  const isDarwin = String(osArch || "").startsWith("darwin");

  if (isDarwin) {
    const statCmd = cleanPaths.length
      ? `stat -L -f '%i %N' ${cleanPaths.map(q).join(" ")} 2>/dev/null || true`
      : "true";
    return [
      'echo "---LSOF---"',
      cleanPids.length ? `lsof -a -p ${cleanPids.join(",")} -d txt -Fn 2>/dev/null || true` : "true",
      'echo "---STAT---"',
      statCmd,
    ].join("\n");
  }

  const statCmd = cleanPaths.length
    ? `stat -L -c '%i %N' ${cleanPaths.map(q).join(" ")} 2>/dev/null | sed "s/'//g" || true`
    : "true";
  return [
    'echo "---PROC---"',
    cleanPids.length
      ? `for p in ${cleanPids.join(" ")}; do exe="$(readlink "/proc/$p/exe" 2>/dev/null || true)"; ino="$(stat -L -c '%i' "/proc/$p/exe" 2>/dev/null || true)"; [ -n "$exe" ] && printf "%s|%s|%s\\n" "$p" "$ino" "$exe"; done`
      : "true",
    'echo "---STAT---"',
    statCmd,
  ].join("\n");
}

function badgeColors(relation, t) {
  if (relation === "replaced" || relation === "older") return { fg: t.ansi3 ?? t.accent, bg: t.raised };
  if (relation === "same") return { fg: t.ansi2 ?? t.foreground, bg: t.raised };
  if (relation === "container") return { fg: t.dim, bg: t.raised };
  return { fg: t.muted, bg: t.raised };
}

function relationText(relation) {
  if (relation === "replaced") return "Old binary (restart needed)";
  if (relation === "older") return "Older than disk";
  if (relation === "same") return "Up to date";
  if (relation === "container") return "Container (excluded)";
  return "Unknown";
}

function statusColor(status, t) {
  if (status === "working" || status === "blocked") return t.ansi3 ?? t.accent;
  if (status === "idle" || status === "done") return t.ansi2 ?? t.muted;
  return t.dim;
}

export default class CliUpdater extends View {
  init(_, cx) {
    const p = props() ?? {};
    this.isDialog = p.view === "dialog" || Boolean(p.overlay);
    this.tab = p.tab || "agents"; // "agents" | "clis"
    this.agentFilter = "all"; // "all" | "restart" | <machine>
    this.state = loadState(p.state || shared(SNAPSHOT_SHARED_KEY)?.state || null, settings?.() || {});
    this.runningAgents = Array.isArray(p.runningAgents)
      ? p.runningAgents
      : Array.isArray(shared(SNAPSHOT_SHARED_KEY)?.runningAgents)
        ? shared(SNAPSHOT_SHARED_KEY).runningAgents
        : [];
    this.busy = Boolean(p.busy);
    this.busyKeys = new Set();
    this.pendingConfirm = null; // { kind: "restart-one" | "restart-idle" | "upgrade-all", agent?, count?, label }
    this.guidance = null; // { address, message }
    this.resolvedHomes = new Map();
    this.scroll = checking() ? null : ScrollHandle.new();
    this.cliScroll = checking() ? null : ScrollHandle.new();

    if (checking()) return;

    if (this.isDialog) {
      // Dialog instance reads persisted state and refreshes running agents on open.
      cx.spawn(async (cx) => {
        await this.loadPersisted();
        await this.refreshRunningAgents(cx);
        if (!this.state.checkedAt) {
          await this.checkAll(cx, { includeUpstream: true });
        }
        cx.notify();
      });
      return;
    }

    // Main background instance: read-only delayed initial check + periodic timers.
    cx.spawn(async (cx) => {
      await this.loadPersisted();
      this.publishShared();
      await cx.sleep(INITIAL_DELAY_MS);
      await this.checkAll(cx, { includeUpstream: true });
    });

    cx.timer.every(AGENT_POLL_MS, (cx) => {
      if (this.busy) return;
      const intervalMs = Math.max(1, this.state?.config?.checkIntervalHours || 6) * 3600 * 1000;
      const dueUpstream = !this.state.checkedAt || Date.now() - this.state.checkedAt >= intervalMs;
      if (dueUpstream) this.checkAll(cx, { includeUpstream: true });
      else this.refreshRunningAgents(cx);
    });

    cx.spawn(async (cx) => {
      for (;;) {
        const cmd = await nextCommand();
        if (cmd === "open") this.open();
        else if (cmd === "refresh") this.checkAll(cx, { includeUpstream: true });
        else if (cmd === "refresh-agents") this.refreshRunningAgents(cx);
      }
    });
  }

  close() {
    try { this.scroll?.release?.(); } catch {}
    try { this.cliScroll?.release?.(); } catch {}
    this.scroll = null;
    this.cliScroll = null;
  }

  open() {
    const vp = globalThis.window?.viewport_size?.() ?? this.viewport;
    const { width, height } = dialogSize(vp);
    openOverlay({
      mod: "cli-updater",
      kind: "dialog",
      width,
      height,
      props: {
        view: "dialog",
        tab: "agents",
        state: this.state,
        runningAgents: this.runningAgents,
        busy: this.busy,
      },
    });
  }

  async loadPersisted() {
    try {
      const raw = await readTextFile(appHome() + SNAPSHOT_PATH).catch(() => null);
      if (raw) this.state = loadState(raw, settings?.() || {});
    } catch {}
  }

  async savePersisted() {
    if (checking()) return;
    try {
      const file = appHome() + SNAPSHOT_PATH;
      const prev = await readTextFile(file).catch(() => null);
      await writeTextFile(file, serializeState(this.state), prev);
    } catch {}
  }

  publishShared() {
    const summary = computeSummary(this.state, this.runningAgents, this.busy);
    setShared(SUMMARY_SHARED_KEY, summary);
    setShared(SNAPSHOT_SHARED_KEY, {
      state: this.state,
      runningAgents: this.runningAgents,
      summary,
      at: Date.now(),
    });
  }

  onlineMachineKeys() {
    const remotes = (machines?.() || [])
      .filter((m) => m && m.name && m.online !== false && m.layout !== "unavailable")
      .map((m) => m.name);
    return sortMachinesLocalFirst([LOCAL_MACHINE, ...new Set(remotes)]);
  }

  async fetchUpstreamFor(cliKey, opts = {}) {
    const spec = upstreamSpec(cliKey, opts);
    if (!spec) return null;
    const args = ["-fsSL", "--max-time", "10"];
    for (const [k, v] of Object.entries(spec.headers || {})) {
      args.push("-H", `${k}: ${v}`);
    }
    args.push("--", spec.url);
    const r = await exec("curl", args, { timeout: 12000 }).catch(() => null);
    if (!r || r.code !== 0 || !r.stdout) {
      return { version: null, checkedAt: Date.now(), error: "Upstream fetch failed" };
    }
    const parsed = parseUpstreamResponse(cliKey, r.stdout, {
      claudeChannel: this.state.config.claudeChannel,
    });
    return { ...parsed, checkedAt: Date.now() };
  }

  async refreshMagpieNotice() {
    const h = (this.resolvedHomes.get(LOCAL_MACHINE) || home?.() || "").replace(/\/+$/, "");
    if (!h) return;
    const base = `${h}/.config/magpie`;
    const [lastVersionRaw, updateBehindRaw, pluginUpdatesRaw] = await Promise.all([
      readTextFile(`${base}/last-version`).catch(() => null),
      readTextFile(`${base}/update-behind.json`).catch(() => null),
      readTextFile(`${base}/plugin-updates.json`).catch(() => null),
    ]);
    this.state.magpieNotice = parseMagpieUpdateState({ lastVersionRaw, updateBehindRaw, pluginUpdatesRaw });
  }

  async probeMachine(machineKey) {
    const script = buildMachineProbeScript();
    const r = await exec("sh", ["-c", script], machineOpts(machineKey, 20000)).catch(() => null);
    if (!r || r.code !== 0 || !r.stdout) {
      const prev = this.state.machines[machineKey];
      return prev ? { ...prev, online: false, error: "Probe failed" } : null;
    }
    const { meta, clis } = parseMachineProbeOutput(r.stdout);
    if (meta.home) this.resolvedHomes.set(machineKey, meta.home);
    return {
      name: machineKey,
      osArch: meta.osArch || (machineKey === LOCAL_MACHINE ? "darwin_arm64" : "linux_amd64"),
      home: meta.home || "",
      isRoot: Boolean(meta.isRoot),
      online: true,
      checkedAt: Date.now(),
      clis,
    };
  }

  applyUpstreamToMachines() {
    const up = this.state.upstream || {};
    for (const m of Object.values(this.state.machines || {})) {
      if (!m?.clis) continue;
      for (const cli of CLI_ORDER) {
        const rec = m.clis[cli];
        if (!rec) continue;
        const key = cli === "agy" ? `agy:${m.osArch || "darwin_arm64"}` : cli;
        const info = up[key];
        rec.latest = info?.version || rec.latest || null;
        rec.upstreamError = info?.error || null;
        if (cli === "claude") rec.channel = this.state.config.claudeChannel;
      }
    }
  }

  async checkAll(cx, { includeUpstream = true } = {}) {
    if (checking() || this.busy) return;
    this.busy = true;
    this.publishShared();
    cx?.notify?.();

    try {
      const keys = this.onlineMachineKeys();
      const probed = await runBatched(keys, 2, (k) => this.probeMachine(k));
      for (let i = 0; i < keys.length; i++) {
        if (probed[i]) this.state.machines[keys[i]] = probed[i];
      }

      if (includeUpstream) {
        const osArches = [...new Set(
          Object.values(this.state.machines)
            .map((m) => m?.osArch)
            .filter(Boolean)
        )];
        if (!osArches.length) osArches.push("darwin_arm64");

        const upstreamJobs = [
          { key: "claude", fn: () => this.fetchUpstreamFor("claude", { claudeChannel: this.state.config.claudeChannel }) },
          { key: "codex", fn: () => this.fetchUpstreamFor("codex") },
          { key: "opencode", fn: () => this.fetchUpstreamFor("opencode") },
          ...osArches.map((osArch) => ({
            key: `agy:${osArch}`,
            fn: () => this.fetchUpstreamFor("agy", { osArch }),
          })),
        ];
        const results = await runBatched(upstreamJobs, 2, (job) => job.fn());
        upstreamJobs.forEach((job, idx) => {
          if (results[idx]) this.state.upstream[job.key] = results[idx];
        });
      }

      this.applyUpstreamToMachines();
      await this.refreshMagpieNotice();
      this.state.checkedAt = Date.now();
      await this.refreshRunningAgents(cx, { internal: true });
      await this.savePersisted();
    } finally {
      this.busy = false;
      this.publishShared();
      cx?.notify?.();
    }
  }

  async refreshRunningAgents(cx, { internal = false } = {}) {
    if (checking()) return;
    try {
      const herdrAgents = agents?.() || [];
      const herdrTerminals = terminals?.() || [];
      const lsRes = await hc(["ls", "--json"]).catch(() => null);
      let hcList = [];
      try {
        hcList = JSON.parse(lsRes?.stdout || "{}").terminals || [];
      } catch {}

      // Filter candidate terminals before calling hc get (skip ordinary zsh/ssh shells)
      const addrList = filterCandidateAddresses({ herdrAgents, herdrTerminals, hcList });

      // Fetch foreground PID/argv/status via hc get --json with low concurrency (<= 3)
      const hcDetailsByAddr = {};
      await runBatched(addrList, 3, async (addr) => {
        const r = await hc(["get", "--json", addr]).catch(() => null);
        if (!r || r.code !== 0 || !r.stdout) return;
        try {
          hcDetailsByAddr[addr] = JSON.parse(r.stdout);
        } catch {}
      });

      // Group candidate PIDs by machine (one batch exec per machine, concurrency <= 2)
      const pidsByMachine = new Map();
      for (const [addr, detail] of Object.entries(hcDetailsByAddr)) {
        const pid = detail?.foreground?.pid;
        if (!pid || detail.state !== "live") continue;
        const mKey = machineOf(addr);
        if (!pidsByMachine.has(mKey)) pidsByMachine.set(mKey, new Set());
        pidsByMachine.get(mKey).add(String(pid));
      }

      const procByMachine = {};
      await runBatched([...pidsByMachine.entries()], 2, async ([mKey, pidSet]) => {
        const mState = this.state.machines?.[mKey];
        if (mState && mState.online === false) return;
        const osArch = mState?.osArch || (mKey === LOCAL_MACHINE ? "darwin_arm64" : "linux_amd64");
        const diskPaths = Object.values(mState?.clis || {})
          .flatMap((c) => [c?.realPath, c?.entry])
          .filter(Boolean);
        const script = buildBatchProcScript(osArch, [...pidSet], diskPaths);
        const r = await exec("sh", ["-c", script], machineOpts(mKey, 15000)).catch(() => null);
        if (!r || r.code !== 0) return;
        procByMachine[mKey] = String(osArch).startsWith("darwin")
          ? parseDarwinBatchProbe(r.stdout)
          : parseLinuxBatchProbe(r.stdout);
      });

      const cliRecordsByMachine = {};
      for (const [mKey, m] of Object.entries(this.state.machines || {})) {
        cliRecordsByMachine[mKey] = m?.clis || {};
      }

      const spaceNames = {};
      const tabNames = {};
      for (const sp of spaces?.() || []) {
        if (sp?.id && sp?.name) spaceNames[sp.id] = sp.name;
        for (const tb of sp?.tabs || []) {
          if (tb?.id && tb?.name) tabNames[tb.id] = tb.name;
        }
      }

      this.runningAgents = mergeRunningAgents({
        herdrAgents,
        herdrTerminals,
        hcList,
        hcDetailsByAddr,
        procByMachine,
        cliRecordsByMachine,
        spaceNames,
        tabNames,
      });
      this.state.agentsCheckedAt = Date.now();
      this.publishShared();
      if (!internal) cx?.notify?.();
    } catch {}
  }

  focusAgent(agent) {
    if (!agent) return;
    if (agent.pane) run("pane.focus", { pane: agent.pane });
    else if (agent.address) run("terminal.peek", { terminal: agent.address });
  }

  async resolveProvenSessionId(agent) {
    const on = agent.machine && agent.machine !== LOCAL_MACHINE ? agent.machine : null;
    const mHome = this.resolvedHomes.get(agent.machine) || this.state.machines?.[agent.machine]?.home || (on ? "" : home?.() || "");

    if (agent.cli === "claude" && agent.pid && mHome) {
      const raw = await readTextFile(`${mHome.replace(/\/+$/, "")}/.claude/sessions/${agent.pid}.json`, on ? { on } : undefined).catch(() => null);
      if (raw) {
        try {
          const id = JSON.parse(raw)?.sessionId;
          if (typeof id === "string" && id.trim()) return id.trim();
        } catch {}
      }
      return null;
    }

    if (agent.cli === "codex" && agent.pid) {
      const r = await exec(
        "sh",
        ["-c", `pids="$(pgrep -P ${Number(agent.pid)} 2>/dev/null | tr '\\n' ',')" ; lsof -p "${Number(agent.pid)},${"${pids%,}"}" -Fn 2>/dev/null || true`],
        machineOpts(agent.machine, 8000)
      ).catch(() => null);
      const matches = [...String(r?.stdout || "").matchAll(/rollout-[^\n]*?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl/g)];
      const unique = [...new Set(matches.map((m) => m[1]))];
      return unique.length === 1 ? unique[0] : null;
    }

    return null;
  }

  async executeRestartOne(agent, cx) {
    if (checking() || !agent) return { restarted: false, guided: false };
    const key = `restart:${agent.address}`;
    if (this.busyKeys.has(key)) return { restarted: false, guided: false };
    this.busyKeys.add(key);
    cx?.notify?.();

    try {
      // Mandatory live status re-check before touching any terminal.
      const liveRes = await hc(["get", "--json", agent.address]).catch(() => null);
      let live = null;
      try { live = liveRes?.code === 0 ? JSON.parse(liveRes.stdout) : null; } catch {}
      const liveStatus = live?.status?.state ?? agent.status;
      const elig = evaluateRestartEligibility(agent, liveStatus);
      if (!elig.allowed) {
        appendLog(this.state, {
          level: "warning",
          machine: agent.machine,
          cli: agent.cli,
          action: "restart-skipped",
          message: `${agent.address}: ${elig.reason}`,
        });
        notify({ title: "CLI Updater", body: `${agent.address}: ${elig.reason}`, level: "warning" });
        await this.savePersisted();
        return { restarted: false, guided: false };
      }

      const sessionId = await this.resolveProvenSessionId(agent);
      const binPath = this.state.machines?.[agent.machine]?.clis?.[agent.cli]?.entry || agent.cli;
      const plan = buildSafeResumePlan(agent, sessionId, binPath);

      if (plan.mode !== "resume") {
        // Never guess --continue: focus terminal and guide user instead.
        this.focusAgent(agent);
        this.guidance = { address: agent.address, message: plan.guidance };
        appendLog(this.state, {
          level: "info",
          machine: agent.machine,
          cli: agent.cli,
          action: "restart-manual-guide",
          message: `${agent.address}: ${plan.reason}`,
        });
        notify({ title: "Manual Restart Recommended", body: plan.guidance, level: "info" });
        await this.savePersisted();
        return { restarted: false, guided: true };
      }

      // Graceful exit via keys, wait for idle shell, then send exact resume command.
      await hc(["keys", agent.address, ...plan.exitKeys]).catch(() => null);
      let becameIdle = false;
      for (let i = 0; i < 20; i++) {
        await cx.sleep(400);
        const check = await hc(["get", "--json", agent.address]).catch(() => null);
        if (check?.code === 0) {
          try {
            const g = JSON.parse(check.stdout);
            if (g.state === "live" && g.foreground && g.foreground.pid === g.pid) {
              becameIdle = true;
              break;
            }
          } catch {}
        }
      }

      if (!becameIdle) {
        this.focusAgent(agent);
        const msg = `${agent.address} did not return to shell prompt after exit; focused terminal for manual restart.`;
        this.guidance = { address: agent.address, message: msg };
        appendLog(this.state, { level: "warning", machine: agent.machine, cli: agent.cli, action: "restart-timeout", message: msg });
        await this.savePersisted();
        return { restarted: false, guided: true };
      }

      const on = agent.machine && agent.machine !== LOCAL_MACHINE ? agent.machine : null;
      const sendRes = on
        ? await exec("hc", ["send", agent.address.slice(on.length + 1), plan.command], { on, timeout: 10000 }).catch(() => null)
        : await hc(["send", agent.address, plan.command]).catch(() => null);

      if (sendRes?.code === 0) {
        appendLog(this.state, {
          level: "info",
          machine: agent.machine,
          cli: agent.cli,
          action: "restart-resumed",
          message: `Restarted ${agent.address} with proven session ${plan.sessionId}`,
        });
        await this.savePersisted();
        await this.refreshRunningAgents(cx);
        return { restarted: true, guided: false };
      }

      appendLog(this.state, {
        level: "error",
        machine: agent.machine,
        cli: agent.cli,
        action: "restart-failed",
        message: `Failed to send resume command to ${agent.address}`,
      });
      await this.savePersisted();
      return { restarted: false, guided: false };
    } finally {
      this.busyKeys.delete(key);
      this.publishShared();
      cx?.notify?.();
    }
  }

  async executeRestartIdleOutdated(cx) {
    const candidates = filterRestartableIdleAgents(this.runningAgents);
    let restarted = 0;
    let guided = 0;
    for (const agent of candidates) {
      const res = await this.executeRestartOne(agent, cx);
      if (res.restarted) restarted += 1;
      else if (res.guided) guided += 1;
    }
    notify({
      title: "CLI Updater",
      body: `Restarted ${restarted} idle agent(s)${guided ? ` · ${guided} require manual restart` : ""}.`,
      level: "info",
    });
  }

  async executeUpgradeCli(machineKey, cliKey, cx) {
    if (checking()) return false;
    const key = `upgrade:${machineKey}:${cliKey}`;
    if (this.busyKeys.has(key)) return false;
    const m = this.state.machines?.[machineKey];
    const install = m?.clis?.[cliKey];
    const plan = buildUpdatePlan(cliKey, install, { claudeChannel: this.state.config.claudeChannel });
    if (!plan.allowed) {
      appendLog(this.state, { level: "warning", machine: machineKey, cli: cliKey, action: "upgrade-blocked", message: plan.reason });
      notify({ title: "CLI Updater", body: plan.reason, level: "warning" });
      await this.savePersisted();
      cx?.notify?.();
      return false;
    }

    this.busyKeys.add(key);
    this.publishShared();
    cx?.notify?.();

    try {
      let wrapperBefore = null;
      if (plan.verifyWrapperPath) {
        const on = machineKey !== LOCAL_MACHINE ? machineKey : undefined;
        wrapperBefore = await readTextFile(plan.verifyWrapperPath, on ? { on } : undefined).catch(() => null);
      }

      let res = await exec(plan.bin, plan.args, machineOpts(machineKey, 120000)).catch(() => null);
      if ((!res || res.code !== 0) && plan.fallbackArgs) {
        res = await exec(plan.bin, plan.fallbackArgs, machineOpts(machineKey, 120000)).catch(() => null);
      }

      if (plan.verifyWrapperPath && wrapperBefore !== null) {
        const on = machineKey !== LOCAL_MACHINE ? machineKey : undefined;
        const wrapperAfter = await readTextFile(plan.verifyWrapperPath, on ? { on } : undefined).catch(() => null);
        if (wrapperAfter !== wrapperBefore) {
          appendLog(this.state, {
            level: "warning",
            machine: machineKey,
            cli: cliKey,
            action: "wrapper-changed",
            message: `Detected modification to ${plan.verifyWrapperPath}; please verify agy wrapper script.`,
          });
        }
      }

      const ok = res?.code === 0;
      const detail = (res?.stdout || res?.stderr || "").trim().split(/\r?\n/)[0] || (ok ? "Updated" : "Update failed");
      appendLog(this.state, {
        level: ok ? "info" : "error",
        machine: machineKey,
        cli: cliKey,
        action: ok ? "upgrade-ok" : "upgrade-error",
        message: detail,
      });

      const updatedMachine = await this.probeMachine(machineKey);
      if (updatedMachine) {
        this.state.machines[machineKey] = updatedMachine;
        this.applyUpstreamToMachines();
      }
      await this.refreshRunningAgents(cx, { internal: true });
      await this.savePersisted();
      return ok;
    } finally {
      this.busyKeys.delete(key);
      this.publishShared();
      cx?.notify?.();
    }
  }

  async executeUpgradeAll(cx) {
    let updated = 0;
    let skippedRoot = 0;
    for (const mKey of sortMachinesLocalFirst(Object.keys(this.state.machines || {}))) {
      const m = this.state.machines[mKey];
      if (!m || m.online === false) continue;
      for (const cli of CLI_ORDER) {
        const rec = m.clis?.[cli];
        if (!rec || !rec.installed || rec.excluded || rec.owner === "container") continue;
        if (!rec.version || !rec.latest || !isNewerVersion(rec.latest, rec.version)) continue;
        if (isHushed(this.state, mKey, cli, rec.latest)) continue;
        if (m.isRoot && !isAutoUpdateEnabled(this.state, mKey, cli)) {
          skippedRoot += 1;
          appendLog(this.state, {
            level: "info",
            machine: mKey,
            cli,
            action: "upgrade-root-skipped",
            message: `Skipped root host ${mKey} in bulk upgrade (enable Auto or click Update individually).`,
          });
          continue;
        }
        const ok = await this.executeUpgradeCli(mKey, cli, cx);
        if (ok) updated += 1;
      }
    }
    await this.savePersisted();
    notify({
      title: "CLI Updater",
      body: `Upgraded ${updated} CLI(s)${skippedRoot ? ` · skipped ${skippedRoot} root-host item(s)` : ""}.`,
      level: "info",
    });
  }

  render(cx) {
    if (!this.isDialog) {
      this.viewport = globalThis.window?.viewport_size?.();
      return div().size(0);
    }
    const t = theme();
    return this.renderDialog(t, cx);
  }

  pill(id, label, active, onClick, t) {
    return h_flex().id(id).h(24).px(9).flex_none().items_center().rounded(12)
      .cursor_pointer()
      .bg(active ? (t.selected ?? t.raised) : t.popover)
      .text_size(11.5).text_color(active ? t.foreground : t.muted)
      .when(active, (el) => el.font_medium())
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); })
      .child(label);
  }

  actionButton(id, label, { disabled = false, primary = false, tip = "", onClick }, t) {
    return h_flex().id(id).h(24).px(9).flex_none().items_center().justify_center().rounded(5)
      .bg(primary ? (t.accent ?? t.raised) : t.raised)
      .text_size(11.5).whitespace_nowrap()
      .text_color(disabled ? t.dim : (primary ? t.popover : t.foreground))
      .when(Boolean(tip), (el) => el.tooltip(tip))
      .when(disabled, (el) => el.opacity(0.5))
      .when(!disabled, (el) => el.cursor_pointer()
        .hover((s) => s.opacity(0.85))
        .on_click((_e, cx) => { cx.stop_propagation(); onClick(cx); }))
      .child(label);
  }

  renderConfirmBar(t) {
    const c = this.pendingConfirm;
    if (!c) return null;
    return h_flex().id("cli-confirm-bar").flex_none().px(10).py(8).gap(8).items_center().rounded(6)
      .bg(t.raised).border(1).border_color(t.border)
      .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.foreground).child(c.label))
      .child(this.actionButton("cli-confirm-cancel", "Cancel", {
        onClick: (cx) => { this.pendingConfirm = null; cx.notify(); },
      }, t))
      .child(this.actionButton("cli-confirm-go", "Confirm", {
        primary: true,
        onClick: (cx) => {
          const pending = this.pendingConfirm;
          this.pendingConfirm = null;
          cx.notify();
          cx.spawn(async (cx) => {
            if (pending.kind === "restart-one") await this.executeRestartOne(pending.agent, cx);
            else if (pending.kind === "restart-idle") await this.executeRestartIdleOutdated(cx);
            else if (pending.kind === "upgrade-all") await this.executeUpgradeAll(cx);
          });
        },
      }, t));
  }

  renderDialog(t, cx) {
    const summary = computeSummary(this.state, this.runningAgents, this.busy);
    const restartableIdle = filterRestartableIdleAgents(this.runningAgents);
    const age = formatAge(summary.checkedAt);

    return v_flex().id("cli-updater-dialog").w_full().h_full().p(16).gap(10)
      .bg(t.popover).text_color(t.foreground).text_size(12.5).overflow_hidden()
      .child(
        h_flex().flex_none().gap(8).items_center()
          .child(svg(ICON_PATH).size(15).text_color(t.muted).flex_none())
          .child(div().text_size(14).font_semibold().child("CLI & Agent Updates"))
          .when(summary.outdatedAgents > 0, (el) => el.child(
            div().flex_none().px(6).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.ansi3 ?? t.accent)
              .child(`${summary.outdatedAgents} need restart`)
          ))
          .when(summary.cliUpdates > 0, (el) => el.child(
            div().flex_none().px(6).py(1).rounded(4).bg(t.raised).text_size(10.5).text_color(t.accent)
              .child(`${summary.cliUpdates} CLI update${summary.cliUpdates > 1 ? "s" : ""}`)
          ))
          .child(div().flex_1())
          .child(div().text_size(11).text_color(t.dim).whitespace_nowrap().child(this.busy ? "Checking…" : `Checked ${age}`))
          .child(this.actionButton("cli-check-now", this.busy ? "Checking…" : "Check Now", {
            disabled: this.busy,
            tip: "Re-scan host CLIs, upstream releases, and running agents",
            onClick: (cx) => cx.spawn((cx) => this.checkAll(cx, { includeUpstream: true })),
          }, t))
          .child(
            div().id("cli-close").size(24).rounded(5).flex().items_center().justify_center()
              .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
              .text_size(15).text_color(t.muted).tooltip("Close (Esc)")
              .on_click((_e, cx) => { cx.stop_propagation(); const ov = props()?.overlay; if (ov) closeOverlay(ov); })
              .child("×")
          )
      )
      .child(
        h_flex().flex_none().gap(6).items_center().pb(4).border_b(1).border_color(t.border)
          .child(this.pill("tab-agents", `Running Agents (${this.runningAgents.length})`, this.tab === "agents", (cx) => {
            this.tab = "agents";
            cx.notify();
          }, t))
          .child(this.pill("tab-clis", "Machine CLIs", this.tab === "clis", (cx) => {
            this.tab = "clis";
            cx.notify();
          }, t))
          .child(div().flex_1())
          .when(this.tab === "agents", (el) => el.child(
            this.actionButton("cli-restart-idle-all", `Restart Idle Outdated (${restartableIdle.length})`, {
              disabled: restartableIdle.length === 0 || this.busy,
              tip: "Manually restart idle/done outdated agents only. Working & blocked agents are always skipped.",
              onClick: (cx) => {
                this.pendingConfirm = {
                  kind: "restart-idle",
                  count: restartableIdle.length,
                  label: `Restart ${restartableIdle.length} idle/done outdated agent(s)? Working/blocked agents are skipped; agents without a proven session ID will be focused for manual restart.`,
                };
                cx.notify();
              },
            }, t)
          ))
          .when(this.tab === "clis", (el) => el.child(
            h_flex().gap(6).items_center()
              .child(this.actionButton(
                "cli-claude-channel",
                `Claude: ${this.state.config.claudeChannel}`,
                {
                  tip: "Switch Claude Code upstream dist-tag channel (stable / latest)",
                  onClick: (cx) => {
                    this.state.config.claudeChannel = this.state.config.claudeChannel === "latest" ? "stable" : "latest";
                    cx.spawn(async (cx) => {
                      await this.savePersisted();
                      await this.checkAll(cx, { includeUpstream: true });
                    });
                  },
                },
                t
              ))
              .child(this.actionButton("cli-upgrade-all", "Upgrade All CLIs", {
                disabled: this.busy || summary.cliUpdates === 0,
                primary: summary.cliUpdates > 0,
                tip: "Upgrade non-container host CLIs with available updates (root hosts require Auto or single-row click)",
                onClick: (cx) => {
                  this.pendingConfirm = {
                    kind: "upgrade-all",
                    label: `Upgrade ${summary.cliUpdates} non-container host CLI(s)? Running agents will NOT be restarted automatically.`,
                  };
                  cx.notify();
                },
              }, t))
          ))
      )
      .when(Boolean(this.pendingConfirm), (el) => el.child(this.renderConfirmBar(t)))
      .when(Boolean(this.guidance), (el) => el.child(
        h_flex().id("cli-guidance-bar").flex_none().px(10).py(7).gap(8).items_center().rounded(6)
          .bg(t.raised).border(1).border_color(t.border)
          .child(div().flex_1().min_w(0).text_size(11.5).text_color(t.muted).child(this.guidance.message))
          .child(this.actionButton("cli-guidance-dismiss", "Dismiss", {
            onClick: (cx) => { this.guidance = null; cx.notify(); },
          }, t))
      ))
      .child(this.tab === "agents" ? this.renderAgentsTab(t, cx) : this.renderClisTab(t, cx));
  }

  renderAgentsTab(t) {
    const machineNames = sortMachinesLocalFirst([...new Set(this.runningAgents.map((a) => a.machine))]);
    const filtered = this.runningAgents.filter((a) => {
      if (this.agentFilter === "restart") return a.needsRestart;
      if (this.agentFilter !== "all") return a.machine === this.agentFilter;
      return true;
    });

    const filterRow = h_flex().flex_none().gap(4).items_center().overflow_x_scroll()
      .child(this.pill("filter-all", "All", this.agentFilter === "all", (cx) => { this.agentFilter = "all"; cx.notify(); }, t))
      .child(this.pill(
        "filter-restart",
        `Needs Restart (${this.runningAgents.filter((a) => a.needsRestart).length})`,
        this.agentFilter === "restart",
        (cx) => { this.agentFilter = "restart"; cx.notify(); },
        t
      ))
      .children(machineNames.map((m) => this.pill(
        `filter-machine-${m}`,
        m === LOCAL_MACHINE ? "Local" : m,
        this.agentFilter === m,
        (cx) => { this.agentFilter = m; cx.notify(); },
        t
      )));

    const rows = filtered.length
      ? filtered.map((a) => this.renderAgentRow(a, t))
      : [
          v_flex().py(28).items_center().justify_center().gap(4)
            .child(div().text_size(12.5).text_color(t.muted).child("No matching running agents."))
            .child(div().text_size(11).text_color(t.dim).child("Managed CLIs: Claude Code, Codex, Antigravity, OpenCode.")),
        ];

    return v_flex().flex_1().min_h(0).gap(8)
      .child(filterRow)
      .child(
        div().flex_1().min_h(0).relative()
          .child(
            v_flex().id("cli-agents-list").absolute().inset_0().overflow_y_scroll()
              .when(this.scroll, (el) => el.track_scroll(this.scroll))
              .gap(4)
              .children(rows)
          )
          .child(Scrollbar.vertical("cli-agents-list").absolute().inset_0())
      )
      .child(
        div().flex_none().pt(6).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
          .child("Read-only background inspection. Running agents are never auto-restarted or interrupted; working/blocked terminals are always skipped.")
      );
  }

  renderAgentRow(a, t) {
    const busy = this.busyKeys.has(`restart:${a.address}`);
    const rel = badgeColors(a.relation, t);
    const cliName = CLIS[a.cli]?.name || a.cli;
    const hostLabel = a.machine === LOCAL_MACHINE ? "Local" : a.machine;
    const readable = [a.spaceName || a.space_name, a.tabName || a.tab_name].filter(Boolean).join(" / ");
    const fallbackId = [a.space, a.tab].filter(Boolean).join(" / ");
    const loc = [readable || fallbackId, a.address].filter(Boolean).join(" · ");
    const versions = `Running: ${a.runningLabel || "Unknown"} · Disk: ${a.disk || "—"} · Latest: ${a.latest || "—"}`;

    return h_flex().id(`agent-row-${a.address}`).flex_none().px(10).py(8).gap(10).items_center().rounded(7)
      .bg(t.raised).hover((s) => s.bg(t.hover))
      .child(
        v_flex().flex_1().min_w(0).gap(3)
          .child(
            h_flex().gap(6).items_center()
              .child(div().flex_none().px(5).py(1).rounded(4).bg(t.popover).text_size(10).text_color(t.muted).child(hostLabel))
              .child(div().flex_none().font_medium().text_size(12.5).text_color(t.foreground).child(cliName))
              .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(loc))
              .child(
                h_flex().flex_none().gap(4).items_center().px(6).py(1).rounded(4).bg(t.popover)
                  .child(div().size(6).rounded(3).bg(statusColor(a.status, t)).flex_none())
                  .child(div().text_size(10.5).text_color(t.muted).child(a.status || "idle"))
              )
              .child(
                div().flex_none().px(6).py(1).rounded(4).bg(rel.bg).text_size(10.5).text_color(rel.fg)
                  .child(relationText(a.relation))
              )
          )
          .child(div().truncate().text_size(11).text_color(t.dim).child(versions))
      )
      .child(
        h_flex().flex_none().gap(4).items_center()
          .child(this.actionButton(`focus-${a.address}`, "Focus", {
            tip: `Jump to ${a.address}`,
            onClick: () => this.focusAgent(a),
          }, t))
          .when(a.canRestart, (el) => el.child(
            this.actionButton(`restart-${a.address}`, busy ? "…" : "Restart", {
              disabled: busy,
              tip: "Manually restart this idle outdated agent (requires confirmation)",
              onClick: (cx) => {
                this.pendingConfirm = {
                  kind: "restart-one",
                  agent: a,
                  label: `Restart ${cliName} at ${a.address}? Live status will be re-checked; if session ID cannot be proven, terminal will be focused for manual restart.`,
                };
                cx.notify();
              },
            }, t)
          ))
      );
  }

  renderClisTab(t) {
    const machineKeys = sortMachinesLocalFirst(Object.keys(this.state.machines || {}));
    const blocks = [];

    if (this.state.magpieNotice?.hasUpdate) {
      blocks.push(
        h_flex().id("cli-magpie-banner").flex_none().px(10).py(7).gap(8).items_center().rounded(6)
          .bg(t.raised).border(1).border_color(t.border)
          .child(div().flex_none().text_size(11).font_medium().text_color(t.accent).child("Magpie Notice"))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.muted)
            .child(`${this.state.magpieNotice.summary} (local ~/.config/magpie · info only)`))
      );
    }

    for (const mKey of machineKeys) {
      const m = this.state.machines[mKey];
      if (!m) continue;
      const heading = `${mKey === LOCAL_MACHINE ? "Local" : mKey} · ${m.osArch || "unknown"}${m.isRoot ? " · root" : ""}${m.online === false ? " · offline" : ""}`;
      blocks.push(
        v_flex().id(`machine-group-${mKey}`).flex_none().gap(4)
          .child(div().px(2).pt(4).text_size(11).font_semibold().text_color(t.muted).child(heading))
          .children(CLI_ORDER.map((cli) => this.renderCliRow(mKey, m, cli, t)))
      );
    }

    if (!blocks.length) {
      blocks.push(
        v_flex().py(28).items_center().justify_center()
          .child(div().text_size(12).text_color(t.dim).child("Click Check Now to scan installed CLIs."))
      );
    }

    if (this.state.logs?.length) {
      blocks.push(
        v_flex().id("cli-logs-section").flex_none().pt(8).gap(3).border_t(1).border_color(t.border)
          .child(div().text_size(10.5).font_semibold().text_color(t.dim).child(`Recent Activity (${this.state.logs.length})`))
          .children(this.state.logs.slice(0, 6).map((l, idx) =>
            div().id(`cli-log-${idx}`).truncate().text_size(10.5).text_color(t.dim)
              .child(`[${l.machine}${l.cli ? `/${l.cli}` : ""}] ${l.action}: ${l.message}`)
          ))
      );
    }

    return v_flex().flex_1().min_h(0).gap(6)
      .child(
        div().flex_1().min_h(0).relative()
          .child(
            v_flex().id("cli-machines-list").absolute().inset_0().overflow_y_scroll()
              .when(this.cliScroll, (el) => el.track_scroll(this.cliScroll))
              .gap(6)
              .children(blocks)
          )
          .child(Scrollbar.vertical("cli-machines-list").absolute().inset_0())
      )
      .child(
        div().flex_none().pt(6).border_t(1).border_color(t.border).text_size(10.5).text_color(t.dim)
          .child("Auto Update defaults to off. Container-wrapped CLIs are automatically excluded.")
      );
  }

  renderCliRow(mKey, m, cliKey, t) {
    const rec = m.clis?.[cliKey] || { installed: false };
    const name = CLIS[cliKey]?.name || cliKey;
    const busy = this.busyKeys.has(`upgrade:${mKey}:${cliKey}`);
    const excluded = Boolean(rec.excluded || rec.owner === "container");
    const hasUpdate = !excluded && rec.installed && rec.version && rec.latest && isNewerVersion(rec.latest, rec.version);
    const hushed = hasUpdate && isHushed(this.state, mKey, cliKey, rec.latest);
    const autoOn = isAutoUpdateEnabled(this.state, mKey, cliKey);
    const versionText = !rec.installed
      ? "Not installed"
      : excluded
        ? `${rec.version || "—"} · Container (excluded)`
        : `${rec.version || "unknown"} → ${rec.latest || "—"}`;
    const subText = [rec.entry, rec.note].filter(Boolean).join(" · ");

    return h_flex().id(`cli-row-${mKey}-${cliKey}`).flex_none().px(10).py(7).gap(8).items_center().rounded(6)
      .bg(t.raised)
      .child(
        v_flex().flex_1().min_w(0).gap(2)
          .child(
            h_flex().gap(6).items_center()
              .child(div().font_medium().text_size(12).text_color(excluded ? t.dim : t.foreground).child(name))
              .child(div().text_size(11.5).text_color(hasUpdate && !hushed ? (t.accent ?? t.foreground) : t.muted).child(versionText))
              .when(hushed, (el) => el.child(div().px(5).py(1).rounded(4).bg(t.popover).text_size(10).text_color(t.dim).child("Hushed")))
          )
          .when(Boolean(subText), (el) => el.child(div().truncate().text_size(10.5).text_color(t.dim).child(subText)))
      )
      .when(rec.installed && !excluded, (el) => el.child(
        h_flex().flex_none().gap(4).items_center()
          .child(this.actionButton(`auto-${mKey}-${cliKey}`, autoOn ? "Auto: On" : "Auto: Off", {
            tip: "Toggle auto-update opt-in for this machine/CLI (default Off)",
            onClick: (cx) => {
              toggleAutoUpdate(this.state, mKey, cliKey);
              this.publishShared();
              cx.notify();
              cx.spawn(() => this.savePersisted());
            },
          }, t))
          .when(hasUpdate, (el) => el.child(
            this.actionButton(`hush-${mKey}-${cliKey}`, hushed ? "Unhush" : "Hush", {
              tip: hushed ? "Unmute alerts for this version" : `Mute alerts for ${rec.latest}`,
              onClick: (cx) => {
                toggleHush(this.state, mKey, cliKey, rec.latest);
                this.publishShared();
                cx.notify();
                cx.spawn(() => this.savePersisted());
              },
            }, t)
          ))
          .child(this.actionButton(`update-${mKey}-${cliKey}`, busy ? "Updating…" : "Update", {
            disabled: busy || m.online === false,
            primary: hasUpdate && !hushed,
            tip: `Run official update for ${name} on ${mKey}`,
            onClick: (cx) => cx.spawn((cx) => this.executeUpgradeCli(mKey, cliKey, cx)),
          }, t))
      ));
  }
}
