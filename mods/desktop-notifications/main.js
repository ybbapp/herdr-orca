// desktop-notifications: Herdr's "needs you" and "finished" alerts in the
// system's notification center too (macOS, Linux). Draws nothing: dock it in a
// 0px block. alerts.js decides what to announce; this file delivers it.

import { View, div } from "gpui-kit";
import { agents, terminals, focused, window, exec, props, home, notify } from "herdr";
import { diff } from "./alerts.js";

const BUNDLE = "dev.herdr.app";
const GROUP = "herdr-agent-";
// macOS takes the icon from the sender's bundle, so prefer a terminal-notifier copy that carries
// Herdr's. `-execute` runs through `/bin/sh` without the login shell's PATH, so candidates below
// are resolved to absolute paths and `herdr-app` is called by its own path, never by name.
const NOTIFIERS = [
  "Applications/Herdr Notifier.app/Contents/MacOS/terminal-notifier",
  "/opt/homebrew/bin/terminal-notifier",
  "/usr/local/bin/terminal-notifier",
];
const APPS = ["/Applications/Herdr.app/Contents/MacOS/Herdr", ".local/bin/herdr-app"];

// Runs the notifier for at most 10s: a send waiting on macOS permission must not block later ones.
const notifier = (bin, args) => exec("perl", ["-e", "alarm shift; exec @ARGV", "10", bin, ...args]);

// Quotes one word for sh.
const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

export default class DesktopNotifications extends View {
  init(_props, cx) {
    this.known = null;
    this.sender = null; // "terminal-notifier" | "notify" | "notify-send" | "none", found on first use
    this.app = null; // herdr-app's path, for click-to-focus
    this.bin = "terminal-notifier"; // or the Herdr-icon copy, when installed
    // render runs on every live change; the timer covers a hidden block.
    cx.timer.every(2000, () => this.check());
  }

  check() {
    let live;
    try {
      live = agents();
    } catch {
      return;
    }
    const p = props() ?? {};
    const subAgents = new Set((terminals() ?? []).filter((t) => t?.parent).map((t) => t.address));
    const { known, post, clear } = diff(this.known, live, {
      focus: focused(),
      windowActive: window()?.active ?? false,
      subAgents,
      want: { blocked: p.blocked, done: p.done },
    });
    this.known = known;
    if (post.length || clear.length) this.deliver(post, clear).catch((e) => console.log(`desktop-notifications: ${e}`));
  }

  async deliver(post, clear) {
    for (const n of post) await this.post(await this.findSender(), n);
    if (this.sender === "terminal-notifier") {
      for (const address of clear) await notifier(this.bin, ["-remove", GROUP + address]).catch(() => {});
    }
  }

  async findSender() {
    if (this.sender) return this.sender;
    const has = async (cmd) => (await exec("/bin/sh", ["-c", `command -v ${cmd}`]).catch(() => ({ code: 1, stdout: "" }))).code === 0;
    const firstExecutable = async (paths) => {
      for (const path of paths) {
        const full = path.startsWith("/") ? path : `${home()}/${path}`;
        if ((await exec("test", ["-x", full]).catch(() => ({ code: 1 }))).code === 0) return full;
      }
      return null;
    };
    const platform = window()?.platform;
    if (platform === "macos") {
      const bin = await firstExecutable(NOTIFIERS);
      if (bin) this.bin = bin;
      this.sender = bin || (await has("terminal-notifier")) ? "terminal-notifier" : "notify";
      this.app = await firstExecutable(APPS);
    } else if (platform === "linux") {
      this.sender = (await has("notify-send")) ? "notify-send" : "none";
    } else {
      this.sender = "none";
    }
    return this.sender;
  }

  async post(sender, n) {
    if (sender === "terminal-notifier") {
      const args = ["-title", n.title, "-message", n.body, "-group", GROUP + n.address, "-activate", BUNDLE];
      if (n.subtitle) args.push("-subtitle", n.subtitle);
      if (this.app) args.push("-execute", `${sh(this.app)} do agent.focus ${sh(JSON.stringify({ terminal: n.address }))}`);
      const r = await notifier(this.bin, args).catch(() => ({ code: -1 }));
      if (r.code === 0) return;
      // Not allowed to notify (System Settings > Notifications), or broken: let Herdr post it,
      // and try terminal-notifier again next time (it may be allowed by then). `osascript` isn't an
      // option here: its `display notification` has no click action, so clicking it does nothing.
      return this.post("notify", n);
    }
    if (sender === "notify") {
      notify({
        title: n.title,
        body: [n.subtitle, n.body].filter(Boolean).join("\n"),
        level: n.alert === "blocked" ? "error" : "success",
        action: { name: "agent.focus", args: { terminal: n.address } },
      });
    } else if (sender === "notify-send") {
      const body = n.subtitle ? `${n.subtitle}\n${n.body}` : n.body;
      await exec("notify-send", ["--app-name=Herdr", `--urgency=${n.alert === "blocked" ? "critical" : "normal"}`, n.title, body]);
    }
  }

  render() {
    this.check();
    return div().id("desktop-notifications").size_full();
  }
}
