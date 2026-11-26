// Folders (the sidebar's named sections) live on the machine they describe: each one
// keeps data/folders.json in its own Herdr home, and this window only reads them and
// shows them under that machine. Filing a project writes to that machine's file, so
// this computer and every other machine each own their list and nothing is synced.
//
// { version: 1, groups: [{ id, name, color, home }], projects: { <unit key>: <group id> },
//   folds: { "<machine>|<id>": bool } }
import { exec, readTextFile, setShared, shared, checking } from "herdr";

const KEY = "better-sidebar.groups";
const FILE = "data/folders.json";
// Machines whose file has been read (null is this computer).
const loaded = new Set();
// Home folders, by machine (null is this computer).
const homes = new Map();

// This window's merged copy; Herdr's shared state keeps the last read also while a mod copy reloads.
export function readGroups() {
  const v = shared(KEY);
  return {
    groups: v?.groups ?? [],
    projects: v?.projects ?? {},
    folds: v?.folds ?? {},
  };
}

function publish(s) {
  setShared(KEY, { version: 1, groups: s.groups, projects: s.projects, folds: s.folds });
}

export async function machineHome(m) {
  if (homes.has(m)) return homes.get(m);
  const r = await exec("printenv", ["HOME"], m ? { on: m } : {});
  const home = r.code === 0 ? r.stdout.trim() : "";
  if (!home) throw new Error(`no home folder on ${m ?? "this computer"}`);
  homes.set(m, home);
  return home;
}

async function path(m) {
  return `${await machineHome(m)}/.config/herdr-app/${FILE}`;
}

// Reads one machine's file and merges it in (its own folders and only its own projects).
export async function readMachine(m, cx) {
  if (loaded.has(m)) return;
  loaded.add(m);
  try {
    const text = await readTextFile(await path(m), m ? { on: m } : {});
    if (!text) parse("{}", m);
    else parse(text, m);
  } catch {
    // A missing file is a machine with no folders; a failure keeps what already shows.
  }
  cx?.notify?.();
}

// Reads one machine's file again, for a list edited on that machine while this runs.
export function reloadMachine(m, cx) {
  if (checking()) return;
  loaded.delete(m);
  cx.spawn(async (cx) => {
    await readMachine(m, cx);
    cx.notify();
  });
}

// Merges one machine's file into the window's copy: its folders replace the ones it owned,
// and only its own units' projects (plus a folder's folds, on the machine it lives on).
function parse(text, m) {
  let parsed = {};
  try {
    parsed = JSON.parse(text) || {};
  } catch {
    return;
  }
  const merged = readGroups();
  const owned = new Set((parsed.groups ?? []).map((g) => g.id));
  for (const g of merged.groups) if ((g.home ?? null) === m) owned.add(g.id);
  for (const k of Object.keys(merged.projects)) if (owned.has(merged.projects[k])) delete merged.projects[k];
  for (const k of Object.keys(merged.folds)) if (owned.has(k.split("|").pop())) delete merged.folds[k];
  merged.groups = [...merged.groups.filter((g) => (g.home ?? null) !== m), ...(parsed.groups ?? [])];
  Object.assign(merged.projects, parsed.projects ?? {});
  Object.assign(merged.folds, parsed.folds ?? {});
  publish(merged);
}

// Reads the folder files of every machine this window shows (once each).
export function readMachines(ms, cx) {
  if (checking()) return;
  for (const m of ms) {
    if (!loaded.has(m)) {
      cx.spawn(async (cx) => {
        await readMachine(m, cx);
        cx.notify();
      });
    }
  }
}

// One-time move of the old shared list into files: each folder, and the projects on its
// machine, go to that machine; this computer's own list is written too when it has any.
export async function migrateShared(stateNow, cx) {
  if (checking()) return;
  const v = shared("better-sidebar.groups");
  if (!v || !Array.isArray(v.groups)) return;
  const homes = [...new Set([null, ...v.groups.map((g) => g.home ?? null)])];
  for (const m of homes) {
    const file = forMachine(m, {
      groups: v.groups ?? [],
      projects: v.projects ?? {},
      folds: v.folds ?? {},
    });
    if (!file.groups.length && !Object.keys(file.projects).length) continue;
    try {
      // Never overwrite a file that is already there: that machine may have its own list.
      const text = await readTextFile(await path(m), m ? { on: m } : {});
      if (!text) await writeMachine(m, { groups: v.groups ?? [], projects: v.projects ?? {}, folds: v.folds ?? {} });
      loaded.add(m);
    } catch {
      // Offline: its part stays in the merged copy until it answers.
    }
  }
  publish({ groups: v.groups ?? [], projects: v.projects ?? {}, folds: v.folds ?? {} });
  cx?.notify?.();
}

// Folders, projects and folds a machine keeps in its own file.
function forMachine(m, next) {
  const home = (g) => (g.home ?? null) === m;
  const ids = new Set(next.groups.filter(home).map((g) => g.id));
  const projects = {};
  for (const [k, id] of Object.entries(next.projects)) if (ids.has(id)) projects[k] = id;
  const folds = {};
  for (const [k, v] of Object.entries(next.folds)) {
    const id = k.split("|").pop();
    if (ids.has(id)) folds[k] = v;
  }
  return { version: 1, groups: next.groups.filter(home), projects, folds };
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

// Base64 keeps any name, note or path out of the shell line; the file itself goes through
// a temp file, so a half-written one never shows.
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

// Writes machine m's file: folders kept on it and their projects (and folds).
async function writeMachine(m, next) {
  const file = await path(m);
  const body = JSON.stringify(forMachine(m, next), null, 2) + "\n";
  const script = `mkdir -p '${file.replace(/\/[^/]*$/, "")}' && printf %s '${base64(body)}' | base64 -d > '${file}.tmp' && mv '${file}.tmp' '${file}'`;
  try {
    await exec("sh", ["-c", script], m ? { on: m } : {});
  } catch {
    // The window keeps the change; the file is written on the next edit that reaches it.
  }
  publish(next);
}

// Applies a change and writes it to both machines it touches: the one a unit is on,
// and the one a folder was made on. Most changes touch one machine only.
export function changeGroups(fn, ms) {
  const next = JSON.parse(JSON.stringify(readGroups()));
  const before = JSON.stringify(next);
  fn(next);
  if (JSON.stringify(next) === before) return;
  for (const m of new Set(ms.map((m) => m ?? null))) {
    writeMachine(m, next);
    loaded.add(m);
  }
}

// Folders belonging to one machine.
export const groupsOn = (s, m) => s.groups.filter((g) => (g.home ?? null) === m);

// A space id shown by the app for a remote space: `elo/sp...` or `elo:sp...`.
function machineOfSpaceId(id) {
  const cut = Math.min(...["/", ":"].map((c) => (id.includes(c) ? id.indexOf(c) : Infinity)));
  return cut === Infinity ? null : id.slice(0, cut);
}

// The machine a unit key lives on: a repo key's first entry, or a `space:<machine>/<id>`.
export function unitMachineOf(key) {
  if (key.startsWith("space:")) {
    const rest = key.slice(6);
    return machineOfSpaceId(rest);
  }
  try {
    return JSON.parse(key)?.[0] ?? null;
  } catch {
    return null;
  }
}

// A folder belongs to the machine it was made on, so filing writes that machine's file.
// `m` is that machine (null is this computer).
export const fileUnder = (key, group, m) =>
  changeGroups((s) => {
    if (group) s.projects[key] = group;
    else delete s.projects[key];
  }, [m]);

const foldKey = (id, m) => `${m ?? ""}|${id}`;

export const isFolded = (s, id, m) => s.folds[foldKey(id, m)] ?? s.groups.find((g) => g.id === id)?.folded ?? false;

export const setFold = (id, m, folded) =>
  changeGroups((s) => {
    s.folds[foldKey(id, m)] = folded;
  }, [m]);

export const toggleFold = (id, m, s) => setFold(id, m, !isFolded(s ?? readGroups(), id, m));

export function foldOthers(id, m, shown) {
  changeGroups((s) => {
    for (const g of shown) s.folds[foldKey(g, m)] = g !== id;
  }, [m]);
}

// A new folder on machine `home`, holding `key` (on `unitMachine`) when given; returns its id.
export function newGroupWith(key, home, name = "New folder", unitMachine = home) {
  const id = `g${Date.now().toString(36)}`;
  changeGroups((s) => {
    const used = new Set(s.groups.map((g) => g.color));
    const color = GROUP_COLORS.find((c) => !used.has(c)) ?? null;
    s.groups.push({ id, name, color, home: home ?? null });
    if (key) s.projects[key] = id;
    s.folds[foldKey(id, home)] = false;
  }, [home, unitMachine]);
  return id;
}

export function deleteGroup(id) {
  const s = readGroups();
  const group = s.groups.find((g) => g.id === id);
  if (!group) return;
  const keys = Object.keys(s.projects).filter((k) => s.projects[k] === id);
  changeGroups((st) => {
    st.groups = st.groups.filter((g) => g.id !== id);
    for (const k of keys) delete st.projects[k];
    for (const f of Object.keys(st.folds)) if (f.endsWith(`|${id}`)) delete st.folds[f];
  }, [group.home ?? null]);
  if (keys.length) group.deleted = keys.length;
}

// The folder colors: theme color names, so they follow light and dark themes.
export const GROUP_COLORS = ["ansi4", "ansi6", "ansi2", "ansi3", "ansi1", "ansi5"];

// The theme color as a soft tint, or null for no background.
export function groupTint(t, color) {
  const hex = color && t[color];
  return typeof hex === "string" && /^#[0-9a-f]{6}$/i.test(hex) ? `${hex}24` : null;
}
