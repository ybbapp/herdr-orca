// node mods/better-sidebar/views/file-new-space.check.cjs: a space made from a folder's
// "+" is claimed exactly once, stays in the folder as its git key settles, and never
// adopts an old, elsewhere-filed or other-machine space.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function load() {
  const source = fs.readFileSync(path.join(__dirname, "file-new-space.js"), "utf8")
    .replace(/^export /gm, "");
  const ctx = vm.createContext({ Date, Math, JSON, Map, Set, Object, Array, String });
  vm.runInContext(source + `
    ;globalThis.createIntent = createIntent;
    ;globalThis.claimSpaces = claimSpaces;
    ;globalThis.fileClaimedSpaces = fileClaimedSpaces;
    ;globalThis.pruneIntents = pruneIntents;
    ;globalThis.FILE_INTENT_MS = FILE_INTENT_MS;
    ;globalThis.FILE_INTENT_MAX_MS = FILE_INTENT_MAX_MS;
  `, ctx);
  return ctx;
}

// A fake folder list + Git: `keys` maps space id -> unit key; `folderOf` reads projects.
function harness(initial = {}) {
  const state = {
    groups: initial.groups ?? [{ id: "g1", name: "Work", home: null }],
    projects: { ...(initial.projects ?? {}) },
    folds: { ...(initial.folds ?? {}) },
    spaces: initial.spaces ?? [],
    keys: initial.keys ?? {},
    settledIds: new Set(initial.settledIds ?? []),
    writes: [],
  };
  const ctx = {
    groups: () => JSON.parse(JSON.stringify(state)),
    space: (id) => state.spaces.find((w) => w.id === id) ?? null,
    keyOf: (w) => state.keys[w.id] ?? `space:${w.id}`,
    settled: (w) => state.settledIds.has(w.id),
    folderOf: (key) => state.projects[key] ?? null,
    file: (key, folderId, m) => {
      state.projects[key] = folderId;
      state.writes.push(["file", key, folderId, m ?? null]);
    },
    unfolder: (key, m) => {
      delete state.projects[key];
      state.writes.push(["unfolder", key, null, m ?? null]);
    },
    folded: (id) => state.folds[`|${id}`] ?? false,
    expand: (id) => {
      state.folds[`|${id}`] = false;
      state.writes.push(["expand", id]);
    },
  };
  return { state, ctx };
}

const mod = load();
const tick = (intents, ctx, now = Date.now()) => mod.fileClaimedSpaces(intents, ctx, now);

// 1. A new space in a folded folder (not a repo yet) is filed and the folder opens.
{
  const { state, ctx } = harness({
    folds: { "|g1": true },
    spaces: [{ id: "a", machine: null }],
  });
  const before = [...state.spaces]; // snapshot before the click
  const intents = [mod.createIntent("g1", null, before)];
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  assert.deepEqual([...intents[0].held.keys()], ["b"], "claims the new space, not the old one");
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], "g1");
  assert.equal(state.folds["|g1"], false, "a folded folder is opened");
  assert.equal(state.projects["space:a"], undefined, "the old space is untouched");
}

// 2. An old space is never adopted (nothing new appeared).
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  mod.claimSpaces(intents, state.spaces);
  assert.equal(intents[0].held.size, 0);
  tick(intents, ctx);
  assert.equal(state.projects["space:a"], undefined);
  assert.equal(state.writes.length, 0);
}

// 3. Two quick clicks on the same folder take two different new spaces.
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  ctx.settled = (w) => w.id !== "a"; // b and c are settled as "not a repo"
  const intents = [
    mod.createIntent("g1", null, state.spaces),
    mod.createIntent("g1", null, state.spaces),
  ];
  state.spaces.push({ id: "b", machine: null }, { id: "c", machine: null });
  mod.claimSpaces(intents, state.spaces);
  assert.deepEqual([...intents[0].held.keys()], ["b"]);
  assert.deepEqual([...intents[1].held.keys()], ["c"]);
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], "g1");
  assert.equal(state.projects["space:c"], "g1");
  // A finished note is not pruned mid-pass but is dropped on the next prune.
  mod.pruneIntents(intents);
  assert.equal(intents.length, 0);
}

// 4. A declined/never-appearing new space expires and changes nothing.
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  const now = 1000;
  const intents = [mod.createIntent("g1", null, state.spaces, now, 100)];
  mod.claimSpaces(intents, state.spaces);
  mod.pruneIntents(intents, now + 500);
  assert.equal(intents.length, 0);
  tick(intents, ctx, now + 500);
  assert.equal(state.writes.length, 0);
}

// 5. A folder deleted while waiting: the note is dropped and writes nothing.
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  state.groups = []; // the folder was deleted
  tick(intents, ctx);
  assert.equal(state.writes.length, 0, "no file/unfolder/expand after the folder vanished");
  assert.equal(state.projects["space:b"], undefined);
  mod.pruneIntents(intents);
  assert.equal(intents.length, 0);
}

// 6. Another machine's new space is not claimed by this machine's note (and vice versa).
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: "remote" }] });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  state.spaces.push({ id: "r1", machine: "remote" }, { id: "local1", machine: null });
  mod.claimSpaces(intents, state.spaces);
  assert.deepEqual([...intents[0].held.keys()], ["local1"]);
  tick(intents, ctx);
  assert.equal(state.projects["space:local1"], "g1");
  assert.equal(state.projects["space:r1"], undefined);
}

// 7. Git settles later: the space:<id> guess is removed and the repo key takes its place.
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  // First sight: Git has not answered yet, so the key is the placeholder.
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], "g1", "shown in the folder immediately");
  // Git named a repo now.
  const repo = JSON.stringify([null, "/work/.git"]);
  state.keys.b = repo;
  state.settledIds.add("b");
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], undefined, "the placeholder entry is removed");
  assert.equal(state.projects[repo], "g1", "the repo unit is filed instead");
  assert.deepEqual(state.writes.filter((w) => w[0] === "unfolder").map((w) => w[1]), ["space:b"]);
  mod.pruneIntents(intents);
  assert.equal(intents.length, 0, "done once the repo is filed");
}

// 8. A repo already filed in another folder is not stolen.
{
  const repo = JSON.stringify([null, "/other/.git"]);
  const { state, ctx } = harness({
    groups: [{ id: "g1", name: "Work", home: null }, { id: "g2", name: "Else", home: null }],
    projects: { [repo]: "g2" },
    spaces: [{ id: "a", machine: null }],
  });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  tick(intents, ctx); // placeholder filed under g1
  state.keys.b = repo;
  state.settledIds.add("b");
  tick(intents, ctx);
  assert.equal(state.projects[repo], "g2", "the other folder keeps its repo");
  assert.equal(state.projects["space:b"], undefined, "our placeholder guess is cleaned up");
}

// 9. Git says "not a repo" (settled): the space:<id> key is final and stays filed.
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  state.settledIds.add("b"); // this.git holds null for it
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], "g1");
  mod.pruneIntents(intents);
  assert.equal(intents.length, 0, "not a repo: the note finishes at once");
}

// 10. The space is closed before Git answers: its placeholder entry is withdrawn.
{
  const { state, ctx } = harness({ spaces: [{ id: "a", machine: null }] });
  const intents = [mod.createIntent("g1", null, state.spaces)];
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], "g1");
  state.spaces = state.spaces.filter((w) => w.id !== "b"); // closed it
  tick(intents, ctx);
  assert.equal(state.projects["space:b"], undefined);
  assert.deepEqual(state.writes.filter((w) => w[0] === "unfolder").map((w) => w[1]), ["space:b"]);
}

// 11. Waiting on Git extends the note, but never past its cap.
{
  const start = 1000;
  const intents = [mod.createIntent("g1", null, [], start)];
  assert.equal(intents[0].until, start + mod.FILE_INTENT_MS);
  assert.equal(intents[0].max, start + mod.FILE_INTENT_MAX_MS);
  const { state, ctx } = harness({ spaces: [] });
  state.spaces.push({ id: "b", machine: null });
  mod.claimSpaces(intents, state.spaces);
  const late = start + mod.FILE_INTENT_MS - 1;
  tick(intents, ctx, late); // placeholder filed, Git still silent -> extends
  assert.ok(intents[0].until > late, "the note outlives the first 12s while Git is pending");
  assert.ok(intents[0].until <= intents[0].max);
}

console.log("file-new-space.check.cjs: all checks passed");
