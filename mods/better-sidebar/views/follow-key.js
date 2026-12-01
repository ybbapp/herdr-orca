// A space is filed by its unit key: its repo, or `space:<id>` outside Git. The key follows
// the first terminal's folder, so a `cd` into another repo (or out of one) changes it and
// the space would drop out of its folder. This carries the folder over to the new key.

// `last` maps space id -> its last settled key (kept by the caller between passes).
// `entries`: [{ id, machine, key, settled }] for the spaces now. `filed()`: key -> folder id,
// asked only when some key changed (this runs on every sidebar tick).
// Returns the filings to make: [{ key, folder, machine }] (folder null unfiles).
export function followKeys(last, entries, filed) {
  let projects = null;
  const moves = [];
  const seen = new Set();
  for (const { id, machine, key, settled } of entries) {
    seen.add(id);
    // Until Git has answered for the new folder the key is only a placeholder.
    if (!settled) continue;
    const prev = last.get(id);
    last.set(id, key);
    if (prev === undefined || prev === key) continue;
    projects ??= { ...filed() };
    const folder = projects[prev];
    if (!folder) continue;
    // Already filed (its repo lives in a folder): that is its folder now; never steal it.
    if (!projects[key]) {
      moves.push({ key, folder, machine });
      projects[key] = folder;
    }
    // `space:<id>` belonged to this space alone. A repo key stays: other spaces of that
    // repo, or a later space there, still belong in its folder.
    if (prev.startsWith("space:")) {
      moves.push({ key: prev, folder: null, machine });
      delete projects[prev];
    }
  }
  for (const id of [...last.keys()]) if (!seen.has(id)) last.delete(id);
  return moves;
}
