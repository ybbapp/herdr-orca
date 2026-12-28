// Priority sections gather agents of one folder under a foldable folder row. Pure logic:
// no Herdr calls, so `deno test` can check it. The folder is the path Spaces publishes
// (`better-sidebar.space-folder-paths`); machines are not split, so a folder name used
// on this computer and on another machine reads as one shared folder.

export const FOLDS_KEY = "agents.folder-folds";
export const GROUP_KEY = "agents.group-folders";
// Off by default. On, a folder groups by its own name, so `alpha/杂活` and `beta/杂活` are one tag.
export const NAME_KEY = "agents.group-folder-names";

export const foldKey = (sectionId, path) => `${sectionId}|${path}`;

// Needs you (sec-4) starts open. Done, Working, Idle and Sleep (sec-0) start folded.
export const defaultFolded = (sectionId) => sectionId !== "sec-4";

export function isFolded(folds, sectionId, path) {
  const saved = folds?.[foldKey(sectionId, path)];
  return typeof saved === "boolean" ? saved : defaultFolded(sectionId);
}

// Saved folds, keeping only booleans; a blocked or broken store reads as none.
export function readFolds(store) {
  try {
    const raw = JSON.parse(store.getItem(FOLDS_KEY) ?? "{}");
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "boolean"));
  } catch {
    return {};
  }
}

export function writeFolds(store, folds) {
  try {
    store.setItem(FOLDS_KEY, JSON.stringify(folds));
  } catch {
    // Kept for this session only.
  }
}

// The folder a space sits in. By name, only the last segment counts, so the same
// folder name under different projects is one tag. The full path stays the default.
export function folderKey(path, byName) {
  if (!byName || typeof path !== "string") return path;
  const name = path.split("/").filter(Boolean).pop();
  return name || path;
}

// Build a path trie per status section. Each node owns direct rows and child
// folders in first-seen order. Its members include descendants even when folded.
export function folderEntries(members, sectionId, folderPaths, since, folds, byName = false, keepSingle = false) {
  const paths = new Set(members.map(a => folderPaths?.[a.space]).filter(Boolean));
  const names = new Map();
  for (const path of paths) {
    const leaf = folderKey(path, true);
    names.set(leaf, (names.get(leaf) ?? 0) + 1);
  }
  // Preserve explicit cross-project name groups, e.g. alpha/docs + beta/docs.
  // Otherwise keep the hierarchy, including parents with no direct agents.
  const routes = new Map();
  for (const path of paths) {
    const parts = path.split("/").filter(Boolean);
    let start = 0;
    if (byName) {
      let prefix = "";
      for (let i = 0; i < parts.length; i++) {
        prefix = prefix ? prefix + "/" + parts[i] : parts[i];
        if (paths.has(prefix)) {
          if (names.get(parts[i]) > 1) start = i;
          break;
        }
      }
    }
    routes.set(path, parts.slice(start));
  }

  const root = { children: new Map(), rows: [] };
  for (const agent of members) {
    const full = folderPaths?.[agent.space];
    const at = since(agent);
    let node = root;
    for (const label of routes.get(full) ?? []) {
      let child = node.children.get(label);
      if (!child) {
        const path = node.path ? node.path + "/" + label : label;
        const key = foldKey(sectionId, path);
        child = {
          kind: "folder", path, label, key, byName: byName && node === root,
          children: new Map(), rows: [], members: [], paths: new Set(), since: at,
          folded: folds?.[key] ?? (node === root && defaultFolded(sectionId)),
        };
        node.children.set(label, child);
        node.rows.push(child);
      }
      child.members.push(agent);
      child.paths.add(full);
      child.since = Math.max(child.since, at);
      node = child;
    }
    node.rows.push({ kind: "agent", agent, since: at });
  }
  function finish(node) {
    if (node.kind === "agent") return node;
    node.paths = [...node.paths];
    node.rows = node.rows.map(finish);
    delete node.children;
    return node;
  }
  return root.rows.map(node => !keepSingle && node.members?.length === 1
    ? { kind: "agent", agent: node.members[0], since: node.since }
    : finish(node));
}

// The agents in the order the entries show them, folded ones included.
export const entryAgents = (entries) =>
  entries.flatMap((e) => (e.kind === "folder" ? e.members : [e.agent]));

// Each folder's full path, as Spaces builds it: parents within the same machine; a
// broken parent chain falls back to the folder's own name.
function groupPath(group, byId) {
  const names = [group.name];
  const seen = new Set([group.id]);
  let parent = byId.get(group.parent);
  while (parent && !seen.has(parent.id)) {
    seen.add(parent.id);
    names.push(parent.name);
    parent = byId.get(parent.parent);
  }
  return parent ? group.name : names.reverse().join("/");
}

// A folder's color: this computer's folder of that path, else the first other machine's.
// By name, any folder whose own name is `path` matches, and the first local one wins.
export function folderColor(groups, path, byName = false) {
  const list = Array.isArray(groups) ? groups : [];
  const byMachine = new Map();
  for (const g of list) {
    const m = g.home ?? null;
    if (!byMachine.has(m)) byMachine.set(m, new Map());
    byMachine.get(m).set(g.id, g);
  }
  const matches = (g) => {
    const full = groupPath(g, byMachine.get(g.home ?? null));
    return byName ? full.split("/").filter(Boolean).pop() === path : full === path;
  };
  let remote = null;
  for (const g of list) {
    if (!g.color || !matches(g)) continue;
    if (g.home == null) return g.color;
    remote ??= g.color;
  }
  return remote;
}

export function resolveFolderColor(color, theme) {
  if (typeof color !== "string") return theme.muted;
  const hex = color.startsWith("#") ? color : theme[color];
  return typeof hex === "string" && /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)
    ? hex
    : theme.muted;
}

// A soft block for the merged folder name. Null unless the color is a real hex.
export function folderTint(hex) {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(hex ?? "");
  if (!match) return null;
  let h = match[1];
  if (h.length === 3) h = h.split("").map((c) => c + c).join("");
  if (h.length === 8) h = h.slice(0, 6);
  return `#${h}33`;
}

export function stackedPrograms(members, max = 3) {
  const items = [];
  const seen = new Set();
  for (const { program } of members) {
    if (items.length >= max) break;
    const key = program?.key || program?.icon || "";
    if (seen.has(key)) continue;
    seen.add(key);
    items.push(program);
  }
  if (items.length === 1) items.push(items[0]);
  return items;
}

// The folder row says the path, so its rows go without it. A tag keeps the project
// prefix: `alpha/杂活/space` under the tag `杂活` reads as `alpha/space`.
export function stripFolder(name, path, tag = null) {
  if (typeof name !== "string" || !path || !name.startsWith(`${path}/`)) return name;
  const space = name.slice(path.length + 1);
  if (!tag || path === tag) return space;
  const parts = path.split("/");
  const index = parts.indexOf(tag);
  if (index < 0) return name;
  parts.splice(index, 1);
  return [...parts, space].join("/");
}
