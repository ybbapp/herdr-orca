// Identical in sidebar and project-settings. No shell interpolation.
import { exec } from "herdr";

const UPDATE = `
import json, os, sys, tempfile, fcntl
folder = os.path.expanduser('~/.config/herdr-app/data')
path = os.path.join(folder, 'project-settings.json')
os.makedirs(folder, mode=0o700, exist_ok=True)
with open(path+'.lock', 'a') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX)
    try:
        with open(path, encoding='utf8') as f: doc = json.load(f)
    except FileNotFoundError:
        doc = {'version':1, 'projects':{}}
    if doc.get('version') != 1 or not isinstance(doc.get('projects'), dict):
        sys.exit('Invalid project settings file')
    items = doc['projects']
    root, expected, value, workspace = json.loads(sys.argv[1])
    if any(not k.startswith('/') or not isinstance(v, dict) for k,v in items.items()):
        sys.exit('Invalid project settings')
    if workspace:
        items = doc.setdefault('workspaceIcons', {})
        if not isinstance(items, dict) or not root or '/' in root:
            sys.exit('Invalid workspace icon settings')
    elif not root.startswith('/'):
        sys.exit('Invalid project path')
    if items.get(root) != expected and items.get(root) != value:
        sys.exit('Project settings changed. Reopen to review the latest version.')
    if workspace and value is None:
        items.pop(root, None)
    else:
        items[root] = value
    data = json.dumps(doc, ensure_ascii=False).encode()
    if len(data) > 1048576: sys.exit('Project settings exceed 1 MiB')
    tmp = tempfile.NamedTemporaryFile(dir=folder, delete=False)
    try:
        with tmp:
            tmp.write(data)
            tmp.flush()
            os.fsync(tmp.fileno())
        os.replace(tmp.name, path)
    finally:
        if os.path.exists(tmp.name): os.unlink(tmp.name)
`;

export async function writeProject(on, root, expected, next, workspace = false) {
  const r = await exec("python3", ["-c", UPDATE, JSON.stringify([root, expected ?? null, next, workspace])], { on, timeout: 10000 });
  if (r.code !== 0) throw Error(r.stderr?.trim() || "Could not save project settings.");
}
