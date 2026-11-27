// Filing intentions for "New space in <folder>": space.new has no id to file by, so the
// spaces list remembers which spaces it already had on that machine and claims the next
// one to appear. The unit key is not settled at birth (Git is read a moment later), so an
// intent keeps watching its space until the key resolves or the intent expires.

// Long enough for a slow `git status` on a remote machine, short enough that a space made
// another way (not by the folder's +) is not adopted half a minute later.
export const FILE_INTENT_MS = 12000;
// While Git has not named the new space's repo yet, its key is `space:<id>` and filing it
// is only a guess. Keep the note alive a little longer each pass, up to this cap, so a slow
// machine still ends up filed by repo instead of jumping out of the folder at 12s.
export const FILE_INTENT_MAX_MS = 60000;

// A note taken just before run("space.new"): the folder, its machine, and the space ids
// that already existed there. `held` maps the new space id to what this note filed for it.
export function createIntent(folderId, machine, spaceList, now = Date.now(), ttl = FILE_INTENT_MS) {
  const m = machine ?? null;
  return {
    folderId,
    machine: m,
    before: spaceList.filter((s) => (s.machine ?? null) === m).map((s) => s.id),
    until: now + ttl,
    max: now + FILE_INTENT_MAX_MS,
    held: new Map(),
  };
}

// Claims one space per note: the first id that appeared after its snapshot and that no
// other note holds. Oldest note first, so two quick clicks on the same folder take two
// different new spaces. A note that already holds a space takes no more (space.new makes
// exactly one space per call).
export function claimSpaces(intents, spaceList) {
  for (const intent of intents) {
    if (intent.done || intent.held.size) continue;
    for (const w of spaceList) {
      if ((w.machine ?? null) !== intent.machine) continue;
      if (intent.before.includes(w.id)) continue;
      if (intents.some((other) => other.held.has(w.id))) continue;
      intent.held.set(w.id, { key: null, filed: null, done: false });
      break;
    }
  }
}

// One pass over each note's held space. `ctx` supplies the live facts and writes:
//   groups()          -> the current folder list
//   space(id)         -> the space, or null once it is gone
//   keyOf(space)      -> its unit key (`[machine, repo]`, or `space:<id>` before Git knows)
//   folderOf(key, s)  -> the folder a key is filed under, if any
//   file(key, folderId, machine), unfolder(key, machine)
//   folded(id, machine), expand(id, machine)
//   settled(space)    -> Git has been read for its checkout (so `space:<id>` is final,
//                        not a placeholder that may still become a repo key)
// Returns true when a folder mapping changed. A note whose folder disappeared is dropped.
export function fileClaimedSpaces(intents, ctx, now = Date.now()) {
  let changed = false;
  for (const intent of intents) {
    if (intent.done) continue;
    if (!folderAlive(intent, ctx.groups())) {
      intent.done = true;
      intent.held.clear();
      continue;
    }
    let waitingForGit = false;
    for (const [id, state] of intent.held) {
      if (state.done) continue;
      const w = ctx.space(id);
      if (!w) {
        removeGuess(intent, state, ctx);
        state.done = true;
        continue;
      }
      const key = ctx.keyOf(w);
      // A placeholder key is only final once Git has answered "not a repo"; until then it
      // may become the repo key and move this row onto its repo's unit.
      const pending = key.startsWith("space:") && !ctx.settled(w);
      if (key === state.key) {
        if (pending) waitingForGit = true;
        else state.done = true;
        continue;
      }
      const s = ctx.groups();
      // Git just named its repo: the temporary `space:<id>` entry must go, so the row is
      // the repo's unit (the one its sibling spaces use) and not a second unit.
      if (state.filed && state.filed !== key && state.filed.startsWith("space:")) {
        if (ctx.folderOf(state.filed, s) === intent.folderId) {
          ctx.unfolder(state.filed, intent.machine);
          changed = true;
        }
        state.filed = null;
      }
      state.key = key;
      const owner = ctx.folderOf(key, s);
      // Filed elsewhere already (a worktree of a filed repo, or a space you moved out):
      // that is its folder now. Never steal it; only clean up our birth-time guess.
      if (owner && owner !== intent.folderId) {
        state.done = true;
        continue;
      }
      if (owner === intent.folderId) {
        state.filed = key;
        if (pending) waitingForGit = true;
        else state.done = true;
        continue;
      }
      ctx.file(key, intent.folderId, intent.machine);
      if (ctx.folded(intent.folderId, intent.machine)) ctx.expand(intent.folderId, intent.machine);
      state.filed = key;
      changed = true;
      if (pending) waitingForGit = true;
      else state.done = true;
    }
    if (waitingForGit) intent.until = Math.min(intent.max, now + FILE_INTENT_MS);
    if ([...intent.held.values()].every((state) => state.done)) intent.done = true;
  }
  return changed;
}

// Drops notes whose time is up, or that have finished, without touching any folder.
export function pruneIntents(intents, now = Date.now()) {
  for (let i = intents.length - 1; i >= 0; i -= 1) {
    const intent = intents[i];
    if (intent.until <= now || intent.done) intents.splice(i, 1);
  }
}

// A `space:<id>` guess this note made, removed when its space is closed before Git named
// the repo; the folder's other entries are left alone.
function removeGuess(intent, state, ctx) {
  if (!state.filed || !state.filed.startsWith("space:")) return;
  if (ctx.folderOf(state.filed, ctx.groups()) !== intent.folderId) return;
  ctx.unfolder(state.filed, intent.machine);
}

function folderAlive(intent, s) {
  return (Array.isArray(s?.groups) ? s.groups : [])
    .some((g) => g.id === intent.folderId && (g.home ?? null) === intent.machine);
}
