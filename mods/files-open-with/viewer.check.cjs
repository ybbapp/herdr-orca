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
