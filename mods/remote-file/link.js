import { appHome, exec, notify, shared, setShared, panes, readTextFile, run } from "herdr";

function filePath(link, source) {
  if (link.kind !== "file" || !source.pane) return null;
  if (!source.machine) return link.path;
  let path = link.raw;
  if (/^file:/i.test(path)) {
    const uri = /^file:\/\/([^/?#]*)(\/[^?#]*)/i.exec(path);
    if (!uri || !["", "localhost", source.machine].includes(uri[1])) return null;
    path = decodeURIComponent(uri[2]);
  } else if (link.line) {
    path = path.replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)$/, "");
  }
  if (!path || /[\x00-\x1f]/.test(path)) return null;
  if (path.startsWith("/") || path.startsWith("~/")) return path;
  return source.cwd?.startsWith("/") ? source.cwd + "/" + path : null;
}

// Resolve ~ on the source machine. Link text is always a positional argument.
const probe = `p=$1
case "$p" in "~/"*) p="$HOME/\${p#??}";; esac
[ -f "$p" ] && [ -r "$p" ] || exit 1
printf '%s' "$p"
command -v "$2" >/dev/null 2>&1 || exit 2`;

export async function handleLink({ link, source }) {
  try {
    const path = filePath(link, source);
    if (!path) return "pass";
    const ext = /\.([^.\/]+)$/.exec(path)?.[1].toLowerCase();
    const markdown = ["md", "markdown", "mdx", "mdx3"].includes(ext);
    const native = (!source.machine && Boolean(link.line)) || markdown || ext === "json" || ext === "jsonc";

    const { viewers } = JSON.parse(await readTextFile(appHome() + "/mods/remote-file/mod.json")).settings;
    // Installed configurations predate the native viewer. Keep explicit overrides.
    let cmd = ext && Object.hasOwn(viewers, ext) ? viewers[ext] : native ? "files-open-with" : viewers["*"];
    let resolved;
    if (!native && !Object.hasOwn(viewers, ext)) {
      const detect = await readTextFile(appHome() + "/mods/remote-file/detect.sh");
      const r = await exec("sh", ["-c", detect, "remote-file", path], { on: source.machine, timeout: 8000 });
      if (r.code === 3) cmd = "system-open";
      else if (!source.machine) return "pass";
      else if (r.code !== 0) throw Error("Cannot read " + path);
      resolved = r.stdout;
    }
    if (cmd === "system-video") cmd = "system-open";
    // Existing installations retain the original bundled glow command.
    if (markdown && (!source.machine || JSON.stringify(cmd) === '["glow","-p","{path}"]'))
      cmd = "files-open-with";
    const split = options => {
      if (!panes().some(p => p.pane === source.pane && p.terminal === source.terminal))
        throw Error("Source pane closed");
      run("pane.split", { pane: source.pane, direction: "right", ...options });
    };
    if (cmd === "files-open-with" || cmd === "system-open") {
      let file = resolved || path;
      if (source.machine && !resolved) {
        const result = await exec("sh", ["-c", probe, "remote-file", path, "sh"], { on: source.machine, timeout: 8000 });
        if (result.code !== 0) throw Error("Cannot read " + path);
        file = result.stdout;
      }
      if (cmd === "system-open") {
        if (source.machine) notify({ title: "Remote File", body: "Downloading from " + source.machine + "…" });
        const result = await exec("python3", [appHome() + "/mods/remote-file/system_open.py", ...(source.machine ? ["--background"] : []), source.machine || "", file],
          { on: null, timeout: 600000 });
        if (result.code !== 0) throw Error(result.stderr.trim() || "Cannot open " + file);
        if (source.machine && result.stdout?.trim()) {
          const key = "remote-file.transfers";
          const path = result.stdout.trim();
          const jobs = shared(key) ?? [];
          setShared(key, [...jobs.filter(j => j.path !== path),
            { path, name: file.split("/").pop(), host: source.machine, start: Date.now() }]);
        }
        return "handled";
      }
      const sourceTab = panes().find(p => p.pane === source.pane)?.tab?.split("/").pop();
      split({ mod: "files-open-with", props: { role: "viewer", file, on: source.machine, sourceTab, line: link.line, column: link.column } });
      return "handled";
    }
    if (!source.machine) return "pass";
    if (!cmd) return "pass";
    if (!Array.isArray(cmd) || !cmd[0] || !cmd.includes("{path}")) throw Error("Invalid viewer command");
    const result = await exec("sh", ["-c", probe, "remote-file", path, cmd[0]], { on: source.machine, timeout: 8000 });
    if (result.code === 2 || (cmd[0] === "glow" && link.line)) cmd = viewers["*"];
    if (result.code !== 0 && result.code !== 2) throw Error("Cannot read " + path);
    if (!cmd?.includes("{path}")) throw Error("Viewer unavailable on " + source.machine);
    const values = { path: result.stdout, line: link.line ?? 1, column: link.column ?? 1 };
    const argv = cmd.map(arg => arg.replace(/\{(path|line|column)\}/g, (_, key) => String(values[key])));
    split({ argv });
  } catch (err) {
    notify({ title: "Remote File", body: String(err.message ?? err), level: "warning" });
  }
  return "handled";
}
