const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const config = fs.readFileSync(__dirname + "/mod.json", "utf8");
const source = { pane: "elo/p1", terminal: "elo/t1", cwd: "/work", machine: "elo" };
let split, warning, code = 0;
const context = {
  appHome: () => "/app",
  readTextFile: async () => config,
  exec: async (_, args, options) => {
    assert.equal(options.on, "elo");
    return { code, stdout: args[3].replace(/^~\//, "/home/test/") };
  },
  panes: () => [source],
  run(name, args) { assert.equal(name, "pane.split"); split = args; },
  notify(n) { warning = n.body; },
};
vm.runInNewContext(fs.readFileSync(__dirname + "/link.js", "utf8")
  .replace(/^import .*;/, "").replace("export async", "async"), context);
async function click(raw, line, extra = {}) {
  split = warning = null;
  return context.handleLink({source, link: {kind:"file",raw,line,...extra}});
}
(async () => {
  await click("src/a b$(id).ts:12:3",12);
  assert.equal(split.pane, source.pane);
  assert.equal(split.direction, "right");
  assert.equal(split.argv.at(-1), "/work/src/a b$(id).ts");
  assert(split.argv.includes("+12g"));
  await click("file:///work/a%20b.MD");
  assert.equal(split.mod, "files-open-with");
  assert.equal(split.props.file, "/work/a b.MD");
  await click("~/docs/a.mdx3#L4-L6",4);
  assert.equal(split.props.file, "/home/test/docs/a.mdx3");
  assert.equal(split.props.on, "elo");
  code = 1;
  await click("/missing");
  assert(warning && !split);
  assert.equal(await click("file://other/tmp/a"), "pass");
  assert.equal(await click("https://example.org",null,{kind:"url"}), "pass");
  code = 0;
  await click("data/test.JSON:5", 5);
  assert.equal(split.mod, "files-open-with");
  assert.equal(split.props.file, "/work/data/test.JSON");
  assert.equal(split.props.on, "elo");
  source.machine = null;
  for (const ext of ["md", "markdown", "mdx", "mdx3"]) {
    const path = "/tmp/docs." + ext;
    assert.equal(await click(path, null, {path}), "handled");
    assert.equal(split.mod, "files-open-with");
  }
  assert.equal(await click("file:///tmp/a%20b.json", null, {path:"/tmp/a b.json"}), "handled");
  assert.equal(split.props.file, "/tmp/a b.json");
  assert.equal(split.props.on, null);
  assert.equal(split.props.role, "viewer");
  assert.equal(await click("test.txt", null, {path:"/tmp/test.txt"}), "pass");
  assert.equal(await click("/tmp/a"), "pass");
  console.log("Remote file checks passed");
})();
