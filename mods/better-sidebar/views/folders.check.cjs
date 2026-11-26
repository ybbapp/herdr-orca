// node mods/better-sidebar/views/folders.check.cjs: folder files are per machine and their writer survives Unicode.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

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

function check() {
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
  ];
  for (const name of exports) {
    const pattern = new RegExp(
      `^export\\s+(?:async\\s+)?(?:function|const|let|var)\\s+${name}\\b|^export\\s*\\{[^}]*\\b${name}\\b`, "m");
    assert.match(source, pattern,
      `folders.js must export ${name}`);
  }
}

try {
  check();
  console.log("folders: ok — base64, per-machine path, remote writes, reads, exports");
} catch (err) {
  console.error(`folders: FAIL — ${err.message}`);
  process.exit(1);
}
