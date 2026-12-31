const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const config = fs.readFileSync(__dirname + "/mod.json", "utf8");
const source = { pane: "elo/p1", terminal: "elo/t1", cwd: "/work", machine: "elo" };
let video, split, warning, code = 0;
let jobs = [];
const context = {
  shared: () => jobs, setShared: (_, value) => jobs = value,
  appHome: () => "/app",
  readTextFile: async () => config,
  exec: async (cmd, args, options) => {
    if (cmd === "python3") {
      assert.equal(options.on, null);
      video = [...args];
      return {code: 0, stdout: "/tmp/job.json"};
    }
    if (args.length === 4) return {code: /\.(pdf|weird)$/i.test(args[3]) ? 3 : code, stdout: args[3]};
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
  assert.equal(split.props.line, 4);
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
  await click("项目/a b$(id).MP4");
  assert.deepEqual(video, ["/app/mods/remote-file/system_open.py", "--background", "elo", "/work/项目/a b$(id).MP4"]);
  assert(!split);
  assert.equal(jobs[0].host, "elo");
  assert.equal(jobs[0].path, "/tmp/job.json");
  await click("/work/data.weird");
  assert.equal(jobs.length, 1);
  assert.deepEqual(video, ["/app/mods/remote-file/system_open.py", "--background", "elo", "/work/data.weird"]);
  assert(!split);
  source.machine = null;
  await click("a.pdf", null, {path:"/tmp/a.pdf"});
  assert.deepEqual(video, ["/app/mods/remote-file/system_open.py", "", "/tmp/a.pdf"]);
  await click("movie.mp4", null, {path:"/tmp/movie.mp4"});
  assert.deepEqual(video, ["/app/mods/remote-file/system_open.py", "", "/tmp/movie.mp4"]);
  assert(!split);
  await click("src/app.js:21:3", 21, {path:"/tmp/src/app.js", column:3});
  assert.equal(split.props.line, 21);
  assert.equal(split.props.column, 3);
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
