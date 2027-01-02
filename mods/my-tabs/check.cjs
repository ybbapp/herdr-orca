// node mods/my-tabs/check.cjs: sidebar button, pinned rail, and the workspace host capsule.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function element(src) {
  const node = { items: [], handlers: {}, style: {}, src: src ?? null };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "when") { if (args[0]) args[1](proxy); }
      else if (key === "child") node.items.push(args[0]);
      else if (key === "children") node.items.push(...args[0]);
      else if (key.startsWith("on_")) { node.handlers[key] = args.at(-1); node.handlers[key + "_" + args[0]] = args.at(-1); }
      else if (key === "id") node.key = args[0];
      else node.style[key] = args[0];
      return proxy;
    };
  } });
  return proxy;
}
const find = (node, id) => !node || typeof node !== "object" ? null : node.key === id ? node : node.items.map(c => find(c, id)).find(Boolean) ?? null;
function texts(node, out = []) {
  if (!node || typeof node !== "object") return out;
  for (const item of node.items ?? []) {
    if (typeof item === "string") out.push(item);
    else texts(item, out);
  }
  return out;
}
function icons(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (node.src) out.push(node);
  for (const item of node.items ?? []) icons(item, out);
  return out;
}
const childIds = (node) => (node?.items ?? []).map((item) => item?.key).filter(Boolean);

const state = {}, calls = [], pending = [], notices = [], execCalls = [], sharedWrites = [];
const overlays = [], closedOverlays = [];
let overlaySeq = 0, currentProps = {}, lastInput = null;
let sidebar, agentList = [], paneList = [], termList = [], focusState = null, spaceList = [], runHook = null;
let checkingFlag = false;
let execImpl = () => ({ code: 1, stdout: "", stderr: "" });
const themeColors = {
  raised: "#raised", border: "#border", muted: "#muted", dim: "#dim", accent: "#accent",
  selected: "#selected", chrome: "#chrome", hover: "#hover", foreground: "#fg",
  popover: "#popover", background: "#bg", input: "#input", solid: "#solid", solid_foreground: "#solid-fg",
  working: "#working", blocked: "#blocked", done: "#done",
};
const InputState = {
  new: ({ value = "" } = {}) => {
    const handlers = {};
    const field = {
      text: value,
      selected: null,
      focusCount: 0,
      on(ev, fn) { handlers[ev] = fn; },
      emit(ev, e = {}, cx = mockCx) { handlers[ev]?.(e, cx); },
      value: () => field.text,
      set_selected_range(r) { field.selected = JSON.parse(JSON.stringify(r)); },
      focus() { field.focusCount += 1; },
    };
    lastInput = field;
    return field;
  },
};
const Input = { new: () => element() };
const env = {
  View: class {}, div: element, h_flex: element, v_flex: element, svg: element, image: element, InputState, Input,
  theme: () => themeColors, settings: () => ({ zoom: 1 }), window: () => ({ platform: "macos" }),
  layout: () => ({ id: "root", children: [sidebar] }), shared: (k) => state[k],
  setShared: (k, v) => {
    const copy = v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    sharedWrites.push([k, copy]);
    state[k] = copy;
  },
  checking: () => checkingFlag,
  props: () => currentProps,
  run: (name, args) => {
    const copy = JSON.parse(JSON.stringify(args));
    calls.push([name, copy]);
    if (runHook) runHook(name, copy);
  },
  agents: () => agentList, spaces: () => spaceList, panes: () => paneList, terminals: () => termList, focused: () => focusState,
  openOverlay: (spec) => {
    const id = `ov-${++overlaySeq}`;
    overlays.push(JSON.parse(JSON.stringify({ id, ...spec })));
    return id;
  },
  closeOverlay: (id) => { closedOverlays.push(id); },
  exec: (cmd, args) => {
    execCalls.push([cmd, args == null ? args : JSON.parse(JSON.stringify(args))]);
    return execImpl(cmd, args);
  },
  notify: (n) => notices.push(n),
  nextCommand: () => new Promise((r) => pending.push(r)),
  localStorage: { getItem: () => null, setItem() {} },
};
const source = fs.readFileSync(path.join(__dirname, "main.js"), "utf8")
  .replace(/^import .*;\r?\n/gm, "").replace("export default class", "globalThis.Mod = class");
const context = vm.createContext(env);
vm.runInContext(source, context);
const tabs = new context.Mod();
const mockCx = { spawn(fn) { fn(mockCx); }, sleep: () => new Promise((r) => setImmediate(r)), notify() {} };
tabs.init({}, mockCx);
const dispatch = async (cmd) => { pending.shift()(cmd); await new Promise((r) => setImmediate(r)); };

// Shown at full width: workspace-chrome already draws the toggle, so this bar does not.
sidebar = { id: "sidebar", size: { px: 268 } };
assert.equal(find(tabs.render(), "sidebar-toggle"), null);
assert.deepEqual(calls, []);

const bar = tabs.render();
assert.equal(find(bar, "nav-issues"), null);
for (const [name, label] of [["automations", "Automations"], ["better-config", "Mod settings"]]) {
  const entry = find(bar, "nav-" + name);
  assert.equal(entry.style.tooltip, label);
  entry.handlers.on_click();
  assert.deepEqual(calls.pop(), ["mod.open", { name }]);
}

// Attention and work can coexist. Reading a result clears only that agent.
spaceList = [{ id: "s1", active: true, tabs: [{ id: "ta", name: "A" }, { id: "tb", name: "B" }] }];
agentList = [
  { address: "a", tab: "ta", status: "done" },
  { address: "b", tab: "tb", status: "done" },
  { address: "c", tab: "ta", status: "blocked" },
];
termList = [{ address: "helper", state: "live", parent: "a", status: "working" }];
const tab = id => find(tabs.render(), "tab-" + id);
const unread = n => n?.style?.bg === "#done" || Boolean(n?.items?.some(unread));
assert(texts(tab("ta")).includes("!"));
assert(!unread(tab("ta")));
assert(icons(tab("ta")).some(n => n.style.spin === 900));
assert(unread(tab("tb")));
assert(!icons(tab("tb")).some(n => n.style.spin === 900));
agentList[2].status = "idle";
assert(unread(tab("ta")));
agentList[0].status = "idle";
assert(!unread(tab("ta")));
assert(unread(tab("tb")));
agentList = []; termList = []; spaceList = [];

// Unnamed tabs default to their agent pane's custom name (trimmed), while named tabs and non-agent panes stay separate.
{
  const tabLabel = (id) => texts(tab(id)).join("");
  spaceList = [{
    id: "s-names",
    active: true,
    tabs: [
      { id: "t-agent", name: "1", named: false },
      { id: "t-zoom", name: "2", named: false, zoomed: true },
      { id: "t-named", name: "Custom", named: true },
      { id: "t-shell", name: "1", named: false },
      { id: "t-multi", name: "1", named: false },
      { id: "t-empty", name: "1", named: false },
    ],
  }];
  paneList = [
    { pane: "pa1", tab: "t-agent", program: { agent: true, name: "Claude" }, name: "  Auth fix  " },
    { pane: "pz1", tab: "t-zoom", program: { agent: true, name: "Claude" }, name: "  Auth fix  " },
    { pane: "pn1", tab: "t-named", program: { agent: true, name: "Claude" }, name: "Auth fix" },
    { pane: "ps1", tab: "t-shell", program: { agent: true, name: "Claude" }, name: null },
    { pane: "ps2", tab: "t-shell", program: { agent: false, shell: true, name: "zsh" }, name: "logs" },
    { pane: "pm1", tab: "t-multi", program: { agent: true, name: "Claude" }, name: "   " },
    { pane: "pm2", tab: "t-multi", program: { agent: true, name: "Codex" }, name: "Reviewer" },
    { pane: "pe1", tab: "t-empty", program: { agent: true, name: "Claude" }, name: null },
    { pane: "pe2", tab: "t-empty", status: "idle", name: "   " },
  ];
  assert.equal(tabLabel("t-agent"), "Auth fix");
  assert.equal(tabLabel("t-zoom"), "Auth fix Z");
  assert.equal(tabLabel("t-named"), "Custom");
  assert.equal(tabLabel("t-shell"), "1");
  assert.equal(tabLabel("t-multi"), "Reviewer");
  assert.equal(tabLabel("t-empty"), "1");
  paneList = []; spaceList = [];
}

{
  const key = "better-sidebar.global-workspace";
  state[key] = "mypeless";
  state["better-sidebar.pin-order"] = ["elo/s"];
  const remote = { id: "elo/s", machine: "elo", name: "mypeless", active: false,
    tabs: [{ id: "elo/r", name: "Remote", active: true }, { id: "elo/b", name: "B" }] };
  const local = { id: "s", machine: null, name: "mypeless", active: true,
    tabs: [{ id: "l", name: "Local", active: true }] };
  spaceList = [remote, local];
  const strip = () => childIds(find(tabs.render(), "tab-scroll"));
  assert.deepEqual(strip(), ["workspace-host-s", "tab-l", "workspace-host-elo/s", "tab-elo/r", "tab-elo/b"]);
  assert(!find(tabs.render(), "close-elo/r"));
  const drag = (a, b) => {
    tab(a).handlers.on_mouse_down_left({}, { stop_propagation() {} });
    tab(b).handlers.on_mouse_up();
  };
  calls.length = 0;
  drag("l", "elo/b");
  assert.equal(calls.length, 0);
  drag("elo/b", "elo/b");
  assert.deepEqual(calls, [["space.select", { id: "elo/s" }], ["tab.select", { id: "elo/b" }]]);
  calls.length = 0;
  context.navigateTab("next-tab");
  context.navigateTab("prev-tab");
  context.navigateTab("select-tab:3");
  context.navigateTab("select-tab:9");
  assert.deepEqual(calls, ["elo/r", "elo/b", "elo/b"].flatMap(id =>
    [["space.select", { id: "elo/s" }], ["tab.select", { id }]]));
  local.active = false; remote.active = true;
  calls.length = 0;
  context.navigateTab("select-tab:1");
  assert.deepEqual(calls, [["space.select", { id: "s" }], ["tab.select", { id: "l" }]]);
  assert.equal(strip().length, 5);
  local.name = "other";
  assert.deepEqual(strip(), ["tab-elo/r", "tab-elo/b"]);
  local.name = remote.name;
  state[key] = null;
  assert.deepEqual(strip(), ["tab-elo/r", "tab-elo/b"]);
  calls.length = 0;
  context.navigateTab("select-tab:1");
  context.navigateTab("next-tab");
  assert.deepEqual(calls, [["tab.select", { index: 1 }], ["tab.next", {}]]);
  delete state["better-sidebar.pin-order"];
  delete state[key];
  spaceList = [];
}

// Hidden: the button is still there, to show it again, and it toggles the sidebar.
calls.length = 0;
sidebar = { id: "sidebar", hidden: true, size: { px: 268 } };
let button = find(tabs.render(), "sidebar-toggle");
assert.equal(button.style.tooltip, "Show sidebar");
assert.deepEqual(calls, [], "hidden is left alone");
button.handlers.on_click();
assert.deepEqual(calls, [["layout.toggle", { id: "sidebar" }]]);

// Narrow widths must stay visible, even mid-drag. Only a click restores width.
calls.length = 0;
state["sidebar.width"] = 300;
for (const px of [159, 120, 76, 44]) {
  sidebar = { id: "sidebar", size: { px } };
  button = find(tabs.render(), "sidebar-toggle");
  assert.deepEqual(calls, []);
}
button.handlers.on_click();
assert.deepEqual(calls.pop(), ["layout.resize", { id: "sidebar", px: 300 }]);
delete state["sidebar.width"];
button.handlers.on_click();
assert.deepEqual(calls.pop(), ["layout.resize", { id: "sidebar", px: 268 }]);

(async () => {
  // Cycle panes strictly within the active tab, wrapping at both ends.
  paneList = [
    { pane: "p1", tab: "t1", focused: true },
    { pane: "p2", tab: "t1", focused: false },
    { pane: "p3", tab: "t1", focused: false },
    { pane: "other", tab: "t2", focused: false },
  ];
  focusState = { space: "s1", tab: "t1", pane: "p1" };
  calls.length = 0;
  await dispatch("next-pane");
  await dispatch("prev-pane");
  assert.deepEqual(calls, [
    ["pane.focus", { pane: "p2" }],
    ["pane.focus", { pane: "p3" }],
  ]);

  focusState = { space: "s1", tab: "t1", pane: "p3" };
  calls.length = 0;
  await dispatch("next-pane");
  assert.deepEqual(calls, [["pane.focus", { pane: "p1" }]]);

  // Single-pane tab: no-op.
  paneList = [{ pane: "solo", tab: "t2", focused: true, terminal: "term-solo" }];
  focusState = { space: "s1", tab: "t2", pane: "solo" };
  calls.length = 0;
  await dispatch("next-pane");
  await dispatch("prev-pane");
  await dispatch("detach-pane:solo");
  assert.deepEqual(calls, []);

  // Mod pane (no terminal): detach is a no-op.
  paneList = [
    { pane: "p1", tab: "t1", focused: true, terminal: "term1" },
    { pane: "pmod", tab: "t1", focused: false, terminal: null, mod: "files" },
  ];
  calls.length = 0;
  await dispatch("detach-pane:pmod");
  assert.deepEqual(calls, []);

  // Detaching an unnamed terminal pane parks it, keeps it in a new tab, and clears raw terminal address name.
  spaceList = [{ id: "s1", active: true, tabs: [{ id: "t1", name: "1", named: false }] }];
  paneList = [
    { pane: "p1", tab: "t1", focused: true, terminal: "t10", name: null },
    { pane: "p2", tab: "t1", focused: false, terminal: "t11", name: null },
  ];
  termList = [
    { address: "t10", state: "live", labels: { "herdr.tab": "t1" } },
    { address: "t11", state: "live", labels: { "herdr.tab": "t1" } },
  ];
  calls.length = 0;
  runHook = (name, args) => {
    if (name === "terminal.park" && args.terminal === "t11") {
      setImmediate(() => {
        paneList = paneList.filter((x) => x.terminal !== "t11");
        termList = termList.map((x) => (x.address === "t11" ? { ...x, labels: {} } : x));
      });
    } else if (name === "terminal.keep" && args.terminal === "t11") {
      setImmediate(() => {
        spaceList[0].tabs.push({ id: "t_new", name: "t11", named: true });
        paneList.push({ pane: "p_new", tab: "t_new", focused: true, terminal: "t11", name: null });
      });
    }
  };
  await dispatch("detach-pane:p2");
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [
    ["terminal.park", { terminal: "t11" }],
    ["terminal.keep", { terminal: "t11", place: "tab" }],
    ["tab.rename", { id: "t_new", name: "" }],
  ]);

  // Detaching a named pane restores its custom name on the new tab and selects its space if inactive.
  spaceList = [{ id: "s1", active: false, tabs: [{ id: "t1", name: "1", named: false }] }];
  paneList = [
    { pane: "p1", tab: "t1", focused: true, terminal: "elo/t20", name: null },
    { pane: "p2", tab: "t1", focused: false, terminal: "elo/t21", name: "api logs" },
  ];
  termList = [
    { address: "elo/t20", state: "live", labels: { "herdr.tab": "t1" } },
    { address: "elo/t21", state: "live", labels: { "herdr.tab": "t1" } },
  ];
  calls.length = 0;
  runHook = (name, args) => {
    if (name === "terminal.park" && args.terminal === "elo/t21") {
      setImmediate(() => {
        paneList = paneList.filter((x) => x.terminal !== "elo/t21");
        termList = termList.map((x) => (x.address === "elo/t21" ? { ...x, labels: {} } : x));
      });
    } else if (name === "space.select" && args.id === "s1") {
      setImmediate(() => { spaceList[0].active = true; });
    } else if (name === "terminal.keep" && args.terminal === "elo/t21") {
      setImmediate(() => {
        spaceList[0].tabs.push({ id: "elo/t_new", name: "t21", named: true });
        paneList.push({ pane: "elo/p_new", tab: "elo/t_new", focused: true, terminal: "elo/t21", name: null });
      });
    }
  };
  await dispatch("detach-pane:p2");
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, [
    ["terminal.park", { terminal: "elo/t21" }],
    ["space.select", { id: "s1" }],
    ["terminal.keep", { terminal: "elo/t21", place: "tab" }],
    ["tab.rename", { id: "elo/t_new", name: "api logs" }],
  ]);
  runHook = null;

  // Let the default init's hostname lookup finish before host tests swap exec.
  for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));

  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r)); };
  const boot = () => {
    const view = new context.Mod();
    const cx = { spawn(fn) { fn(cx); }, notify() {}, sleep: () => new Promise((r) => setImmediate(r)) };
    view.init({}, cx);
    return view;
  };
  const labelOf = (node) => texts(node).join("");
  const textNode = (node) => {
    const walk = (n) => {
      if (!n || typeof n !== "object") return null;
      if (n.style?.max_w === 130) return n;
      for (const item of n.items ?? []) {
        const found = walk(item);
        if (found) return found;
      }
      return null;
    };
    return walk(node);
  };

  // No active space: no host capsule, even if a machine name exists on an inactive space.
  spaceList = [];
  sidebar = { id: "sidebar", size: { px: 268 } };
  assert.equal(find(tabs.render(), "workspace-host"), null);
  spaceList = [{ id: "s-off", active: false, machine: "elo", tabs: [] }];
  assert.equal(find(tabs.render(), "workspace-host"), null);

  // Remote active space: server icon, machine name, accent capsule. No remote command.
  execCalls.length = 0;
  spaceList = [{ id: "s-remote", active: true, machine: "elo", tabs: [{ id: "t1", name: "1", active: true }] }];
  sidebar = { id: "sidebar", size: { px: 268 } };
  let tree = tabs.render();
  let host = find(tree, "workspace-host");
  assert.ok(host, "remote space renders workspace-host");
  assert.equal(labelOf(host), "elo");
  assert.equal(host.style.tooltip, "Remote: elo");
  assert.equal(icons(host)[0].src, "mods/workspace-chrome/server.svg");
  assert.equal(icons(host)[0].style.size, 12);
  assert.equal(icons(host)[0].style.text_color, "#accent");
  assert.equal(host.style.bg, "#accent33");
  assert.equal(host.style.border_color, "#accent");
  assert.equal(host.style.text_color, "#accent");
  assert.equal(host.style.h, 24);
  assert.equal(host.style.rounded, 6);
  assert.equal(host.style.text_size, 11.5);
  assert.equal(host.style.mr, 4);
  assert.ok("font_medium" in host.style);
  assert.equal(textNode(host).style.max_w, 130);
  assert.ok("truncate" in textNode(host).style);
  assert.equal(execCalls.some((call) => call[1]?.on), false, "remote badge runs no remote command");
  let ids = childIds(tree);
  assert.equal(ids.indexOf("sidebar-toggle"), -1);
  assert.ok(ids.indexOf("workspace-host") >= 0 && ids.indexOf("workspace-host") < ids.indexOf("tab-scroll"));
  assert.equal(ids[0], "workspace-host");

  // Hidden sidebar: toggle, then the host capsule, then the tabs.
  sidebar = { id: "sidebar", hidden: true, size: { px: 268 } };
  tree = tabs.render();
  ids = childIds(tree);
  assert.ok(ids.indexOf("sidebar-toggle") < ids.indexOf("workspace-host"));
  assert.ok(ids.indexOf("workspace-host") < ids.indexOf("tab-scroll"));
  assert.equal(find(tree, "sidebar-toggle").style.tooltip, "Show sidebar");

  // Local space prefers the cache on the first paint, before hostname returns.
  checkingFlag = false;
  state["my-tabs.local-host"] = "cached-box";
  let held;
  execImpl = () => new Promise((resolve) => { held = resolve; });
  execCalls.length = 0;
  sharedWrites.length = 0;
  spaceList = [{ id: "s-local", active: true, machine: null, tabs: [] }];
  sidebar = { id: "sidebar", size: { px: 268 } };
  let view = boot();
  host = find(view.render(), "workspace-host");
  assert.equal(labelOf(host), "cached-box");
  assert.equal(host.style.tooltip, "Local: cached-box");
  assert.equal(icons(host)[0].src, "mods/workspace-chrome/monitor.svg");
  assert.equal(icons(host)[0].style.text_color, "#dim");
  assert.equal(host.style.bg, "#raised");
  assert.equal(host.style.border_color, "#border");
  assert.equal(host.style.text_color, "#muted");
  assert.equal(execCalls[0][0], "hostname");
  assert.deepEqual(execCalls[0][1], ["-s"]);
  assert.equal(sharedWrites.length, 0, "unchanged cache is not written before hostname returns");
  held({ code: 0, stdout: "cached-box\n" });
  await flush();
  assert.equal(sharedWrites.filter(([key]) => key === "my-tabs.local-host").length, 0, "same hostname is not rewritten");
  assert.equal(labelOf(find(view.render(), "workspace-host")), "cached-box");

  // hostname -s wins, trimmed, and is cached only when it changes.
  delete state["my-tabs.local-host"];
  execCalls.length = 0;
  sharedWrites.length = 0;
  execImpl = () => ({ code: 0, stdout: "  box \n" });
  view = boot();
  await flush();
  host = find(view.render(), "workspace-host");
  assert.equal(labelOf(host), "box");
  assert.equal(host.style.tooltip, "Local: box");
  assert.equal(icons(host)[0].src, "mods/workspace-chrome/monitor.svg");
  assert.equal(state["my-tabs.local-host"], "box");
  assert.deepEqual(execCalls, [["hostname", ["-s"]]]);
  assert.deepEqual(sharedWrites.filter(([key]) => key === "my-tabs.local-host"), [["my-tabs.local-host", "box"]]);

  // hostname -s missing or empty: strip the domain from `hostname`, then "Local".
  execCalls.length = 0;
  sharedWrites.length = 0;
  delete state["my-tabs.local-host"];
  execImpl = (_cmd, args) => args?.[0] === "-s"
    ? { code: 1, stdout: "ignored\n", stderr: "no" }
    : { code: 0, stdout: "long.example.com\n" };
  view = boot();
  await flush();
  assert.equal(labelOf(find(view.render(), "workspace-host")), "long");
  assert.equal(state["my-tabs.local-host"], "long");
  assert.deepEqual(execCalls, [["hostname", ["-s"]], ["hostname", []]]);

  execCalls.length = 0;
  sharedWrites.length = 0;
  delete state["my-tabs.local-host"];
  execImpl = () => ({ code: 0, stdout: "   \n" });
  view = boot();
  await flush();
  assert.equal(labelOf(find(view.render(), "workspace-host")), "Local");
  assert.equal(state["my-tabs.local-host"], "Local");
  assert.deepEqual(execCalls, [["hostname", ["-s"]], ["hostname", []]]);

  execCalls.length = 0;
  sharedWrites.length = 0;
  delete state["my-tabs.local-host"];
  execImpl = () => { throw new Error("hostname missing"); };
  view = boot();
  await flush();
  assert.equal(labelOf(find(view.render(), "workspace-host")), "Local");
  assert.equal(find(view.render(), "workspace-host").style.tooltip, "Local: Local");
  assert.equal(state["my-tabs.local-host"], "Local");

  // checking() must not exec or setShared, but a cached name still paints.
  checkingFlag = true;
  execCalls.length = 0;
  sharedWrites.length = 0;
  state["my-tabs.local-host"] = "from-cache";
  execImpl = () => { throw new Error("exec during check"); };
  const setSharedBoom = env.setShared;
  env.setShared = () => { throw new Error("setShared during check"); };
  view = boot();
  host = find(view.render(), "workspace-host");
  assert.equal(labelOf(host), "from-cache");
  assert.equal(icons(host)[0].src, "mods/workspace-chrome/monitor.svg");
  assert.equal(execCalls.length, 0);
  assert.equal(sharedWrites.length, 0);
  delete state["my-tabs.local-host"];
  view = boot();
  assert.equal(find(view.render(), "workspace-host"), null);
  assert.equal(execCalls.length, 0);
  env.setShared = setSharedBoom;
  checkingFlag = false;

  // ctrl-2 rename cycling: pane -> tab -> close, plus dialog view behavior
  delete state["my-tabs.rename-overlay"];
  overlays.length = 0;
  closedOverlays.length = 0;
  calls.length = 0;
  spaceList = [{ id: "s1", active: true, tabs: [{ id: "t1", name: "1", named: false, active: true }] }];
  paneList = [{ pane: "p1", tab: "t1", name: "API Server", focused: true }];
  focusState = { space: "s1", tab: "t1", pane: "p1" };

  // 1) First ctrl-2 opens pane rename dialog with pane.name
  await dispatch("rename");
  assert.equal(overlays.length, 1);
  const ovPane = overlays[0];
  assert.equal(ovPane.mod, "my-tabs");
  assert.equal(ovPane.kind, "dialog");
  assert.equal(ovPane.width, 380);
  assert.equal(ovPane.height, 196);
  assert.deepEqual(ovPane.props, { rename: { mode: "pane", targetId: "p1", value: "API Server" } });
  assert.deepEqual(state["my-tabs.rename-overlay"], { overlayId: ovPane.id, mode: "pane", targetId: "p1" });

  // 2) Second ctrl-2 closes pane dialog and opens tab rename dialog; unnamed tab has value ""
  await dispatch("rename");
  assert.deepEqual(closedOverlays, [ovPane.id]);
  assert.equal(overlays.length, 2);
  const ovTabUnnamed = overlays[1];
  assert.deepEqual(ovTabUnnamed.props, { rename: { mode: "tab", targetId: "t1", value: "" } });
  assert.deepEqual(state["my-tabs.rename-overlay"], { overlayId: ovTabUnnamed.id, mode: "tab", targetId: "t1" });

  // 3) Third ctrl-2 closes tab dialog and clears shared state
  await dispatch("rename");
  assert.deepEqual(closedOverlays, [ovPane.id, ovTabUnnamed.id]);
  assert.equal(state["my-tabs.rename-overlay"], null);

  // Named tab carries tab.name on second press
  spaceList = [{ id: "s1", active: true, tabs: [{ id: "t1", name: "Backend", named: true, active: true }] }];
  await dispatch("rename");
  const ovPane2 = overlays.at(-1);
  await dispatch("rename");
  const ovTabNamed = overlays.at(-1);
  assert.equal(closedOverlays.at(-1), ovPane2.id);
  assert.deepEqual(ovTabNamed.props, { rename: { mode: "tab", targetId: "t1", value: "Backend" } });
  await dispatch("rename");
  assert.equal(state["my-tabs.rename-overlay"], null);

  // 4) No focused pane opens tab dialog directly
  paneList = [];
  focusState = { space: "s1", tab: "t1" };
  await dispatch("rename");
  const ovDirectTab = overlays.at(-1);
  assert.deepEqual(ovDirectTab.props, { rename: { mode: "tab", targetId: "t1", value: "Backend" } });
  assert.deepEqual(state["my-tabs.rename-overlay"], { overlayId: ovDirectTab.id, mode: "tab", targetId: "t1" });
  await dispatch("rename");
  assert.equal(state["my-tabs.rename-overlay"], null);

  // 5) Dialog view instance: no nextCommand(), no hostname exec, submit runs rename, stale close() safe
  execCalls.length = 0;
  calls.length = 0;
  closedOverlays.length = 0;
  const pendingBefore = pending.length;
  const timers = [];
  const dialogCx = {
    spawn() { throw new Error("dialog view must not spawn background tasks"); },
    notify() {},
    focus_handle() { return { id: "fh" }; },
    timer: { after(ms, fn) { timers.push([ms, fn]); } },
  };
  currentProps = { overlay: "ov-pane-live", rename: { mode: "pane", targetId: "p1", value: "API Server" } };
  state["my-tabs.rename-overlay"] = { overlayId: "ov-pane-live", mode: "pane", targetId: "p1" };
  const paneDialog = new context.Mod();
  paneDialog.init({}, dialogCx);
  assert.equal(pending.length, pendingBefore, "dialog view must not call nextCommand()");
  assert.equal(execCalls.length, 0, "dialog view must not exec hostname");
  assert.deepEqual(lastInput.selected, { start: 0, end: "API Server".length });
  assert.equal(lastInput.focusCount, 1);
  assert.equal(timers.length, 1);
  assert.equal(timers[0][0], 600);
  const paneTree = paneDialog.render(dialogCx);
  const paneTexts = texts(paneTree);
  assert.ok(paneTexts.includes("Rename pane"));
  assert.ok(paneTexts.includes("Empty: unnamed · Ctrl+2 again for tab"));

  // Submit pane dialog
  lastInput.text = "Worker";
  lastInput.emit("change", {}, dialogCx);
  lastInput.emit("submit", {}, dialogCx);
  assert.equal(state["my-tabs.rename-overlay"], null);
  assert.deepEqual(closedOverlays, ["ov-pane-live"]);
  assert.deepEqual(calls, [["pane.rename", { pane: "p1", name: "Worker" }]]);

  // Tab dialog submit
  calls.length = 0;
  closedOverlays.length = 0;
  currentProps = { overlay: "ov-tab-live", rename: { mode: "tab", targetId: "t1", value: "" } };
  state["my-tabs.rename-overlay"] = { overlayId: "ov-tab-live", mode: "tab", targetId: "t1" };
  const tabDialog = new context.Mod();
  tabDialog.init({}, dialogCx);
  assert.equal(lastInput.selected, null);
  const tabTree = tabDialog.render(dialogCx);
  const tabTexts = texts(tabTree);
  assert.ok(tabTexts.includes("Rename tab"));
  assert.ok(tabTexts.includes("Empty: its number · Ctrl+2 again closes"));
  lastInput.text = "Docs";
  lastInput.emit("change", {}, dialogCx);
  lastInput.emit("submit", {}, dialogCx);
  assert.equal(state["my-tabs.rename-overlay"], null);
  assert.deepEqual(closedOverlays, ["ov-tab-live"]);
  assert.deepEqual(calls, [["tab.rename", { id: "t1", name: "Docs" }]]);

  // Stale close() must not clobber newer overlay state; matching close() clears it
  state["my-tabs.rename-overlay"] = { overlayId: "ov-new", mode: "tab", targetId: "t1" };
  currentProps = { overlay: "ov-old", rename: { mode: "pane", targetId: "p1", value: "" } };
  paneDialog.close();
  assert.deepEqual(state["my-tabs.rename-overlay"], { overlayId: "ov-new", mode: "tab", targetId: "t1" });
  currentProps = { overlay: "ov-new", rename: { mode: "tab", targetId: "t1", value: "" } };
  tabDialog.close();
  assert.equal(state["my-tabs.rename-overlay"], null);
  currentProps = {};

  // 6) close-pane / close-tab triggered by keyboard (ask === true) closes active overlays instead of closing underlying pane/tab
  spaceList = [{ id: "s1", active: true, tabs: [{ id: "t1", name: "T1", active: true }, { id: "t2", name: "T2" }] }];
  paneList = [
    { pane: "p1", tab: "t1", focused: true },
    { pane: "p2", tab: "t1", focused: false },
  ];
  focusState = { space: "s1", tab: "t1", pane: "p1" };

  // 6a) my-tabs.rename-overlay open -> close-pane closes rename overlay without calling pane.close
  calls.length = 0;
  closedOverlays.length = 0;
  state["my-tabs.rename-overlay"] = { overlayId: "ov-ren-1", mode: "pane", targetId: "p1" };
  await dispatch("close-pane");
  assert.deepEqual(closedOverlays, ["ov-ren-1"]);
  assert.equal(state["my-tabs.rename-overlay"], null);
  assert.deepEqual(calls, []);

  // 6b) my-tabs.rename-overlay open -> close-tab closes rename overlay without calling tab.close
  calls.length = 0;
  closedOverlays.length = 0;
  state["my-tabs.rename-overlay"] = { overlayId: "ov-ren-2", mode: "tab", targetId: "t1" };
  await dispatch("close-tab");
  assert.deepEqual(closedOverlays, ["ov-ren-2"]);
  assert.equal(state["my-tabs.rename-overlay"], null);
  assert.deepEqual(calls, []);

  // 6c) orca.bottom-popup open -> close-pane closes bottom popup and clears active/overlayId without calling pane.close
  calls.length = 0;
  closedOverlays.length = 0;
  state["orca.bottom-popup"] = { active: "usage", last: "usage", overlayId: "ov-pop-1" };
  await dispatch("close-pane");
  assert.deepEqual(closedOverlays, ["ov-pop-1"]);
  assert.deepEqual(state["orca.bottom-popup"], { active: null, last: "usage", overlayId: null });
  assert.deepEqual(calls, []);

  // 6d) Explicit close-pane:p1 still calls pane.close even if an overlay state exists
  calls.length = 0;
  closedOverlays.length = 0;
  state["orca.bottom-popup"] = { active: "inbox", last: "inbox", overlayId: "ov-pop-2" };
  await dispatch("close-pane:p1");
  assert.deepEqual(closedOverlays, []);
  assert.deepEqual(calls, [["pane.close", { pane: "p1" }]]);
  delete state["orca.bottom-popup"];

  console.log("my-tabs: ok");
})();
