// node mods/cli-updater/check.cjs: unit & sandbox integration tests for cli-updater.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { pathToFileURL } = require("node:url");

(async () => {
  const catalog = await import(pathToFileURL(path.join(__dirname, "lib/catalog.js")).href);
  const runtime = await import(pathToFileURL(path.join(__dirname, "lib/runtime.js")).href);
  const stateMod = await import(pathToFileURL(path.join(__dirname, "lib/state.js")).href);

  // 1. Semver parsing, comparison, prerelease default-ignore, and CLI version extraction.
  assert.equal(catalog.parseSemver("v2.1.346").raw, "2.1.346");
  assert.equal(catalog.parseSemver("rust-v0.180.0").raw, "0.180.0");
  assert.equal(catalog.compareSemver("2.1.346", "2.1.345"), 1);
  assert.equal(catalog.compareSemver("0.180.0", "0.180.0"), 0);
  assert.equal(catalog.isNewerVersion("2.2.0-beta.1", "2.1.9"), false, "prereleases must be ignored by default");
  assert.equal(catalog.isNewerVersion("2.2.0-beta.1", "2.1.9", { allowPrerelease: true }), true);
  assert.equal(catalog.isNewerVersion("2.2.0", "2.1.9"), true);

  assert.equal(catalog.extractVersionFromText("claude", "2.1.346 (Claude Code)"), "2.1.346");
  assert.equal(catalog.extractVersionFromText("codex", "codex-cli 0.180.0"), "0.180.0");
  assert.equal(catalog.extractVersionFromText("opencode", "opencode v2.7.0"), "2.7.0");
  assert.equal(catalog.extractVersionFromText("opencode", "1.3.7"), "1.3.7");
  assert.equal(catalog.extractVersionFromPath("claude", "/Users/me/.local/share/claude/versions/2.1.346"), "2.1.346");
  assert.equal(catalog.extractVersionFromPath("codex", "/Users/me/.codex/packages/standalone/releases/0.172.0-darwin-arm64/codex"), "0.172.0");

  // 2. Upstream specs & response parsing for all 4 CLIs.
  assert.equal(catalog.normalizeOsArch("Darwin", "arm64"), "darwin_arm64");
  assert.equal(catalog.normalizeOsArch("Linux", "x86_64"), "linux_amd64");
  assert.equal(catalog.normalizeOsArch("Linux", "aarch64"), "linux_arm64");

  const claudeStableSpec = catalog.upstreamSpec("claude");
  assert.equal(claudeStableSpec.channel, "stable");
  assert.equal(claudeStableSpec.url, "https://registry.npmjs.org/@anthropic-ai%2fclaude-code");
  const claudeResp = JSON.stringify({ "dist-tags": { stable: "2.1.350", latest: "2.1.360" } });
  assert.equal(catalog.parseUpstreamResponse("claude", claudeResp, { claudeChannel: "stable" }).version, "2.1.350");
  assert.equal(catalog.parseUpstreamResponse("claude", claudeResp, { claudeChannel: "latest" }).version, "2.1.360");

  assert.equal(catalog.upstreamSpec("codex").url, "https://api.github.com/repos/openai/codex/releases/latest");
  assert.equal(
    catalog.parseUpstreamResponse("codex", JSON.stringify({ tag_name: "rust-v0.181.0", prerelease: false })).version,
    "0.181.0",
  );
  assert.equal(
    catalog.parseUpstreamResponse("codex", JSON.stringify({ tag_name: "rust-v0.182.0-rc.1", prerelease: true })).version,
    null,
  );

  assert.equal(
    catalog.upstreamSpec("agy", { osArch: "linux_amd64" }).url,
    "https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json",
  );
  assert.equal(catalog.parseUpstreamResponse("agy", JSON.stringify({ version: "1.9.4" })).version, "1.9.4");

  assert.equal(catalog.upstreamSpec("opencode").url, "https://api.github.com/repos/anomalyco/opencode/releases/latest");
  assert.equal(
    catalog.parseUpstreamResponse("opencode", JSON.stringify({ tag_name: "v2.7.0", prerelease: false })).version,
    "2.7.0",
  );

  // 3. Container wrapper detection, agy wrapper preservation, and opencode standalone precedence.
  const vsgCodex = catalog.classifyInstall("codex", {
    entry: "/home/u/.local/bin/codex",
    realPath: "/home/u/.local/bin/codex",
    headText: "#!/bin/sh\nexec docker exec -it dev-box codex \"$@\"\n",
    versionOutput: "",
  });
  assert.equal(vsgCodex.owner, "container");
  assert.equal(vsgCodex.excluded, true);
  assert.equal(vsgCodex.note, "Container (excluded)");
  assert.equal(catalog.buildUpdatePlan("codex", vsgCodex).allowed, false, "container CLI must never be upgraded");

  const agyWrapped = catalog.classifyInstall("agy", {
    entry: "/Users/me/.local/bin/agy",
    realPath: "/Users/me/.local/bin/agy",
    headText: "#!/bin/zsh\nexec \"$HOME/.local/bin/agy_cli\" \"$@\"\n",
    agyCliPath: "/Users/me/.local/bin/agy_cli",
    agyCliInode: "55555",
    versionOutput: "agy 1.8.0",
  });
  assert.equal(agyWrapped.wrapper, true);
  assert.equal(agyWrapped.updateTarget, "/Users/me/.local/bin/agy_cli");
  const agyPlan = catalog.buildUpdatePlan("agy", agyWrapped);
  assert.equal(agyPlan.allowed, true);
  assert.equal(agyPlan.bin, "/Users/me/.local/bin/agy_cli");
  assert.deepEqual(agyPlan.args, ["update"]);
  assert.equal(agyPlan.verifyWrapperPath, "/Users/me/.local/bin/agy");

  const ocDual = catalog.classifyInstall("opencode", {
    entry: "/opt/homebrew/bin/opencode",
    realPath: "/opt/homebrew/lib/node_modules/opencode-ai/bin/opencode",
    foundPaths: ["/opt/homebrew/bin/opencode", "/Users/me/.opencode/bin/opencode"],
    standaloneRealPath: "/Users/me/.opencode/bin/opencode",
    standaloneInode: "77777",
    versionOutput: "opencode v2.6.0",
  });
  assert.equal(ocDual.source, "standalone");
  assert.equal(ocDual.entry, "/Users/me/.opencode/bin/opencode");
  assert.deepEqual(ocDual.secondaryPaths, ["/opt/homebrew/bin/opencode"]);
  const ocPlan = catalog.buildUpdatePlan("opencode", ocDual);
  assert.equal(ocPlan.bin, "/Users/me/.opencode/bin/opencode");
  assert.deepEqual(ocPlan.args, ["upgrade"]);

  // 4. Multi-machine batch probe parsing (Darwin lsof+stat, Linux /proc+stat) & runtime classification.
  const darwinOut = [
    "---LSOF---",
    "p101",
    "ftxt",
    "n/Users/me/.codex/packages/standalone/releases/0.172.0-darwin-arm64/codex",
    "p102",
    "ftxt",
    "n/Users/me/.local/bin/agy_cli",
    "p103",
    "ftxt",
    "n/Users/me/.opencode/bin/opencode.old",
    "---STAT---",
    "11111 /Users/me/.codex/packages/standalone/releases/0.172.0-darwin-arm64/codex",
    "55555 /Users/me/.local/bin/agy_cli",
  ].join("\n");
  const darwinParsed = runtime.parseDarwinBatchProbe(darwinOut);
  assert.equal(darwinParsed.byPid["101"].inode, "11111");
  assert.equal(darwinParsed.byPid["102"].inode, "55555");
  assert.equal(darwinParsed.byPid["103"].deleted, true);

  const linuxOut = [
    "---PROC---",
    "201|88888|/root/.local/share/claude/versions/2.1.346",
    "202|99999|/root/.opencode/bin/opencode (deleted)",
    "203|44444|/root/.local/bin/agy_cli",
    "---STAT---",
    "88888 /root/.local/share/claude/versions/2.1.346",
    "44445 /root/.local/bin/agy_cli",
  ].join("\n");
  const linuxParsed = runtime.parseLinuxBatchProbe(linuxOut);
  assert.equal(linuxParsed.byPid["201"].inode, "88888");
  assert.equal(linuxParsed.byPid["202"].deleted, true);
  assert.equal(linuxParsed.byPid["203"].inode, "44444");

  const merged = runtime.mergeRunningAgents({
    herdrAgents: [
      { address: "t1", pane: "p1", space: "orca", status: "idle", agent: "codex" },
      { address: "t2", pane: "p2", space: "orca", status: "working", agent: "opencode" },
      { address: "h100/t1", pane: "p3", space: "train", status: "idle", agent: "claude-code" },
      { address: "h100/t2", pane: "p4", space: "train", status: "blocked", agent: "opencode" },
      { address: "h100/t3", pane: "p5", space: "train", status: "done", agent: "agy" },
      { address: "vsg/t1", pane: "p6", space: "box", status: "idle", agent: "codex" },
    ],
    hcDetailsByAddr: {
      t1: { state: "live", status: { state: "idle", app: "codex" }, foreground: { pid: 101, argv: ["codex"] }, cwd: "/repo" },
      t2: { state: "live", status: { state: "working", app: "opencode" }, foreground: { pid: 103, argv: ["opencode"] }, cwd: "/repo" },
      "h100/t1": { state: "live", status: { state: "idle", app: "claude-code" }, foreground: { pid: 201, argv: ["claude"] }, cwd: "/root/proj" },
      "h100/t2": { state: "live", status: { state: "blocked", app: "opencode" }, foreground: { pid: 202, argv: ["opencode"] }, cwd: "/root/proj" },
      "h100/t3": { state: "live", status: { state: "done", app: "agy" }, foreground: { pid: 203, argv: ["agy"] }, cwd: "/root/proj" },
      "vsg/t1": { state: "live", status: { state: "idle", app: "codex" }, foreground: { pid: 301, argv: ["codex"] }, cwd: "/work" },
      shell1: { state: "live", status: { state: "idle" }, foreground: { pid: 999, argv: ["zsh"] }, cwd: "/tmp" },
    },
    procByMachine: {
      local: darwinParsed,
      h100: linuxParsed,
    },
    cliRecordsByMachine: {
      local: {
        codex: { installed: true, owner: "host", excluded: false, version: "0.180.0", latest: "0.180.0", inode: "22222" },
        opencode: { installed: true, owner: "host", excluded: false, version: "2.7.0", latest: "2.7.0", inode: "77777" },
      },
      h100: {
        claude: { installed: true, owner: "host", excluded: false, version: "2.1.346", latest: "2.1.350", inode: "88888" },
        opencode: { installed: true, owner: "host", excluded: false, version: "2.7.0", latest: "2.7.0", inode: "77777" },
        agy: { installed: true, owner: "host", excluded: false, version: "1.9.4", latest: "1.9.4", inode: "44445" },
      },
      vsg: {
        codex: vsgCodex,
      },
    },
  });

  // Plain shell is excluded; local sorts before h100 and vsg.
  assert.equal(merged.length, 6);
  assert.equal(merged[0].machine, "local");
  assert.equal(merged[1].machine, "local");

  const byAddr = Object.fromEntries(merged.map((a) => [a.address, a]));
  assert.equal(byAddr["t1"].running, "0.172.0");
  assert.equal(byAddr["t1"].evidence, "versioned-exe");
  assert.equal(byAddr["t1"].relation, "older");
  assert.equal(byAddr["t1"].needsRestart, true);
  assert.equal(byAddr["t1"].canRestart, true);

  // Working agent with .old binary: flagged as replaced, NEVER restartable!
  assert.equal(byAddr["t2"].relation, "replaced");
  assert.equal(byAddr["t2"].running, null, "must never fake disk version as running version for .old binary");
  assert.equal(byAddr["t2"].runningLabel, "Old binary (restart needed)");
  assert.equal(byAddr["t2"].needsRestart, true);
  assert.equal(byAddr["t2"].canRestart, false, "working agent must never be eligible for restart");

  // Same versioned exe on h100
  assert.equal(byAddr["h100/t1"].running, "2.1.346");
  assert.equal(byAddr["h100/t1"].relation, "same");
  assert.equal(byAddr["h100/t1"].needsRestart, false);

  // Blocked agent with (deleted) exe: flagged as replaced, NEVER restartable!
  assert.equal(byAddr["h100/t2"].relation, "replaced");
  assert.equal(byAddr["h100/t2"].needsRestart, true);
  assert.equal(byAddr["h100/t2"].canRestart, false, "blocked agent must never be eligible for restart");

  // Inode mismatch on h100/t3 (44444 vs disk 44445) while done: restartable!
  assert.equal(byAddr["h100/t3"].relation, "replaced");
  assert.equal(byAddr["h100/t3"].evidence, "inode-mismatch");
  assert.equal(byAddr["h100/t3"].running, null);
  assert.equal(byAddr["h100/t3"].canRestart, true);

  // Container agent on vsg: excluded!
  assert.equal(byAddr["vsg/t1"].relation, "container");
  assert.equal(byAddr["vsg/t1"].needsRestart, false);
  assert.equal(byAddr["vsg/t1"].canRestart, false);

  // Bulk idle restart filter returns ONLY t1 and h100/t3 (skips working t2, blocked h100/t2, container vsg/t1, same h100/t1).
  const restartable = runtime.filterRestartableIdleAgents(merged);
  assert.deepEqual(restartable.map((a) => a.address), ["t1", "h100/t3"]);

  // 5. Safe resume planning: exact session ID vs manual guide (never guesses --continue / --last).
  const claudeResume = runtime.buildSafeResumePlan(
    { cli: "claude", address: "h100/t1", cwd: "/root/proj", argv: ["claude", "--model", "opus"] },
    "11111111-2222-3333-4444-555555555555",
    "/root/.local/bin/claude",
  );
  assert.equal(claudeResume.mode, "resume");
  assert.match(claudeResume.command, /--resume 11111111-2222-3333-4444-555555555555/);

  const unprovenResume = runtime.buildSafeResumePlan(
    { cli: "claude", address: "t1", cwd: "/repo", argv: ["claude"] },
    null,
  );
  assert.equal(unprovenResume.mode, "manual-guide");
  assert.equal(unprovenResume.command, undefined);
  assert.ok(!String(unprovenResume.guidance).includes("--continue"));

  const codexUnproven = runtime.buildSafeResumePlan(
    { cli: "codex", address: "t1", cwd: "/repo", argv: ["codex"] },
    "",
  );
  assert.equal(codexUnproven.mode, "manual-guide");
  assert.ok(!String(codexUnproven.guidance).includes("--last"));

  // 6. Magpie local notice parser (real ~/.config/magpie JSON formats & hushed future timestamp).
  const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);
  const magpieReal = runtime.parseMagpieUpdateState({
    updateBehindRaw: JSON.stringify({ base: "0.1.8071", hushed: "0001-01-01T00:00:00Z", urgent: "0.1.8170" }),
    pluginUpdatesRaw: JSON.stringify({ checked: "2027-01-01T10:00:00Z", waiting: null, updated: [{ name: "a" }] }),
    nowMs,
  });
  assert.ok(magpieReal && magpieReal.hasUpdate);
  assert.equal(magpieReal.pluginsBehind, 0);
  assert.equal(magpieReal.summary, "magpie 0.1.8071 → 0.1.8170");

  const magpieHushedFuture = runtime.parseMagpieUpdateState({
    updateBehindRaw: JSON.stringify({ base: "0.1.8071", hushed: "2027-01-02T00:00:00Z", urgent: "0.1.8170" }),
    pluginUpdatesRaw: JSON.stringify({ checked: "2027-01-01T10:00:00Z", waiting: null, updated: [] }),
    nowMs,
  });
  assert.equal(magpieHushedFuture, null, "future hushed timestamp must suppress core magpie alert");

  const magpie = runtime.parseMagpieUpdateState({
    updateBehindRaw: JSON.stringify({ base: "0.1.8071", hushed: "0001-01-01T00:00:00Z", urgent: "0.1.8185" }),
    pluginUpdatesRaw: JSON.stringify({ checked: "2027-01-01T10:00:00Z", waiting: ["p1", "p2"], updated: [] }),
    nowMs,
  });
  assert.ok(magpie && magpie.hasUpdate);
  assert.equal(magpie.pluginsBehind, 2);
  assert.equal(magpie.summary, "magpie 0.1.8071 → 0.1.8185 · 2 plugin updates");
  assert.equal(runtime.parseMagpieUpdateState({ updateBehindRaw: "{bad json" }), null);

  // 6b. classifyAgentRuntime with missing procInfo & non-container returns unknown / needsRestart: false.
  const unknownRt = runtime.classifyAgentRuntime({
    cli: "claude",
    procInfo: null,
    cliRecord: { installed: true, owner: "host", excluded: false, version: "2.1.346", latest: "2.1.350" },
  });
  assert.equal(unknownRt.relation, "unknown");
  assert.equal(unknownRt.needsRestart, false);

  // 6c. Candidate terminal filtering skips ordinary zsh/ssh shells.
  const candidates = runtime.filterCandidateAddresses({
    herdrAgents: [{ address: "t-agent" }],
    herdrTerminals: [
      { address: "t-zsh", program: { name: "zsh", argv: ["-zsh"] } },
      { address: "t-ssh", program: { name: "ssh", argv: ["ssh", "elo"] } },
      { address: "t-codex", program: { name: "codex", argv: ["codex"] } },
      { address: "t-custom", program: { agent: "claude-code", name: "node" } },
    ],
    hcList: [
      { address: "t-hc-zsh", status: { app: "zsh" } },
      { address: "t-hc-agy", status: { app: "agy" } },
    ],
  });
  assert.deepEqual(candidates.sort(), ["t-agent", "t-codex", "t-custom", "t-hc-agy"]);

  // 6d. Readable space/tab names in mergeRunningAgents.
  const namedMerged = runtime.mergeRunningAgents({
    herdrAgents: [
      { address: "t1rt", pane: "p1", space: "sp-uuid-1", tab: "tb-uuid-1", status: "idle", agent: "codex" },
      { address: "t2rt", pane: "p2", space: "sp-uuid-2", space_name: "direct-sp", tab_name: "2", status: "idle", agent: "claude" },
    ],
    spaceNames: { "sp-uuid-1": "herdr" },
    tabNames: { "tb-uuid-1": "1" },
  });
  const byNamed = Object.fromEntries(namedMerged.map((a) => [a.address, a]));
  assert.equal(byNamed["t1rt"].spaceName, "herdr");
  assert.equal(byNamed["t1rt"].tabName, "1");
  assert.equal(byNamed["t2rt"].space_name, "direct-sp");
  assert.equal(byNamed["t2rt"].tab_name, "2");

  // 6e. layouts/orca.json mounts cli-updater as a 0px block.
  const orcaLayout = JSON.parse(fs.readFileSync(path.join(__dirname, "../../layouts/orca.json"), "utf8"));
  const updaterMount = (orcaLayout.children || []).find((c) => c.id === "cli-updater");
  assert.ok(updaterMount && updaterMount.content?.mod === "cli-updater" && updaterMount.size?.px === 0);

  // 7. State defaults, hush, log sanitization (20-entry cap), summary, and dialogSize clamping.
  const st = stateMod.defaultState();
  assert.equal(st.config.autoUpdate, false, "global autoUpdate must default to false");
  assert.equal(stateMod.isAutoUpdateEnabled(st, "local", "claude"), false);
  stateMod.toggleAutoUpdate(st, "local", "claude");
  assert.equal(stateMod.isAutoUpdateEnabled(st, "local", "claude"), true);
  assert.equal(stateMod.isAutoUpdateEnabled(st, "h100", "claude"), false);

  st.machines = {
    local: {
      online: true,
      clis: {
        claude: { installed: true, owner: "host", excluded: false, version: "2.1.346", latest: "2.1.350" },
        codex: vsgCodex,
      },
    },
  };
  assert.equal(stateMod.computeSummary(st, merged, false).cliUpdates, 1);
  assert.equal(stateMod.computeSummary(st, merged, false).outdatedAgents, 4);
  stateMod.toggleHush(st, "local", "claude", "2.1.350");
  assert.equal(stateMod.computeSummary(st, merged, false).cliUpdates, 0, "hushed version must not count in cliUpdates");

  const sanitized = stateMod.sanitizeLogMessage("ANTHROPIC_API_KEY=sk-secret123456 Bearer tok_abcdef1234 ok");
  assert.ok(!sanitized.includes("sk-secret123456"));
  assert.ok(!sanitized.includes("tok_abcdef1234"));
  assert.ok(sanitized.includes("[REDACTED]"));
  for (let i = 0; i < 25; i++) stateMod.appendLog(st, { action: "test", message: `msg-${i}` });
  assert.equal(st.logs.length, 20, "logs must cap at 20 entries");

  assert.deepEqual(stateMod.dialogSize({ width: 1600, height: 1000 }), { width: 960, height: 680 });
  assert.deepEqual(stateMod.dialogSize({ width: 700, height: 500 }), { width: 652, height: 452 });

  // 8. Sandbox integration tests for main.js (checking() guard, no setTimeout/setInterval, ScrollHandle release, UI & restart safety).
  const mainSrc = fs.readFileSync(path.join(__dirname, "main.js"), "utf8");
  assert.ok(!/\bsetTimeout\b/.test(mainSrc), "main.js must not use setTimeout");
  assert.ok(!/\bsetInterval\b/.test(mainSrc), "main.js must not use setInterval");

  const mainBody = mainSrc
    .replace(/^import[\s\S]*?from\s+"[^"]+";\s*$/gm, "")
    .replace("export default class", "class") + "\n({ CliUpdater })";

  let isChecking = true;
  let timerCount = 0;
  let execCalls = [];
  let hcCalls = [];
  let writeCalls = [];
  let runCalls = [];
  let notifyCalls = [];
  let lastOverlay = null;
  let mockProps = {};
  const sharedMap = new Map();
  let renderedIds = [];
  let renderedTexts = [];
  let clickHandlers = new Map();
  let mockAgents = [];
  let mockTerminals = [];
  let mockSpaces = [{ id: "sp-uuid-1", name: "herdr", tabs: [{ id: "tb-uuid-1", name: "1" }] }];
  let mockMachines = [{ name: "h100", online: true, layout: "ok" }];
  let activeHcGet = 0, peakHcGet = 0;
  let activeExec = 0, peakExec = 0;

  function mkEl() {
    let curId = null;
    const node = new Proxy({}, {
      get: (_, k) => (...args) => {
        if (k === "id" && typeof args[0] === "string") {
          curId = args[0];
          renderedIds.push(args[0]);
        }
        if (k === "child" && typeof args[0] === "string") {
          renderedTexts.push(args[0]);
        }
        if (k === "on_click" && curId && typeof args[0] === "function") {
          clickHandlers.set(curId, args[0]);
        }
        if (k === "when" && args[0]) args[1](node);
        return node;
      },
    });
    return node;
  }

  let liveHcGetStatus = "idle";
  const env = {
    View: class {},
    div: mkEl,
    svg: mkEl,
    h_flex: mkEl,
    v_flex: mkEl,
    ScrollHandle: { new: () => ({ released: false, release() { this.released = true; } }) },
    Scrollbar: { vertical: mkEl },
    agents: () => mockAgents,
    terminals: () => mockTerminals,
    spaces: () => mockSpaces,
    machines: () => mockMachines,
    appHome: () => "/app",
    home: () => "/Users/me",
    checking: () => isChecking,
    closeOverlay: () => {},
    openOverlay: (spec) => { lastOverlay = spec; return "ov-cli-1"; },
    exec: async (bin, args, opts) => {
      execCalls.push([bin, args, opts]);
      activeExec += 1;
      if (activeExec > peakExec) peakExec = activeExec;
      await new Promise((r) => setImmediate(r));
      activeExec -= 1;
      return { code: 1, stdout: "", stderr: "" };
    },
    hc: async (args) => {
      hcCalls.push(args);
      if (args[0] === "get") {
        activeHcGet += 1;
        if (activeHcGet > peakHcGet) peakHcGet = activeHcGet;
        await new Promise((r) => setImmediate(r));
        activeHcGet -= 1;
        return { code: 0, stdout: JSON.stringify({ state: "live", status: { state: liveHcGetStatus, app: "codex" }, foreground: { pid: 101, argv: ["codex"] }, pid: 50 }) };
      }
      return { code: 0, stdout: JSON.stringify({ terminals: [] }) };
    },
    nextCommand: () => new Promise(() => {}),
    notify: (n) => notifyCalls.push(n),
    props: () => mockProps,
    readTextFile: async () => null,
    writeTextFile: async (...args) => writeCalls.push(args),
    run: (name, args) => runCalls.push([name, args]),
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    settings: () => ({ checkIntervalHours: 6, claudeChannel: "stable" }),
    theme: () => ({}),
    window: { viewport_size: () => ({ width: 800, height: 600 }) },
    ...catalog,
    ...runtime,
    ...stateMod,
    Date,
    Math,
    JSON,
    Object,
    Array,
    Number,
    String,
    Boolean,
    Set,
    Map,
    Promise,
    Buffer,
  };

  const { CliUpdater } = vm.runInNewContext(mainBody, env);
  const spawned = [];
  const cx = {
    spawn(fn) {
      const p = Promise.resolve().then(() => fn(cx));
      spawned.push(p);
      return p;
    },
    sleep: async () => {},
    timer: { every() { timerCount += 1; } },
    notify() {},
  };

  // checking() === true must forbid timers, exec, hc, writeTextFile.
  isChecking = true;
  mockProps = {};
  const checkView = new CliUpdater();
  checkView.init({}, cx);
  assert.equal(timerCount, 0, "checking() must not register timers");
  assert.equal(execCalls.length, 0, "checking() must not call exec");
  assert.equal(hcCalls.length, 0, "checking() must not call hc");
  assert.equal(writeCalls.length, 0, "checking() must not write files");
  assert.equal(checkView.scroll, null);

  // Live dialog view: open() clamping, UI tabs, close() releasing ScrollHandles.
  isChecking = false;
  const mainView = new CliUpdater();
  mainView.viewport = { width: 800, height: 600 };
  mainView.state = st;
  mainView.runningAgents = merged;
  mainView.open();
  assert.equal(lastOverlay.mod, "cli-updater");
  assert.equal(lastOverlay.width, 752);
  assert.equal(lastOverlay.height, 552);

  mockProps = { view: "dialog", overlay: "ov-cli-1", state: st, runningAgents: merged };
  const dlg = new CliUpdater();
  dlg.init({}, cx);
  dlg.state.magpieNotice = magpie;
  dlg.runningAgents = merged;

  renderedIds = [];
  clickHandlers.clear();
  dlg.render(cx);
  assert.ok(renderedIds.includes("cli-updater-dialog"));
  assert.ok(renderedIds.includes("tab-agents"));
  assert.ok(renderedIds.includes("tab-clis"));
  assert.ok(renderedIds.includes("restart-t1"), "idle outdated agent shows Restart button");
  assert.ok(!renderedIds.includes("restart-t2"), "working agent must not show Restart button");
  assert.ok(!renderedIds.includes("restart-h100/t2"), "blocked agent must not show Restart button");
  assert.ok(!renderedIds.includes("restart-vsg/t1"), "container agent must not show Restart button");

  // Clicking Restart opens secondary confirmation bar rather than immediately executing.
  hcCalls = [];
  clickHandlers.get("restart-t1")({}, { stop_propagation() {}, notify() {} });
  assert.ok(dlg.pendingConfirm && dlg.pendingConfirm.kind === "restart-one", "Restart must require secondary confirmation");
  assert.equal(hcCalls.length, 0, "must not touch hc before user confirms");

  // Pre-execution live status re-check: if agent became working, abort safely.
  liveHcGetStatus = "working";
  const resWorking = await dlg.executeRestartOne(byAddr["t1"], cx);
  assert.equal(resWorking.restarted, false);
  assert.equal(resWorking.guided, false);
  assert.ok(notifyCalls.some((n) => /working/i.test(n.body)), "must warn when live re-check sees working");

  // If idle but session ID cannot be proven, focus terminal and show manual guidance (never send keys/continue).
  liveHcGetStatus = "idle";
  runCalls = [];
  hcCalls = [];
  const resGuided = await dlg.executeRestartOne(byAddr["t1"], cx);
  assert.equal(resGuided.restarted, false);
  assert.equal(resGuided.guided, true);
  assert.equal(JSON.stringify(runCalls.at(-1)), JSON.stringify(["pane.focus", { pane: "p1" }]));
  assert.ok(!hcCalls.some((a) => a[0] === "keys" || a[0] === "send"), "must not send keys/commands without proven session ID");

  // Switch to Machine CLIs tab and verify Magpie banner and container exclusion.
  dlg.tab = "clis";
  renderedIds = [];
  dlg.render(cx);
  assert.ok(renderedIds.includes("cli-magpie-banner"), "Machine CLIs tab shows local Magpie notice banner");
  assert.ok(renderedIds.includes("update-local-claude"), "host CLI shows Update button");
  assert.ok(!renderedIds.includes("update-local-codex"), "container CLI must not show Update button");

  // Concurrency caps & candidate filtering in refreshRunningAgents and checkAll.
  await Promise.all(spawned.splice(0));
  const concView = new CliUpdater();
  concView.isDialog = true;
  concView.tab = "agents";
  concView.agentFilter = "all";
  concView.state = stateMod.defaultState();
  concView.runningAgents = [];
  concView.busy = false;
  concView.busyKeys = new Set();
  concView.resolvedHomes = new Map();
  concView.scroll = null;
  concView.cliScroll = null;

  mockMachines = [
    { name: "m1", online: true, layout: "ok" },
    { name: "m2", online: true, layout: "ok" },
    { name: "m3", online: true, layout: "ok" },
  ];
  mockAgents = Array.from({ length: 7 }, (_, i) => ({
    address: `t${i}rt`,
    pane: `p${i}`,
    space: "sp-uuid-1",
    tab: "tb-uuid-1",
    status: "idle",
    agent: "codex",
  }));
  mockTerminals = Array.from({ length: 30 }, (_, i) => ({
    address: `zsh-${i}`,
    program: { name: "zsh", argv: ["-zsh"] },
  }));
  hcCalls = [];
  execCalls = [];
  peakHcGet = 0;
  peakExec = 0;
  await concView.checkAll(cx, { includeUpstream: true });
  const hcGetAddrs = hcCalls.filter((a) => a[0] === "get").map((a) => a[2]);
  assert.equal(hcGetAddrs.length, 7, "must skip all 30 ordinary zsh terminals before hc get");
  assert.ok(!hcGetAddrs.some((a) => a.startsWith("zsh-")));
  assert.ok(peakHcGet <= 3, `hc get concurrency must stay <= 3, got ${peakHcGet}`);
  assert.ok(peakExec <= 2, `exec concurrency (probeMachine/upstream/proc) must stay <= 2, got ${peakExec}`);

  // Readable Space / Tab name renders in agent row UI.
  concView.tab = "agents";
  renderedTexts = [];
  concView.render(cx);
  assert.ok(renderedTexts.includes("herdr / 1 · t0rt"), `expected readable space/tab label, got ${JSON.stringify(renderedTexts)}`);

  // close() releases both ScrollHandles.
  const s1 = dlg.scroll;
  const s2 = dlg.cliScroll;
  dlg.close();
  assert.equal(s1.released, true);
  assert.equal(s2.released, true);

  console.log("cli-updater: ok");
})();
