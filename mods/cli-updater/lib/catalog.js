// Pure CLI catalog, semver comparison, upstream parsing, and install-source classification.
// Zero herdr/gpui-* imports so Node unit tests can import directly.

export const CLI_ORDER = ["claude", "codex", "agy", "opencode"];

export const CLIS = {
  claude: {
    key: "claude",
    name: "Claude Code",
    bin: "claude",
    updateSubcommand: "update",
    defaultChannel: "stable",
    channels: ["stable", "latest"],
  },
  codex: {
    key: "codex",
    name: "Codex",
    bin: "codex",
    updateSubcommand: "update",
  },
  agy: {
    key: "agy",
    name: "Antigravity",
    bin: "agy",
    realBin: "agy_cli",
    updateSubcommand: "update",
  },
  opencode: {
    key: "opencode",
    name: "OpenCode",
    bin: "opencode",
    updateSubcommand: "upgrade",
  },
};

export function parseSemver(input) {
  if (typeof input !== "string" && typeof input !== "number") return null;
  const s = String(input).trim();
  const m = s.match(/(?:^|[^0-9A-Za-z])(?:rust-v|v)?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?/);
  if (!m) return null;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (!Number.isFinite(major) || !Number.isFinite(minor) || !Number.isFinite(patch)) return null;
  const prerelease = m[4] || "";
  const build = m[5] || "";
  return {
    major,
    minor,
    patch,
    prerelease,
    build,
    raw: `${major}.${minor}.${patch}${prerelease ? `-${prerelease}` : ""}`,
  };
}

export function compareSemver(a, b, { ignorePrerelease = true } = {}) {
  const pa = typeof a === "object" && a !== null && "major" in a ? a : parseSemver(a);
  const pb = typeof b === "object" && b !== null && "major" in b ? b : parseSemver(b);
  if (!pa && !pb) return 0;
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  if (ignorePrerelease) return 0;
  if (!pa.prerelease && !pb.prerelease) return 0;
  if (!pa.prerelease) return 1;
  if (!pb.prerelease) return -1;
  return pa.prerelease.localeCompare(pb.prerelease);
}

export function isNewerVersion(candidate, current, { allowPrerelease = false } = {}) {
  const pc = parseSemver(candidate);
  const pcur = parseSemver(current);
  if (!pc || !pcur) return false;
  if (!allowPrerelease && pc.prerelease) return false;
  return compareSemver(pc, pcur, { ignorePrerelease: !allowPrerelease }) > 0;
}

export function extractVersionFromText(cliKey, text) {
  if (!text) return null;
  const s = String(text).trim();
  if (!s) return null;
  if (cliKey === "claude") {
    const m = s.match(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\s*(?:\(Claude Code\))?/i);
    return m ? parseSemver(m[1])?.raw ?? null : null;
  }
  if (cliKey === "codex") {
    const m = s.match(/(?:codex-cli\s+)?(?:rust-v|v)?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);
    return m ? parseSemver(m[1])?.raw ?? null : null;
  }
  if (cliKey === "opencode") {
    const m = s.match(/(?:opencode\s+)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);
    return m ? parseSemver(m[1])?.raw ?? null : null;
  }
  if (cliKey === "agy") {
    const m = s.match(/(?:antigravity|agy(?:_cli)?\s+)?v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/i);
    return m ? parseSemver(m[1])?.raw ?? null : null;
  }
  return parseSemver(s)?.raw ?? null;
}

export function extractVersionFromPath(cliKey, filePath) {
  if (!filePath || typeof filePath !== "string") return null;
  const clean = filePath.replace(/\s+\(deleted\)$/, "").trim();
  if (cliKey === "claude") {
    const m = clean.match(/\/\.local\/share\/claude\/versions\/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:$|\/)/);
    if (m) return parseSemver(m[1])?.raw ?? null;
  }
  if (cliKey === "codex") {
    const m = clean.match(/\/\.codex\/packages\/standalone\/releases\/(?:rust-v|v)?(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[0-9A-Za-z.-]*)?)(?:-|\b|\/)/i);
    if (m) return parseSemver(m[1])?.raw ?? null;
  }
  if (cliKey === "agy") {
    const m = clean.match(/\/(?:antigravity|agy)[^/]*\/(?:versions|releases)\/v?(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[0-9A-Za-z.-]*)?)(?:$|\/|-)/i);
    if (m) return parseSemver(m[1])?.raw ?? null;
  }
  if (cliKey === "opencode") {
    const m = clean.match(/\/opencode[^/]*\/(?:versions|releases)\/v?(\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)[0-9A-Za-z.-]*)?)(?:$|\/|-)/i);
    if (m) return parseSemver(m[1])?.raw ?? null;
  }
  return null;
}

export function normalizeOsArch(unameS, unameM) {
  const osRaw = String(unameS || "").trim().toLowerCase();
  const archRaw = String(unameM || "").trim().toLowerCase();
  const os = osRaw.includes("darwin") ? "darwin" : osRaw.includes("linux") ? "linux" : null;
  let arch = null;
  if (archRaw === "arm64" || archRaw === "aarch64") arch = "arm64";
  else if (archRaw === "x86_64" || archRaw === "amd64") arch = "amd64";
  if (!os || !arch) return null;
  return `${os}_${arch}`;
}

export function upstreamSpec(cliKey, { claudeChannel = "stable", osArch = "darwin_arm64" } = {}) {
  if (cliKey === "claude") {
    const channel = claudeChannel === "latest" ? "latest" : "stable";
    return {
      cliKey,
      channel,
      url: "https://registry.npmjs.org/@anthropic-ai%2fclaude-code",
      headers: { Accept: "application/json" },
    };
  }
  if (cliKey === "codex") {
    return {
      cliKey,
      url: "https://api.github.com/repos/openai/codex/releases/latest",
      headers: { Accept: "application/vnd.github+json" },
    };
  }
  if (cliKey === "agy") {
    const safeOsArch = /^(darwin|linux)_(arm64|amd64)$/.test(osArch || "") ? osArch : "darwin_arm64";
    return {
      cliKey,
      osArch: safeOsArch,
      url: `https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/${safeOsArch}.json`,
      headers: { Accept: "application/json" },
    };
  }
  if (cliKey === "opencode") {
    return {
      cliKey,
      url: "https://api.github.com/repos/anomalyco/opencode/releases/latest",
      headers: { Accept: "application/vnd.github+json" },
    };
  }
  return null;
}

export function parseUpstreamResponse(cliKey, rawText, { claudeChannel = "stable", allowPrerelease = false } = {}) {
  let data;
  try {
    data = typeof rawText === "string" ? JSON.parse(rawText) : rawText;
  } catch {
    return { version: null, error: "Invalid JSON response" };
  }
  if (!data || typeof data !== "object") return { version: null, error: "Empty response" };

  if (cliKey === "claude") {
    const tags = data["dist-tags"] || {};
    const channel = claudeChannel === "latest" ? "latest" : "stable";
    const candidate = tags[channel] || tags.stable || tags.latest || null;
    const parsed = parseSemver(candidate);
    if (!parsed) return { version: null, channel, error: `Missing dist-tag "${channel}"` };
    if (!allowPrerelease && parsed.prerelease) return { version: null, channel, error: "Prerelease ignored" };
    return {
      version: parsed.raw,
      channel,
      distTags: { stable: tags.stable || null, latest: tags.latest || null },
    };
  }

  if (cliKey === "codex") {
    if (data.prerelease && !allowPrerelease) return { version: null, error: "Prerelease ignored" };
    const tag = String(data.tag_name || data.name || "").replace(/^rust-v/i, "").replace(/^v/i, "");
    const parsed = parseSemver(tag);
    if (!parsed) return { version: null, error: "Missing release version" };
    if (!allowPrerelease && parsed.prerelease) return { version: null, error: "Prerelease ignored" };
    return {
      version: parsed.raw,
      tag: data.tag_name || null,
      releaseUrl: data.html_url || null,
    };
  }

  if (cliKey === "agy") {
    const parsed = parseSemver(data.version || data.latest || "");
    if (!parsed) return { version: null, error: "Missing manifest version" };
    if (!allowPrerelease && parsed.prerelease) return { version: null, error: "Prerelease ignored" };
    return {
      version: parsed.raw,
      releaseUrl: data.url || null,
    };
  }

  if (cliKey === "opencode") {
    if (data.prerelease && !allowPrerelease) return { version: null, error: "Prerelease ignored" };
    const tag = String(data.tag_name || data.name || "").replace(/^v/i, "");
    const parsed = parseSemver(tag);
    if (!parsed) return { version: null, error: "Missing release version" };
    if (!allowPrerelease && parsed.prerelease) return { version: null, error: "Prerelease ignored" };
    return {
      version: parsed.raw,
      tag: data.tag_name || null,
      releaseUrl: data.html_url || null,
    };
  }

  return { version: null, error: "Unknown CLI" };
}

export function candidatePathsForCli(cliKey, homeDir = "") {
  const h = String(homeDir || "").replace(/\/+$/, "");
  const homePath = (rel) => (h ? `${h}/${rel}` : null);
  if (cliKey === "claude") {
    return [homePath(".local/bin/claude"), "/opt/homebrew/bin/claude", "/usr/local/bin/claude"].filter(Boolean);
  }
  if (cliKey === "codex") {
    return [homePath(".local/bin/codex"), "/opt/homebrew/bin/codex", "/usr/local/bin/codex"].filter(Boolean);
  }
  if (cliKey === "agy") {
    return [homePath(".local/bin/agy"), homePath(".local/bin/agy_cli"), "/opt/homebrew/bin/agy", "/usr/local/bin/agy"].filter(Boolean);
  }
  if (cliKey === "opencode") {
    return [
      homePath(".opencode/bin/opencode"),
      homePath(".local/bin/opencode"),
      "/opt/homebrew/bin/opencode",
      "/usr/local/bin/opencode",
    ].filter(Boolean);
  }
  return [];
}

export function detectContainerWrapper(headText) {
  if (!headText || typeof headText !== "string") return { isContainer: false, reason: "" };
  const sample = headText.slice(0, 1024);
  if (/\bdocker\s+(?:exec|run|compose\s+exec)\b/i.test(sample)) {
    return { isContainer: true, reason: "Docker container wrapper (excluded)" };
  }
  if (/\b(?:podman|nerdctl)\s+(?:exec|run)\b/i.test(sample)) {
    return { isContainer: true, reason: "Container runtime wrapper (excluded)" };
  }
  if (/\bkubectl\s+exec\b/i.test(sample)) {
    return { isContainer: true, reason: "Kubernetes container wrapper (excluded)" };
  }
  return { isContainer: false, reason: "" };
}

export function detectAgyWrapper(headText, filePath = "") {
  if (!headText || typeof headText !== "string") return { isWrapper: false, targetName: null };
  const sample = headText.slice(0, 1024);
  const isShellScript = /^#!\s*\/(?:usr\/bin\/env\s+)?(?:bin\/)?(?:zsh|bash|sh|dash)\b/m.test(sample);
  if (!isShellScript) return { isWrapper: false, targetName: null };
  if (/\bagy_cli\b/.test(sample)) {
    const base = String(filePath || "").split("/").pop();
    if (!base || base === "agy") {
      return { isWrapper: true, targetName: "agy_cli" };
    }
  }
  return { isWrapper: false, targetName: null };
}

export function classifyInstall(cliKey, probe = {}) {
  const entry = probe.entry || "";
  const realPath = probe.realPath || entry;
  const headText = probe.headText || "";
  const extraPaths = Array.isArray(probe.foundPaths) ? probe.foundPaths.filter(Boolean) : [];
  const secondaryPaths = [];

  if (!entry) {
    return {
      cli: cliKey,
      installed: false,
      owner: "unknown",
      source: "unknown",
      excluded: false,
      entry: "",
      realPath: "",
      updateTarget: "",
      wrapper: false,
      version: null,
      inode: null,
      secondaryPaths: [],
      note: "Not installed",
    };
  }

  const container = detectContainerWrapper(headText);
  if (container.isContainer) {
    return {
      cli: cliKey,
      installed: true,
      owner: "container",
      source: "container",
      excluded: true,
      entry,
      realPath,
      updateTarget: "",
      wrapper: true,
      version: extractVersionFromText(cliKey, probe.versionOutput) || null,
      inode: probe.inode || null,
      secondaryPaths: [],
      note: "Container (excluded)",
    };
  }

  if (cliKey === "agy") {
    const agyWrap = detectAgyWrapper(headText, entry);
    const agyCliPath = probe.agyCliPath || extraPaths.find((p) => /(?:^|\/)agy_cli$/.test(p)) || "";
    if (agyWrap.isWrapper) {
      const updateTarget = agyCliPath || entry.replace(/\/agy$/, "/agy_cli");
      const version = extractVersionFromText("agy", probe.versionOutput) || extractVersionFromPath("agy", realPath);
      return {
        cli: cliKey,
        installed: true,
        owner: "host",
        source: "wrapper",
        excluded: false,
        entry,
        realPath: agyCliPath || realPath,
        updateTarget,
        wrapper: true,
        wrapperPath: entry,
        version,
        inode: probe.agyCliInode || probe.inode || null,
        secondaryPaths: [],
        note: "Shell wrapper → updates agy_cli (preserves wrapper)",
      };
    }
  }

  if (cliKey === "opencode") {
    const standalone = extraPaths.find((p) => p.includes("/.opencode/bin/opencode")) ||
      (entry.includes("/.opencode/bin/opencode") ? entry : "");
    const chosen = standalone || entry;
    for (const p of extraPaths) {
      if (p !== chosen) secondaryPaths.push(p);
    }
    const isNpmGlobal = /node_modules\/opencode-ai/.test(probe.realPath || "") && !standalone;
    const version = extractVersionFromText("opencode", probe.versionOutput) || extractVersionFromPath("opencode", realPath);
    return {
      cli: cliKey,
      installed: true,
      owner: "host",
      source: standalone ? "standalone" : isNpmGlobal ? "npm-global" : "native",
      excluded: false,
      entry: chosen,
      realPath: standalone ? (probe.standaloneRealPath || realPath) : realPath,
      updateTarget: chosen,
      wrapper: false,
      version,
      inode: probe.standaloneInode || probe.inode || null,
      secondaryPaths,
      note: secondaryPaths.length
        ? `Standalone primary · secondary: ${secondaryPaths.join(", ")}`
        : isNpmGlobal
          ? "npm global install"
          : "Official standalone binary",
    };
  }

  if (cliKey === "claude") {
    const pathVer = extractVersionFromPath("claude", realPath);
    const outVer = extractVersionFromText("claude", probe.versionOutput);
    const isNative = Boolean(pathVer) || realPath.includes("/.local/share/claude/");
    return {
      cli: cliKey,
      installed: true,
      owner: "host",
      source: isNative ? "native" : "unknown",
      excluded: false,
      entry,
      realPath,
      updateTarget: entry,
      wrapper: false,
      version: outVer || pathVer || null,
      inode: probe.inode || null,
      secondaryPaths: [],
      note: isNative ? "Official native install" : "Host binary",
    };
  }

  if (cliKey === "codex") {
    const pathVer = extractVersionFromPath("codex", realPath);
    const outVer = extractVersionFromText("codex", probe.versionOutput);
    const isStandalone = Boolean(pathVer) || realPath.includes("/.codex/packages/standalone/");
    return {
      cli: cliKey,
      installed: true,
      owner: "host",
      source: isStandalone ? "standalone" : "native",
      excluded: false,
      entry,
      realPath,
      updateTarget: entry,
      wrapper: false,
      version: outVer || pathVer || null,
      inode: probe.inode || null,
      secondaryPaths: [],
      note: isStandalone ? "Standalone release" : "Host binary",
    };
  }

  return {
    cli: cliKey,
    installed: true,
    owner: "host",
    source: "unknown",
    excluded: false,
    entry,
    realPath,
    updateTarget: entry,
    wrapper: false,
    version: extractVersionFromText(cliKey, probe.versionOutput) || null,
    inode: probe.inode || null,
    secondaryPaths: [],
    note: "",
  };
}

export function buildUpdatePlan(cliKey, install, { claudeChannel = "stable" } = {}) {
  if (!install || !install.installed) {
    return { allowed: false, reason: "CLI is not installed on this machine." };
  }
  if (install.excluded || install.owner === "container") {
    return { allowed: false, reason: "Container-wrapped CLI is excluded from host updates." };
  }
  const target = install.updateTarget || install.entry;
  if (!target) {
    return { allowed: false, reason: "No executable path resolved." };
  }
  if (cliKey === "claude") {
    const args = claudeChannel === "latest" ? ["update", "--channel", "latest"] : ["update"];
    return {
      allowed: true,
      bin: target,
      args,
      fallbackArgs: claudeChannel === "latest" ? ["update"] : null,
      verifyWrapperPath: null,
      note: `Runs ${target} ${args.join(" ")}`,
    };
  }
  if (cliKey === "codex") {
    return {
      allowed: true,
      bin: target,
      args: ["update"],
      fallbackArgs: null,
      verifyWrapperPath: null,
      note: `Runs ${target} update`,
    };
  }
  if (cliKey === "agy") {
    return {
      allowed: true,
      bin: target,
      args: ["update"],
      fallbackArgs: null,
      verifyWrapperPath: install.wrapper ? (install.wrapperPath || install.entry) : null,
      note: install.wrapper
        ? `Runs ${target} update and verifies wrapper ${install.entry} stays intact`
        : `Runs ${target} update`,
    };
  }
  if (cliKey === "opencode") {
    return {
      allowed: true,
      bin: target,
      args: ["upgrade"],
      fallbackArgs: null,
      verifyWrapperPath: null,
      note: `Runs ${target} upgrade`,
    };
  }
  return { allowed: false, reason: `Unsupported CLI: ${cliKey}` };
}

export function cliKeyFromArgvOrApp(app, argv0, argv = []) {
  const a = String(app || "").trim().toLowerCase();
  if (a === "claude" || a === "claude-code" || a === "claude_code") return "claude";
  if (a === "codex" || a === "openai-codex") return "codex";
  if (a === "agy" || a === "agy_cli" || a === "antigravity") return "agy";
  if (a === "opencode") return "opencode";

  const base = String(argv0 || "").split("/").pop().replace(/^-/, "").toLowerCase();
  if (base === "claude" || base === "claude-code") return "claude";
  if (base === "codex") return "codex";
  if (base === "agy" || base === "agy_cli" || base === "antigravity") return "agy";
  if (base === "opencode") return "opencode";

  // Check node/bun/zsh launcher argv[1] if present
  if (Array.isArray(argv) && argv.length > 1) {
    const arg1 = String(argv[1] || "").split("/").pop().toLowerCase();
    if (arg1 === "claude" || arg1 === "claude-code") return "claude";
    if (arg1 === "codex") return "codex";
    if (arg1 === "agy" || arg1 === "agy_cli") return "agy";
    if (arg1 === "opencode") return "opencode";
  }
  return null;
}
