// node mods/better-sidebar/views/folders.check.cjs: folder files are per machine, their writer
// survives Unicode, and nested folders carry a parent without unbounded or cyclic nesting.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const sourcePath = path.join(__dirname, "folders.js");
const source = fs.readFileSync(sourcePath, "utf8");

// Copied verbatim from folders.js: the host has no Buffer, so the writer does its own UTF-8.
const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function base64(text) {
  const bytes = [];
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += BASE64[(n >> 18) & 63] + BASE64[(n >> 12) & 63] +
      (i + 1 < bytes.length ? BASE64[(n >> 6) & 63] : "=") +
      (i + 2 < bytes.length ? BASE64[n & 63] : "=");
  }
  return out;
}

// The arguments of every call to `name`, with nested parentheses and quoted strings handled.
function callArguments(text, name) {
  const calls = [];
  const opening = new RegExp(`\\b${name}\\(`, "g");
  let match;
  while ((match = opening.exec(text))) {
    let depth = 1;
    let quote = null;
    let i = opening.lastIndex;
    for (; i < text.length && depth > 0; i++) {
      const ch = text[i];
      if (quote) {
        if (ch === "\\") i++;
        else if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'" || ch === "`") {
        quote = ch;
      } else if (ch === "(") {
        depth++;
      } else if (ch === ")") {
        depth--;
      }
    }
    calls.push(text.slice(opening.lastIndex, i - 1));
  }
  return calls;
}

// Runs the real folders.js in a sandbox with a fake herdr host: one in-memory file per machine.
function loadFolders(options = {}) {
  const sharedState = {};
  const files = new Map();
  const reads = [];
  const host = {
    appHome: () => "/home/me",
    checking: () => false,
    shared: (k) => sharedState[k],
    setShared: (k, v) => { sharedState[k] = JSON.parse(JSON.stringify(v)); },
    readTextFile: async (file, opts) => {
      if (options.read) {
        const value = await options.read({ file, opts, files, reads });
        reads.push({ value, at: reads.length });
        return value;
      }
      return files.has(file) ? files.get(file) : null;
    },
    exec: async (name, args, opts) => {
      if (name === "printenv") return { code: 0, stdout: "/home/me\n" };
      if (options.exec) return options.exec({ name, args, opts, files });
      const command = args?.[1] ?? "";
      const match = command.match(/^f='([^']*)'; d='([^']*)'; t="\$d\/\.\.\/\.folders\.json\.tmp\."\$\$; mkdir -p "\$d" && printf %s '([^']*)' \| base64 -d > "\$t" && mv "\$t" "\$f"$/);
      if (!match) return { code: 1, stdout: "" };
      files.set(match[1], Buffer.from(match[3], "base64").toString("utf8"));
      return { code: 0, stdout: "" };
    },
  };
  const body = source
    .replace(/^import [\s\S]*?;\r?\n/gm, "")
    .replace(/^export /gm, "")
    .replace(/^export \{[^}]*\};?$/gm, "")
    + "\nObject.assign(globalThis, { readGroups, childrenOf, folderDepth, newGroupWith, deleteGroup, partOf, diskForm, parseText, readMachine, reloadMachine, setFold });";
  const ctx = vm.createContext({ ...host });
  vm.runInContext(body, ctx);
  ctx.__files = files;
  ctx.__reads = reads;
  ctx.__shared = sharedState;
  return ctx;
}

// Copied from the render rule (not from folders.js): walk parents on one machine with a
// visited set; a revisit clamps the folder to top level. The test proves the exports obey this.
function walkParent(groups, id) {
  const g = groups.find((x) => x.id === id);
  if (!g) return { id, parent: null, depth: 0 };
  const m = g.home ?? null;
  const byId = new Map(groups.filter((x) => (x.home ?? null) === m).map((x) => [x.id, x]));
  const seen = new Set([id]);
  let parent = g.parent ?? null;
  let depth = 0;
  while (parent) {
    if (!byId.has(parent) || seen.has(parent)) return { id, parent: null, depth: 0 };
    seen.add(parent);
    depth += 1;
    parent = byId.get(parent).parent ?? null;
  }
  return { id, parent: g.parent ?? null, depth };
}

// What the reference walk says the children of `parentId` on machine `m` are, in array order.
function walkChildren(groups, m, parentId) {
  return groups
    .filter((g) => (g.home ?? null) === m)
    .filter((g) => walkParent(groups, g.id).parent === (parentId ?? null))
    .map((g) => g.id);
}

function checkNesting() {
  const ctx = loadFolders();
  const g = (id, parent, home = null) => ({ id, name: id, color: "ansi4", home, parent });
  // The sandbox has its own Array prototype, so copy ids out before comparing.
  const ids = (groups) => Array.from(groups, (x) => x.id);

  // parent round-trips through partOf() and diskForm(), and old files (no parent) read as null.
  const round = vm.runInContext(`(() => {
    const next = { groups: [
      { id: "a", name: "A", color: "ansi4", home: null, parent: null },
      { id: "b", name: "B", color: "ansi6", home: null, parent: "a" },
      { id: "c", name: "C", color: "ansi2", home: "vps", parent: "b" },
    ], projects: {}, folds: {} };
    const pa = partOf(null, next), pb = partOf("vps", next);
    return { pa, pb, da: diskForm(null, pa), parsed: parseText(JSON.stringify(diskForm(null, pa)), null) };
  })()`, ctx);
  assert.deepEqual(JSON.parse(JSON.stringify(round.pa.groups.map((x) => [x.id, x.parent]))),
    [["a", null], ["b", "a"]], "partOf must carry parent on this computer's folders");
  assert.deepEqual(JSON.parse(JSON.stringify(round.pb.groups.map((x) => [x.id, x.parent]))),
    [["c", "b"]], "partOf must carry parent through as-is");
  assert.deepEqual(JSON.parse(JSON.stringify(round.da.groups.map((x) => x.parent))), [null, "a"],
    "diskForm must keep parent");
  assert.deepEqual(JSON.parse(JSON.stringify(round.parsed.groups.map((x) => x.parent))), [null, "a"],
    "a written file must read back with the same parents");
  const vpsBack = vm.runInContext(
    `parseText(JSON.stringify(diskForm("vps", partOf("vps", { groups: [
      { id: "c", name: "C", color: null, home: "vps", parent: "b" },
    ], projects: {}, folds: {} }))), "vps")`, ctx);
  assert.equal(vpsBack.groups[0].parent, null,
    "a parent absent from the same machine's file must read as null, not cross machines");

  const old = vm.runInContext(
    `parseText(JSON.stringify({ version: 1, groups: [{ id: "old", name: "old", color: null, home: null }] }), null)`,
    ctx);
  assert.equal(old.groups[0].parent, null, "an old file without parent must read as null");

  // childrenOf/folderDepth exist and match the renderer's own cycle walk.
  assert.equal(typeof ctx.childrenOf, "function", "folders.js must export childrenOf");
  assert.equal(typeof ctx.folderDepth, "function", "folders.js must export folderDepth");
  const deep = { groups: [g("a"), g("b", "a"), g("c", "b"), g("d", "c"), g("e", "d")] };
  assert.deepEqual(deep.groups.map((x) => ctx.folderDepth(deep, x.id)), [0, 1, 2, 2, 2],
    "folderDepth must clamp at 2");

  // Stable order is groups-array order, not sorted by id.
  const order = { groups: [g("z", "p"), g("p"), g("a", "p")] };
  assert.deepEqual(ids(ctx.childrenOf(order, null, "p")), ["z", "a"],
    "childrenOf must keep groups-array order");

  // Cycles are clamped to top level, never walked forever; a missing parent does the same.
  const cyc = { groups: [g("x", "y"), g("y", "x"), g("lonely", "gone")] };
  assert.deepEqual(cyc.groups.map((x) => walkParent(cyc.groups, x.id).depth), [0, 0, 0],
    "the local walk must clamp a cycle and a missing parent to top level");
  assert.deepEqual(cyc.groups.map((x) => ctx.folderDepth(cyc, x.id)), [0, 0, 0],
    "folderDepth must clamp a cycle and a missing parent to top level");
  assert.deepEqual(ids(ctx.childrenOf(cyc, null, null)), ["x", "y", "lonely"],
    "cycle members and orphans are top-level children, not children of each other");
  assert.deepEqual(ids(ctx.childrenOf(cyc, null, "x")), [],
    "a cycle must not make one folder the child of another");
  const self = { groups: [g("s", "s")] };
  assert.equal(ctx.folderDepth(self, "s"), 0, "a self-parent must read as top level");
  assert.deepEqual(ids(ctx.childrenOf(self, null, "s")), []);

  // Parents are per machine: the same id on another machine is not a parent here.
  const cross = { groups: [g("m1", null, null), g("c", "m1", "vps")] };
  assert.equal(ctx.folderDepth(cross, "c"), 0, "a parent on another machine is ignored");
  assert.deepEqual(ids(ctx.childrenOf(cross, "vps", null)), ["c"]);
  assert.equal(ctx.folderDepth({ groups: [] }, "nope"), 0, "unknown id reads as depth 0");

  // Every fixture's depth and children match the independent walk, including the clamp.
  const fixtures = [deep, order, cyc, self, cross];
  for (const f of fixtures) {
    for (const x of f.groups) {
      assert.equal(ctx.folderDepth(f, x.id), Math.min(walkParent(f.groups, x.id).depth, 2),
        `folderDepth(${x.id}) must match the reference walk`);
    }
    for (const parentId of [null, ...f.groups.map((x) => x.id)]) {
      const m = f.groups.find((x) => x.id === parentId)?.home ?? null;
      assert.deepEqual(ids(ctx.childrenOf(f, m, parentId)),
        walkChildren(f.groups, m, parentId),
        `childrenOf(${parentId ?? "top"}) must match the reference walk`);
    }
  }

  // newGroupWith nests under its last argument; deleteGroup moves its children up.
  const root = ctx.newGroupWith(null, null, "root");
  const kid = ctx.newGroupWith(null, null, "kid", null, root);
  const grandkid = ctx.newGroupWith(null, null, "grandkid", null, kid);
  let s = ctx.readGroups();
  const of = (id) => s.groups.find((x) => x.id === id);
  assert.equal(of(root).parent, null, "a folder without parentId is top level");
  assert.equal(of(kid).parent, root, "newGroupWith must nest under parentId");
  assert.equal(of(grandkid).parent, kid);
  assert.deepEqual(ids(ctx.childrenOf(s, null, root)), [kid]);
  assert.equal(ctx.folderDepth(s, grandkid), 2);
  ctx.deleteGroup(kid);
  s = ctx.readGroups();
  assert.equal(ctx.readGroups().groups.some((x) => x.id === kid), false, "deleteGroup removes the folder");
  assert.equal(s.groups.find((x) => x.id === grandkid).parent, root,
    "deleteGroup must move children up to the deleted folder's parent");
  assert.deepEqual(ids(ctx.childrenOf(s, null, root)), [grandkid]);
}

function checkFolderOwnership() {
  const ctx = loadFolders();
  const repo = JSON.stringify(["elo", "/Users/evlic/x/.git"]);
  const space = "space:elo/sp123";
  const text = JSON.stringify({
    version: 1,
    groups: [
      { id: "local", name: "Local", color: null, home: null, parent: null },
      { id: "empty", name: "Empty", color: null, home: null, parent: null },
    ],
    projects: { [repo]: "local", [space]: "local" },
    folds: {},
  });

  const round = vm.runInContext(
    `(() => {
      const repo = ${JSON.stringify(repo)};
      const space = ${JSON.stringify(space)};
      const first = parseText(${JSON.stringify(text)}, null);
      const part = partOf(null, first);
      const disk = diskForm(null, part);
      const second = parseText(JSON.stringify(disk), null);
      return { first, part, disk, second };
    })()`, ctx);
  const copy = (v) => JSON.parse(JSON.stringify(v));
  const projects = copy(round.first.projects);

  assert.deepEqual(Object.keys(projects).sort(), [repo, space].sort(),
    "a local folder must keep units that live on another machine");
  assert.equal(projects[repo], "local", "a foreign repo key must stay filed");
  assert.equal(projects[space], "local", "a foreign space key must stay filed");
  assert.deepEqual(Object.keys(copy(round.part.projects)).sort(), [repo, space].sort(),
    "partOf must select projects by the folder's home, not the unit's machine");
  assert.deepEqual(copy(round.disk.projects), { [repo]: "local", [space]: "local" },
    "diskForm(null, ...) must not localize or rewrite keys on another machine");
  assert.deepEqual(copy(round.second.projects), projects,
    "parseText -> diskForm -> parseText must round-trip foreign unit keys unchanged");
  assert.deepEqual(copy(round.second.groups).map((g) => g.id), ["local", "empty"],
    "a folder with no local units must survive the round-trip");

  const remote = vm.runInContext(
    `(() => {
      const repo = ${JSON.stringify(repo)};
      const space = ${JSON.stringify(space)};
      const localRepo = JSON.stringify(["vps", "/home/vps/x/.git"]);
      const localSpace = "space:vps/s9";
      const next = {
        groups: [{ id: "vps-folder", name: "VPS", color: null, home: "vps", parent: null }],
        projects: { [repo]: "vps-folder", [space]: "vps-folder", [localRepo]: "vps-folder", [localSpace]: "vps-folder" },
        folds: {},
      };
      const disk = diskForm("vps", partOf("vps", next));
      const back = parseText(JSON.stringify(disk), "vps");
      return { disk, back };
    })()`, ctx);
  assert.deepEqual(copy(remote.disk.projects), {
    [repo]: "vps-folder",
    [space]: "vps-folder",
    [JSON.stringify([null, "/home/vps/x/.git"])]: "vps-folder",
    "space:s9": "vps-folder",
  }, "vps's file must localize only its own keys and keep elo's keys intact");
  assert.deepEqual(copy(remote.back.projects), {
    [repo]: "vps-folder",
    [space]: "vps-folder",
    [JSON.stringify(["vps", "/home/vps/x/.git"])]: "vps-folder",
    "space:vps/s9": "vps-folder",
  }, "a remote file's own units must come back qualified, with foreign units unchanged");

  const empty = vm.runInContext(
    `(() => {
      const first = parseText(JSON.stringify({ version: 1, groups: [
        { id: "empty", name: "Empty", color: null, home: null, parent: null },
      ], projects: {}, folds: {} }), null);
      return parseText(JSON.stringify(diskForm(null, partOf(null, first))), null);
    })()`, ctx);
  assert.deepEqual(copy(empty.groups).map((g) => g.id), ["empty"],
    "writing a folder with no units must not drop the folder");
}

function checkReadWriteOrdering() {
  const file = "/home/me/data/folders.json";
  const stale = JSON.stringify({
    version: 1,
    groups: [{ id: "calo", name: "calo", color: null, home: null, parent: null }],
    projects: {},
    folds: { "|calo": false },
  });
  let disk = stale;
  let released;
  const release = new Promise((resolve) => (released = resolve));
  let writeStarted;
  const started = new Promise((resolve) => (writeStarted = resolve));
  const ctx = loadFolders({
    async read() {
      if (ctx.__reads.length === 0) return disk;
      await release;
      return disk;
    },
    async exec({ name, args }) {
      if (name === "printenv") return { code: 0, stdout: "/home/me\n" };
      const command = args?.[1] ?? "";
      const match = command.match(/^f='([^']*)'; d='([^']*)'; t="\$d\/\.\.\/\.folders\.json\.tmp\."\$\$; mkdir -p "\$d" && printf %s '([^']*)' \| base64 -d > "\$t" && mv "\$t" "\$f"$/);
      if (!match) return { code: 1, stdout: "" };
      writeStarted();
      assert.equal(ctx.__reads.length, 1,
        "a read must wait for the write instead of reading the old file while it is in flight");
      await release;
      disk = Buffer.from(match[3], "base64").toString("utf8");
      return { code: 0, stdout: "" };
    },
  });

  return (async () => {
    await ctx.readMachine(null);
    ctx.setFold("calo", null, true);
    const reload = ctx.reloadMachine(null, { spawn: (fn) => fn({ notify() {} }) });
    await started;
    released();
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    await reload;
    const folds = JSON.parse(JSON.stringify(ctx.readGroups().folds));
    assert.equal(folds["|calo"], true,
      "a read racing a write must not publish the pre-write fold state");
    assert.equal(JSON.parse(disk).folds["|calo"], true,
      "the write must land after the delayed read");
    assert.ok(ctx.__reads.length >= 2, "the racing read must be retried after the write settles");
  })();
}

async function checkWriteWaitsForRead() {
  const stale = JSON.stringify({
    version: 1,
    groups: [{ id: "calo", name: "calo", color: null, home: null, parent: null }],
    projects: {},
    folds: { "|calo": false },
  });
  let disk = stale;
  let releaseRead;
  const holdRead = new Promise((resolve) => (releaseRead = resolve));
  let readStarted;
  const started = new Promise((resolve) => (readStarted = resolve));
  const ctx = loadFolders({
    async read() {
      if (ctx.__reads.length === 0) return disk;
      readStarted();
      await holdRead;
      return disk;
    },
    async exec({ name, args }) {
      if (name === "printenv") return { code: 0, stdout: "/home/me\n" };
      const match = (args?.[1] ?? "").match(/^f='([^']*)'; d='([^']*)'; t="\$d\/\.\.\/\.folders\.json\.tmp\."\$\$; mkdir -p "\$d" && printf %s '([^']*)' \| base64 -d > "\$t" && mv "\$t" "\$f"$/);
      if (!match) return { code: 1, stdout: "" };
      assert.equal(held, 1, "the write must wait for an older read to finish");
      disk = Buffer.from(match[3], "base64").toString("utf8");
      return { code: 0, stdout: "" };
    },
  });
  let held = 0;

  await ctx.readMachine(null);
  const reload = ctx.reloadMachine(null, { spawn: (fn) => fn({ notify() {} }) });
  await started;
  held = 1;
  ctx.setFold("calo", null, true);
  await new Promise((resolve) => setImmediate(resolve));
  releaseRead();
  await reload;
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(ctx.readGroups().folds["|calo"], true,
    "an older read must not overwrite the fold after the write");
  assert.equal(JSON.parse(disk).folds["|calo"], true,
    "the write must still land after the older read");
}

async function checkFailedWriteStaysAuthoritative() {
  const text = JSON.stringify({
    version: 1,
    groups: [{ id: "calo", name: "calo", color: null, home: null, parent: null }],
    projects: {},
    folds: { "|calo": false },
  });
  let reads = 0;
  const ctx = loadFolders({
    read: async () => {
      reads += 1;
      return text;
    },
    exec: async ({ name }) => name === "printenv"
      ? { code: 0, stdout: "/home/me\n" }
      : { code: 1, stdout: "" },
  });

  await ctx.readMachine(null);
  ctx.setFold("calo", null, true);
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
  await ctx.reloadMachine(null, { spawn: (fn) => fn({ notify() {} }) });
  assert.equal(ctx.readGroups().folds["|calo"], true,
    "a failed write must keep the in-memory fold instead of publishing the old file");
  assert.equal(reads, 1,
    "a failed write must not be re-read as the authoritative list");
}

async function check() {
  checkNesting();
  checkFolderOwnership();
  await checkReadWriteOrdering();
  await checkWriteWaitsForRead();
  await checkFailedWriteStaysAuthoritative();
  const bodies = [
    ["pure ASCII", "Orca folders: notes, branches and tabs"],
    ["CJK", "文件夹 / 项目 / 工作树"],
    ["emoji with surrogate pairs", "fix 🐳 then 🚀 👩‍💻"],
    ["JSON with a CJK folder name", JSON.stringify({
      version: 1,
      groups: [{ id: "gabc", name: "客户项目", color: "ansi4", home: null }],
    }, null, 2) + "\n"],
  ];
  for (const [label, text] of bodies) {
    assert.equal(base64(text), Buffer.from(text, "utf8").toString("base64"),
      `${label} base64 differs from Buffer`);
  }

  assert.match(source, /const FILE = "data\/folders\.json";/,
    "folders.js must keep its file at data/folders.json");
  assert.match(source, /herdr-app\/\$\{FILE\}|\.config\/herdr-app\/" \+ FILE|data\/folders\.json/,
    "folders.js file path must be <home>/.config/herdr-app/data/folders.json");
  assert.match(source, /appHome\(\)/,
    "folders.js must resolve this computer's folder through appHome()");

  assert.ok(!source.includes("writeTextFile"),
    "folders.js must not use writeTextFile; remote writes go through exec(\"sh\", [...])");
  const execCalls = callArguments(source, "exec");
  assert.ok(execCalls.some((args) => args.trim().startsWith('"sh", [')),
    "folders.js must write files through exec(\"sh\", [...])");
  assert.ok(execCalls.some((args) => /on\(m\)|\{ on: /.test(args)),
    "folders.js must pass the machine to exec so a remote file is written remotely");
  assert.ok(/base64 -d/.test(source) && /\.tmp\./.test(source),
    "folders.js must write through a base64 decode into a unique temp file");
  assert.ok(/\.\.\/\.folders\.json\.tmp\./.test(source),
    "folders.js must stage its temp file outside the watched data folder");

  const readCalls = callArguments(source, "readTextFile");
  assert.ok(readCalls.length > 0, "folders.js must read machine files with readTextFile");
  for (const args of readCalls) {
    assert.match(args, /\{ on:|on\(m\)/,
      "folders.js must call readTextFile with { on: ... } so a remote file is read remotely");
  }

  const forbidden = [
    [/\bsetTimeout\s*\(/, "setTimeout"],
    [/\bsetInterval\s*\(/, "setInterval"],
    [/\bBuffer\b/, "Buffer"],
    [/\brequire\s*\(\s*["'](?:node:)?fs["']\s*\)/, 'require("fs")'],
  ];
  for (const [pattern, name] of forbidden) {
    assert.ok(!pattern.test(source), `folders.js must not use ${name}`);
  }

  const exports = [
    "readGroups", "groupsOn", "unitMachineOf", "fileUnder", "newGroupWith", "deleteGroup",
    "setFold", "toggleFold", "foldOthers", "changeGroups", "machineHome", "readMachine",
    "reloadMachine", "readMachines", "migrateShared", "GROUP_COLORS", "groupTint",
    "childrenOf", "folderDepth",
  ];
  for (const name of exports) {
    const pattern = new RegExp(
      `^export\\s+(?:async\\s+)?(?:function|const|let|var)\\s+${name}\\b|^export\\s*\\{[^}]*\\b${name}\\b`, "m");
    assert.match(source, pattern,
      `folders.js must export ${name}`);
  }
}

check().then(() => {
  console.log("folders: ok — base64, per-machine path, remote writes, reads, exports, nested parents");
}).catch((err) => {
  console.error(`folders: FAIL — ${err.message}`);
  process.exit(1);
});
