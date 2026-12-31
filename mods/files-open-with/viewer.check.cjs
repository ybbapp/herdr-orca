const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const actions = [];
let active = "preview";
const Viewer = vm.runInNewContext(fs.readFileSync(__dirname + "/viewer.js", "utf8")
  .replace(/^import .*;$/gm, "").replace("export default class", "class") + "\nViewer", {
  focused: () => ({ pane: active }),
  panes: () => [{ pane: "preview", mod: "files-open-with" }, { pane: "terminal" }],
  run: (cmd, args) => actions.push([cmd, args.pane]),
});
const viewer = new Viewer();
viewer.file = "test.json";
viewer.text = "example";
let end = 0;
viewer.code = { selected_range: () => ({ start: 0, end }) };
const press = (keystroke, is_held = false) => viewer.key({ keystroke, is_held }, {
  stop_propagation() {}, write_to_clipboard: text => actions.push(["copy", text]),
});
press("ctrl-c");
end = 3;
press("ctrl-c");
press("ctrl-d");
viewer.file = "test.md";
viewer.selection = "title";
press("ctrl-c");
press("cmd-c");
press("ctrl-d", true);
active = "terminal";
press("ctrl-d");
press("ctrl-c");
assert.deepEqual(actions, [["pane.close","preview"],["copy","exa"],["pane.close","preview"],["copy","title"]]);
console.log("Viewer shortcuts passed");
const hostFor = vm.runInNewContext(fs.readFileSync(__dirname + "/viewer.js", "utf8")
  .replace(/^import .*;$/gm, "").replace("export default class", "class") + "\nviewerHost", {
  spaces: () => [{machine:null,tabs:[{id:"localTab"}]}, {machine:"elo",tabs:[{id:"elo/remoteTab"}]}],
});
assert.equal(hostFor({sourceTab:"remoteTab",on:null}), "elo");
assert.equal(hostFor({sourceTab:"localTab",on:"elm"}), null);
assert.equal(hostFor({explicitHost:true,on:"other"}), "other");
assert.throws(() => hostFor({sourceTab:"missing"}));
const range = vm.runInNewContext(fs.readFileSync(__dirname + "/viewer.js", "utf8")
  .replace(/^import .*;$/gm, "").replace("export default class", "class") + "\nlineRange");
assert.deepEqual({...range("abc\r\ndef", 2)}, {start:5, end:8});
assert.deepEqual({...range("x😀a", 1, 2)}, {start:1, end:3});
assert.equal(range("one", 2), null);

async function remoteRefresh() {
  let raw = "one", reads = 0, pending, next;
  const RemoteViewer = vm.runInNewContext(fs.readFileSync(__dirname + "/viewer.js", "utf8")
    .replace(/^import .*;$/gm, "").replace("export default class", "class") + "\nViewer", {
    exec: async (_, args, opts) => {
      assert.equal(opts.on, "elo");
      assert.equal(args.at(-1), "/tmp/a b.md");
      return { code: 0, stdout: raw ?? "missing" };
    },
    readTextFile: async () => { reads++; return raw; },
    syntaxColors: async () => ({}), languageFor: () => "markdown", settings: () => ({}),
    EditorState: { new: () => ({ release() {} }) },
  });
  const cx = {
    spawn(fn) { pending = fn(cx); }, notify() {},
    timer: { after(_, fn) { assert.ok(!next); next = fn; } },
  };
  const v = Object.assign(new RemoteViewer(), { on: "elo", file: "/tmp/a b.md" });
  const tick = async () => { const fn = next; next = null; fn(cx); await pending; };
  v.load(cx);
  await pending;
  assert.equal(v.preview, "one");
  await tick();
  assert.equal(reads, 1);
  raw = "two";
  await tick();
  assert.equal(v.preview, "two");
  raw = null;
  await tick();
  assert.ok(v.error);
  assert.equal(v.preview, "two");
  raw = "two";
  await tick();
  assert.equal(v.error, null);
  v.close();
  await tick();
  assert.equal(next, null);
  console.log("Remote refresh passed");
}
remoteRefresh().catch(err => { console.error(err); process.exitCode = 1; });
