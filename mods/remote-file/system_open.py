"""Open a document on the viewing Mac. hc exec has a per-command output limit."""
import filecmp
import hashlib
import json
import os
import re
import shlex
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

BLOCK = 65536
COUNT = 96


CACHE = Path.home() / "Library/Caches/herdr-open/files"
COMPRESSED = set("mp4 mov mkv avi webm m4v mp3 aac flac m4a jpg jpeg png gif webp heic zip gz xz bz2 7z rar pdf docx pptx xlsx 3mf".split())


def identity(host, path):
    return hashlib.sha256(os.fsencode(host + "\0" + path)).hexdigest()


def report(stage, done=0, total=0, rate=0, error=None):
    if sys.argv[1:2] != ["--worker"]:
        return
    dest = CACHE / (sys.argv[2].split(".")[-1] + ".json")
    tmp = dest.with_suffix(".tmp")
    tmp.write_text(json.dumps(dict(stage=stage, done=done, total=total, rate=rate,
                                   error=error, at=int(time.time() * 1000))))
    tmp.replace(dest)


def transfer(stage, cmd, target, size, stdout):
    # Sample the growing output, including when rsync buffers its progress text.
    start = time.monotonic()
    previous = 0
    report(stage, 0, size)
    with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=stdout, stderr=subprocess.DEVNULL) as proc:
        try:
            while proc.poll() is None:
                try:
                    proc.wait(timeout=0.5)
                    break
                except subprocess.TimeoutExpired:
                    pass
                now = time.monotonic()
                if now - start > 600:
                    return False
                try:
                    current = target.stat().st_size
                except FileNotFoundError:
                    current = 0
                if stage == "rsync":
                    # rsync writes a hidden sibling and renames it only on success.
                    pending = list(target.parent.glob("." + target.name + ".*"))
                    try:
                        current = pending[0].stat().st_size if pending else 0
                    except FileNotFoundError:
                        current = 0
                current = max(previous, current)
                rate = current / (now - start)
                report("Checking" if stage == "rsync" and not current and target.exists() else stage,
                       min(current, size), size, rate)
                previous = current
            return proc.returncode == 0 and target.is_file() and target.stat().st_size == size
        finally:
            if proc.poll() is None:
                proc.kill()


def stream(hc, host, path, out, size, target):
    if not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.-]*", host):
        return None
    try:
        machines = json.loads(subprocess.check_output([hc, "machine", "ls"]))["machines"]
        if not any(m["name"] == host == m.get("target") and not m.get("via") for m in machines):
            return None
        ssh = ["/usr/bin/ssh", "-T", "-oBatchMode=yes", "-oConnectTimeout=5"]
        # Older macOS rsync sends paths through a remote shell. Keep unusual paths
        # on the explicitly quoted SSH route, without enabling remote globbing.
        if Path("/usr/bin/rsync").exists() and re.fullmatch(r"[\w./ +,@%-]+", path):
            flags = "-LvP" + ("c" if target.exists() else "")
            if target.suffix[1:].lower() not in COMPRESSED:
                flags += "z"
            args = ["/usr/bin/rsync", flags, "--partial-dir=.partial", "-e", " ".join(ssh),
                    host + ":" + shlex.quote(path), str(target)]
            if transfer("rsync", args, target, size, subprocess.DEVNULL):
                target.chmod(0o600)
                return str(target)
        if transfer("SSH", [*ssh, host, "cat " + shlex.quote(path)], Path(out.name), size, out):
            return out.name
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return None


def fetch(host, path):
    hc = shutil.which("hc") or str(Path.home() / ".local/bin/hc")
    cmd = [hc, "exec", "--on", host]
    # Pass paths as arguments, including names with quotes and spaces.
    size = int(subprocess.check_output(cmd + [
        "sh", "-c", 'test -f "$1" && wc -c < "$1"', "system-open", path]))
    if size < 0:
        raise ValueError("Invalid file size")
    cache = CACHE
    cache.mkdir(parents=True, exist_ok=True, mode=0o700)
    target = cache / ("file-" + identity(host, path) + Path(path).suffix)
    for old in [*cache.glob("file-*"), *cache.glob(".partial/file-*"), *cache.glob("*.json")]:
        try:
            if old.stat().st_mtime < time.time() - 86400:
                old.unlink()
        except OSError:
            pass
    if shutil.disk_usage(cache).free < size:
        raise ValueError("Not enough local disk space for this file")
    with tempfile.NamedTemporaryFile(dir=cache, prefix="file-", suffix=Path(path).suffix, delete=False) as out:
        try:
            result = stream(hc, host, path, out, size, target)
            if result:
                if result != out.name:
                    os.unlink(out.name)
                return result
            out.seek(0)
            out.truncate()
            began = time.monotonic()
            report("hc", 0, size)
            for start in range(0, size, BLOCK * COUNT):
                subprocess.run(cmd + ["dd", "if=" + path, "bs=" + str(BLOCK),
                                      "skip=" + str(start // BLOCK), "count=" + str(COUNT)],
                               stdout=out, stderr=subprocess.PIPE, check=True)
                report("hc", out.tell(), size, out.tell() / max(0.01, time.monotonic() - began))
                if out.tell() != min(size, start + BLOCK * COUNT):
                    raise ValueError("Incomplete file transfer")
            return out.name
        except BaseException:
            os.unlink(out.name)
            raise


def publish(local, path):
    """Keep the transfer cache private and publish a separate, editable copy."""
    folder = Path.home() / "Downloads"
    name = Path(path).name
    if name.startswith("."):
        name = "download" + name
    original = Path(name)
    try:
        folder.mkdir(mode=0o700, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=folder, prefix=".herdr-") as tmp:
            copied = False
            for index in range(1000):
                dest = folder / (name if not index else f"{original.stem} ({index}){original.suffix}")
                if dest.is_symlink():
                    continue
                if dest.exists():
                    if (dest.is_file() and not os.access(dest, os.X_OK)
                            and filecmp.cmp(local, dest, shallow=False)):
                        return str(dest)
                    continue
                if not copied:
                    shutil.copyfile(local, tmp.name)
                    copied = True
                try:
                    # Publish only complete files. Never replace an existing download.
                    os.link(tmp.name, dest)
                    return str(dest)
                except FileExistsError:
                    continue
    except OSError as error:
        print(f"Downloads unavailable, opening cache: {error}", file=sys.stderr)
    return local


def main(host, path):
    if not os.path.isabs(path):
        raise ValueError("Expected an absolute file path")
    if Path(path).suffix.lower() in {".app", ".command", ".tool", ".workflow", ".scpt",
                                    ".applescript", ".pkg", ".mpkg", ".terminal", ".action",
                                    ".webloc", ".url", ".inetloc", ".exe", ".sh", ".bat"}:
        raise ValueError("Refusing to launch executable or shortcut")
    local = fetch(host, path) if host else path
    if not os.path.isfile(local) or os.access(local, os.X_OK):
        raise ValueError("Expected a non-executable file")
    # Downloads are temporary files with no execute bit. Check their content too.
    kind = subprocess.check_output(["/usr/bin/file", "-Lb", "--mime-type", local], text=True).strip()
    if any(token in kind for token in ("executable", "mach-binary", "dosexec", "sharedlib", "shellscript")):
        raise ValueError("Refusing to open an executable")
    if host:
        local = publish(local, path)
    subprocess.run(["/usr/bin/open", local], check=True)


if __name__ == "__main__":
    try:
        if sys.argv[1:2] == ["--background"]:
            # The Herdr link handler has a 30s deadline, regardless of exec timeout.
            log = Path.home() / "Library/Logs/herdr-open.log"
            log.parent.mkdir(parents=True, exist_ok=True)
            # hc reaps child processes when its command exits. Let launchd own the job.
            key = identity(*sys.argv[2:])
            CACHE.mkdir(parents=True, exist_ok=True, mode=0o700)
            progress = CACHE / (key + ".json")
            print(progress, flush=True)
            label = "org.herdr.open." + key
            jobs = subprocess.check_output(["/bin/launchctl", "list"], text=True)
            for line in jobs.splitlines():
                fields = line.split()
                if len(fields) != 3 or not re.fullmatch(r"org\.herdr\.open\.[0-9a-f]{64}", fields[2]):
                    continue
                if fields[0] == "-":
                    subprocess.run(["/bin/launchctl", "remove", fields[2]], stderr=subprocess.DEVNULL)
                elif fields[2] == label:
                    sys.exit(0)
            progress.unlink(missing_ok=True)
            subprocess.run(["/bin/launchctl", "submit", "-l", label,
                            "-e", str(log), "--", "/usr/bin/env", "PATH=" + os.environ["PATH"],
                            sys.executable, __file__, "--worker", label, *sys.argv[2:]], check=True)
        elif sys.argv[1:2] == ["--worker"] and re.fullmatch(r"org\.herdr\.open\.[0-9a-f]{64}", sys.argv[2]):
            try:
                report("Connecting")
                main(*sys.argv[3:])
                report("Opened", 1, 1)
            except Exception as error:
                report("Failed", error=str(error)[:300])
                print(error, file=sys.stderr, flush=True)
            finally:
                # Submitted jobs may be restarted by launchd after exit.
                subprocess.run(["/bin/launchctl", "remove", sys.argv[2]])
        else:
            main(*sys.argv[1:])
    except subprocess.CalledProcessError as error:
        sys.exit((error.stderr or b"Unable to open file").decode(errors="replace"))
    except (ValueError, OSError) as error:
        sys.exit(str(error))
