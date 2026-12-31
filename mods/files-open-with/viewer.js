import { previewPage } from "./react-preview.js";
import { previewMdx } from "./mdx.js";
// A file in its own tab, opened by panel.js with props { role: "viewer", file (absolute), on }.
// Markdown renders formatted (Source toggles to text); other files show as read-only code.
import { div } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, TextView } from "gpui-base";
import { exec, writeTextFile, notify, props, readTextFile, watchFolder, theme, settings, focused, spaces, panes, run } from "herdr";
import { openFile } from "./tabs.js";
import { syntaxColors, languageFor } from "./syntax.js";

const LIMIT = 400000;
const isMarkdown = path => /\.(md|markdown|mdx3?)$/i.test(path ?? "");
const dirname = path => path.slice(0, path.lastIndexOf("/")) || "/";

// A relative or absolute link, resolved against the current file's folder.
function resolve(file, href) {
  let p;
  try { p = decodeURIComponent(href.split("#")[0]); } catch { return null; }
  if (!p) return null;
  const parts = [];
  for (const s of (p.startsWith("/") ? p : `${dirname(file)}/${p}`).split("/")) {
    if (!s || s === ".") continue;
    if (s === "..") parts.pop(); else parts.push(s);
  }
  return "/" + parts.join("/");
}

// A synced pane can be local on its creator and remote on each other display.
// Tab IDs keep their suffix across machines, while host aliases are client-local.
function viewerHost(p) {
  if (p.explicitHost) return p.on ?? null;
  if (p.sourceTab) {
    const owner = spaces().find(s => s.tabs.some(t => t.id.split("/").pop() === p.sourceTab));
    if (!owner) throw Error("Source tab unavailable");
    return owner.machine ?? null;
  }
  return p.on ?? null;
}

// Herdr editor ranges are UTF-16 offsets. File positions start at one.
function lineRange(text, line, column) {
  let start = 0;
  for (let i = 1; i < line; i++) {
    const newline = text.indexOf("\n", start);
    if (newline < 0) return null;
    start = newline + 1;
  }
  let end = text.indexOf("\n", start);
  if (end < 0) end = text.length;
  if (text[end - 1] === "\r") end--;
  if (!column) return { start, end };
  for (let i = 1; i < column && start < end; i++)
    start += text.codePointAt(start) > 0xffff ? 2 : 1;
  return { start, end: Math.min(end, start + (text.codePointAt(start) > 0xffff ? 2 : 1)) };
}

// A plain class: main.js (the View) owns it and forwards init, render and close.
export default class Viewer {
  init(_props, cx) {
    const p = props() ?? {};
    this.handle = cx.focus_handle();
    if (this.activePane()) this.handle.focus();
    try { this.on = viewerHost(p); }
    catch (err) { this.error = err.message; return; }
    this.file = p.file;
    this.line = p.line;
    this.column = p.column;
    this.source = Boolean(this.line);
    if (!this.file) { this.error = "No file to show"; return; }
    this.load(cx);
    this.watch(cx);
  }

  activePane() {
    const id = focused()?.pane;
    return id && panes().find(p => p.pane === id && p.mod === "files-open-with");
  }

  key(e, cx) {
    if (e.keystroke !== "ctrl-d" && e.keystroke !== "ctrl-c") return;
    const pane = this.activePane();
    if (!pane) return;
    cx.stop_propagation();
    if (e.is_held || this.closed) return;
    if (e.keystroke === "ctrl-c") {
      const markdown = isMarkdown(this.file) && !this.source;
      const range = !markdown && this.code?.selected_range();
      const text = markdown ? this.selection : range && this.text.slice(range.start, range.end);
      if (text) return cx.write_to_clipboard(text);
    }
    run("pane.close", { pane: pane.pane });
  }

  load(cx) {
    const file = this.file;
    cx.spawn(async cx => {
      const previousCode = this.code, previousError = this.error;
      try {
        // Check the previewable prefix on the host, including same-size edits.
        // A failed probe falls back to a normal read, never a cached "unchanged".
        let stamp;
        if (this.on) {
          try {
            const result = await exec("sh", ["-c",
              'test -f "$1" && head -c ' + (LIMIT * 4) + ' < "$1" | cksum', "preview", file],
              { on: this.on, timeout: 5000 });
            if (!result.code && result.stdout.trim()) stamp = result.stdout.trim();
          } catch {}
          if (this.closed || this.file !== file) return;
          if (stamp && stamp === this.stamp && this.code && !this.error) return;
        }
        const raw = await readTextFile(file, { on: this.on });
        if (this.closed || this.file !== file) return;
        if (raw === null) { this.error = "This file is no longer available"; return; }
        if (raw.includes("\0")) { this.error = "Binary file · no text preview"; return; }
        const text = raw.length > LIMIT ? raw.slice(0, LIMIT) + "\n… (file truncated)" : raw;
        this.stamp = stamp;
        if (this.code && text === this.text) { this.error = null; return; }
        const syntax = await syntaxColors();
        if (this.closed || this.file !== file) return;
        this.code?.release();
        this.selection = null;
        this.text = text; this.error = null;
        this.truncated = raw.length > LIMIT;
        this.preview = text;
        this.previewError = null;
        if (/\.mdx3?$/i.test(file)) {
          try { this.preview = previewMdx(text); }
          catch (err) {
            this.previewError = String(err.message ?? err);
            this.source = true;
          }
        }
        this.code = EditorState.new({ language: languageFor(file), readonly: true, value: text,
          font_family: settings().font_family, font_size: 12,
          syntax });
        if (this.line) {
          const range = lineRange(this.code.value(), this.line, this.column);
          if (range) this.code.set_selected_range(range);
          else notify({ title: "File preview", body: "Line " + this.line + " is outside the preview", level: "warning" });
          this.line = null;
        }
      } catch { if (this.file === file) this.error = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally {
        if (!this.closed && this.file === file) {
          if (this.on) cx.timer.after(this.error ? 5000 : 2000, next => {
            if (!this.closed && this.file === file) this.load(next);
          });
          if (previousCode !== this.code || previousError !== this.error) cx.notify();
        }
      }
    });
  }

  // Local files reload when saved elsewhere; watchFolder only works on this machine.
  watch(cx) {
    if (this.on) return;
    const dir = dirname(this.file);
    if (this.watching === dir) return;
    this.watching = dir;
    cx.spawn(async cx => {
      try {
        while (!this.closed && this.watching === dir) {
          const changed = await watchFolder(dir);
          if (this.closed || this.watching !== dir) return;
          if (changed.some(c => c.endsWith(this.file) || this.file.startsWith(c + "/"))) this.load(cx);
        }
      } catch { if (this.watching === dir) this.watching = null; }
    });
  }

  // Linked files open in their own tab, like clicks in the Files panel.
  followLink(url, cx) {
    if (/^(https?|mailto):/i.test(url)) return cx.open_url(url);
    const next = resolve(this.file, url);
    if (!next || next === this.file) return;
    const space = focused()?.space ?? spaces().find(s => s.active)?.id;
    openFile({ file: next, on: this.on, space }, cx);
  }

  body(t) {
    if (!this.code) return div().p(16).text_color(t.dim).child(this.error || "Loading file…");
    if (!isMarkdown(this.file) || this.source) return Editor.new(this.code).flex_1().min_h(0);
    return v_flex().id(`fow-md-${this.file}`).flex_1().min_h(0).overflow_y_scrollbar().px(24).py(16)
      .child(TextView.markdown(`fow-md-view-${this.file}`, this.preview).selectable(true).on_selection_change(s => { this.selection = s?.text; }).scrollable(false).w_full()
        .text_size(14).text_color(t.foreground).on_link_click((url, cx) => this.followLink(url, cx)));
  }

  openReact(cx) {
    if (this.launching) return;
    const source = this.text;
    this.launching = true;
    cx.spawn(async cx => {
      let dir;
      try {
        const tmp = await exec("mktemp", ["-d", "/tmp/herdr-mdx.XXXXXXXXXXXX"]);
        if (tmp.code || !/^\/tmp\/herdr-mdx\.[a-zA-Z0-9]+$/.test(tmp.stdout.trim()))
          throw Error("Cannot create preview folder");
        dir = tmp.stdout.trim();
        const file = dir + "/preview.html";
        const nonce = await exec("openssl", ["rand", "-hex", "16"]);
        if (nonce.code || !/^[0-9a-f]{32}$/.test(nonce.stdout.trim())) throw Error("Cannot create preview nonce");
        await writeTextFile(file, previewPage(source, nonce.stdout.trim()), null);
        // Let the browser read its private snapshot, even if this pane closes.
        const result = await exec("sh", ["-c",
          'open "$1" || exit 1; (sleep 60; rm -f "$1"; rmdir "$2") </dev/null >/dev/null 2>&1 &',
          "mdx-preview", file, dir]);
        if (result.code) throw Error("Cannot open browser");
      } catch (err) {
        notify({ title: "React preview", body: String(err.message ?? err), level: "error" });
        if (dir) await exec("sh", ["-c", 'rm -f "$1/preview.html"; rmdir "$1"', "cleanup", dir]).catch(() => {});
      } finally {
        this.launching = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  button(id, label, t, action) {
    return div().id(id).flex_none().px(8).h(24).flex().items_center().rounded(6).text_size(12).text_color(t.muted)
      .cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => action(cx)).child(label);
  }

  render(_cx) {
    const t = theme();
    return v_flex().id("fow-viewer").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(13)
      .child(h_flex().h(36).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border)
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(this.file ?? ""))
        .when(Boolean(this.code && this.error && this.on), el => el.child(div().text_color(t.muted).child("Offline or unavailable · retrying")))
        .when(Boolean(this.code) && !this.truncated && /\.mdx3?$/i.test(this.file), el =>
          el.child(this.button("fow-react", "Run React ↗", t, cx => this.openReact(cx))
            .tooltip("Run trusted MDX JavaScript in your browser · dependencies from esm.sh")))
        .when(Boolean(this.previewError), el => el.child(div().text_size(11).text_color(t.muted)
          .tooltip(this.previewError).child("MDX · Source only")))
        .when(!this.previewError && isMarkdown(this.file) && Boolean(this.code), el => el.child(this.button("fow-mode", this.source ? "Preview" : "Source", t,
          cx => { this.selection = null; this.source = !this.source; cx.notify(); }))))
      .child(this.body(t));
  }

  close() {
    this.closed = true;
    this.handle?.release();
    this.code?.release(); this.code = null;
  }
}
