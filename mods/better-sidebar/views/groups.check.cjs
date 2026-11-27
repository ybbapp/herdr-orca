// node mods/better-sidebar/views/groups.check.cjs: folder drags reorder the owning
// machine's groups array, only among siblings, and re-parent without cycles.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "groups.js"), "utf8")
  .replace(/^import[\s\S]*?;\r?\n/gm, "")
  .replace(/^export \{[^}]*\};?$/gm, "")
  .replace(/^export /gm, "");

function element(kind = "div") {
  const node = { kind, key: null, items: [], handlers: {}, style: {}, hover: {} };
  const proxy = new Proxy(node, {
    get(target, key) {
      if (key in target) return target[key];
      return (...args) => {
        if (key === "id") target.key = args[0];
        else if (key === "when") { if (args[0]) args[1](proxy); }
        else if (key === "child") target.items.push(args[0]);
        else if (key === "children") target.items.push(...args[0]);
        else if (key === "hover") { args[0](element()); }
        else if (key.startsWith("on_") || key === "track_focus") {
          const event = key === "on_mouse_down" || key === "on_mouse_up" ? `${key}:${args[0]}` : key;
          target.handlers[event] = args[key === "on_mouse_down" || key === "on_mouse_up" ? 1 : 0];
        } else target.style[key] = args.length === 1 ? args[0] : args;
        return proxy;
      };
    },
  });
  return proxy;
}

const theme = new Proxy({ foreground: "#f4f4f6", dim: "#777", accent: "#5b8def", ansi1: "#d9649a",
  popover: "#202024", solid: "#f4f4f6", solid_foreground: "#202024", input: "#333", raised: "#292929",
  hover: "#28282c", muted: "#aaa", border: "#333" }, { get: (t, k) => t[k] ?? "#999" });

function load() {
  const ctx = vm.createContext({
    div: () => element(), h_flex: () => element("h"), v_flex: () => element("v"),
    InputState: { new: () => ({ on() {}, focus() {}, set_selected_range() {}, value: () => "" }) },
    Input: { new: () => element("input") },
    Icon: () => element("icon"),
    props: () => ({ mode: "menu" }), theme: () => theme,
    closeOverlay() {}, openOverlay() {},
    changeGroups() {}, readGroups: () => ctx.state,
    groupsOn: (s, m) => s.groups.filter((g) => (g.home ?? null) === (m ?? null)),
    childrenOf: () => [], folderDepth: () => 0, isFolded: () => false,
    setFold() {}, toggleFold() {}, foldOthers() {}, newGroupWith() {}, deleteGroup() {},
    fileUnder() {}, unitMachineOf: () => null, GROUP_COLORS: [], groupTint: () => null,
    Promise, JSON, Math, Set, Map, Object, Array, String, Boolean, Number,
  });
  ctx.state = { groups: [], projects: {}, folds: {} };
  vm.runInContext(source + `
    ;globalThis.placeFolder = placeFolder;
    ;globalThis.moveGroup = moveGroup;
    ;globalThis.moveGroupInto = moveGroupInto;
    ;globalThis.folderHeaderDown = folderHeaderDown;
    ;globalThis.folderHeaderMove = folderHeaderMove;
    ;globalThis.folderHeaderUp = folderHeaderUp;
    ;globalThis.folderDropMark = folderDropMark;
  `, ctx);
  return ctx;
}

const check = () => {
  const ctx = load();
  const g = (id, parent = null, home = null) => ({ id, name: id, color: null, home, parent });
  const state = ctx.state = { groups: [g("a"), g("b"), g("c")], projects: {}, folds: {} };
  ctx.changeGroups = (fn) => fn(state);

  // Reorder a folder before a sibling: the machine's groups array is the persisted order.
  assert.equal(ctx.moveGroup("a", "b"), true);
  assert.deepEqual(state.groups.map((x) => x.id), ["a", "b", "c"]);
  assert.equal(ctx.moveGroup("b", "a"), true);
  assert.deepEqual(state.groups.map((x) => x.id), ["b", "a", "c"]);

  // Re-parent on the same machine. The child still belongs to the folder's tree.
  assert.equal(ctx.moveGroupInto("c", "b"), true);
  assert.equal(state.groups.find((x) => x.id === "c").parent, "b");
  assert.deepEqual(state.groups.map((x) => x.id), ["b", "a", "c"]);

  // A folder cannot be dropped into itself or its own descendant.
  assert.equal(ctx.moveGroupInto("a", "a"), false);
  assert.equal(ctx.moveGroupInto("b", "c"), false);
  state.groups = [g("a"), g("b", "a")];
  assert.equal(ctx.moveGroupInto("a", "b"), false);

  // Across machines there is no move at all.
  state.groups = [g("a"), g("b", "a"), g("c", null, "remote")];
  assert.equal(ctx.moveGroupInto("a", "c"), false);
  assert.equal(ctx.moveGroup("a", "c"), false);
};

try {
  check();
  console.log("groups: ok — sibling order, re-parent, cycle guard, same-machine only");
} catch (err) {
  console.error(`groups: FAIL — ${err.message}`);
  process.exit(1);
}
