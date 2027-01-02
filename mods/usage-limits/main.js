// Usage limits: every Claude Code / Codex / Antigravity limit window in the status bar, and one
// panel when the pointer rests on the Used word: the details, and behind ⚙ the
// checkboxes to choose what shows. The percentages, session numbers and today's API spend
// do not open it. Spend (local magpie only) is read-only on other machines.
//
// Each machine runs its own local CLIs (helpers/*.sh) and publishes its visible subscriptions,
// and today's API spend when that switch is on, to data/usage-limits.json. Other connected
// machines read that file read-only and show each machine in its own separated section.
import { View, div, image, svg } from "gpui-kit";
import { ScrollHandle, Scrollbar, h_flex, v_flex } from "gpui-base";
import { exec, focused, machines, theme, props, shared, setShared, appHome, readTextFile, writeTextFile, checking, openOverlay, closeOverlay, nextCommand, window, settings, run } from "herdr";
import { PROVIDERS } from "./providers/index.js";
import { machineDualBarGroups } from "./lib/view.js";
import { effectivePrefs, isMachineShown, isOnBar, isShown, toggleMachine, toggleOnBar, toggleProvider, toggleShowBars, toggleShowResetTime, toggleShowSpend, toggleWindow } from "./lib/prefs.js";
import { parseSession, sessionView } from "./lib/session.js";
import { coerceSpend, isSpendCurrent, parseSpend, spendBarText, spendCard, visibleLocalSpend } from "./lib/spend.js";
import { nextState } from "./lib/state.js";
import { SNAPSHOT_FILE, buildSnapshot, machineBarModels, machineCardModels, parseSnapshot } from "./lib/sync.js";

const MOD = "usage-limits";
const KEY_STATE = "usage-limits.state";
const KEY_PREFS = "usage-limits.prefs";
const KEY_REFRESH = "usage-limits.refresh";
const KEY_REMOTES = "usage-limits.remotes";
const KEY_SPEND = "usage-limits.spend";
const KEY_BOTTOM_POPUP = "orca.bottom-popup";
const KEY_CLI_UPDATES = "cli-updater.summary";
const REMOTE_HOMES_SHARED = "my-pane.remote-homes";
const FETCH_EVERY = 5 * 60;       // s, installed local providers
const MISSING_EVERY = 60 * 60;    // s, not-installed local providers
const REMOTE_EVERY = 60;          // s, read-only poll of remote data/usage-limits.json
const STALE_READ_MS = 20 * 1000;  // ms, reap wedged remote reads
const SPEND_FILE = "data/usage-limits.spend.csv";
const SPEND_TIMEOUT_MS = 45 * 1000; // ms, magpie CSV; a wedged attempt is reaped after this
const HOME_TIMEOUT_MS = 10 * 1000;
const REFRESH_COOLDOWN = 30;      // s
const AGENTS = { "claude-code": "claude", codex: "codex" }; // Herdr's app name → session.sh
const PANEL_W = 360;
const PANEL_BAR_W = 96;
const BAR_MINI_W = 30;
const BAR_MIN_W = 76;
const BAR_MAX_W = 520;
const PCT_W = 40;
const SESSION_BAR_W = 60;
const LEFT_W = 48;                // the time-left column in the panel

function bottomBarWidth(machineRows, barW = BAR_MINI_W) {
  if (!machineRows || machineRows.length === 0) return BAR_MIN_W;
  let total = 24; // outer px(6)*2 + pill px(6)*2
  machineRows.forEach((m, i) => {
    if (i > 0) total += 13; // divider w(1) + gap(6)*2
    total += 12 + 4 + Math.ceil((m.label?.length || 0) * 6.5);
    if (m.groups.length > 0) {
      total += m.groups.length * (13 + 4 + barW + 5);
    } else if (m.spend) {
      total += 5 + Math.ceil(spendBarText(m.spend).length * 6.5);
    }
  });
  return Math.max(BAR_MIN_W, Math.min(BAR_MAX_W, Math.ceil(total)));
}

const now = () => Math.floor(Date.now() / 1000);
const states = () => shared(KEY_STATE) ?? {};
const remotes = () => {
  const raw = shared(KEY_REMOTES);
  return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
};

function levelColor(level, t) {
  if (level === "hot") return t.ansi1 ?? t.blocked;
  if (level === "warn") return t.ansi3 ?? t.done;
  return t.ansi2 ?? t.working;
}

const textColor = (level, text, t) => (level === "ok" ? (text === "—" ? t.dim : t.foreground) : levelColor(level, t));

function usageBar(width, fill, tick, color, t) {
  return div().relative().w(width).h(6).rounded(3).bg(t.raised).flex_none()
    .child(div().absolute().left(0).top(0).h(6).rounded(3).w(Math.round(width * fill)).bg(color))
    .when(tick != null, (b) => b.child(div().absolute().top(-1).left(Math.round(width * tick)).w(1).h(8).bg(t.foreground).opacity(0.75)));
}

function miniBar(id, track, width, t) {
  const fill = track?.fill ?? 0;
  const tick = track?.tick ?? null;
  const color = track?.percent == null ? t.dim : levelColor(track.level, t);
  const fillW = fill > 0 ? Math.max(2, Math.round(width * fill)) : 0;
  const tickX = tick == null ? null : Math.min(width - 1, Math.max(0, Math.round(width * tick)));
  return div().id(id).relative().w(width).h(3.5).rounded(2).bg(t.raised).flex_none()
    .when(fillW > 0, (b) => b.child(div().absolute().left(0).top(0).h(3.5).rounded(2).w(fillW).bg(color)))
    .when(tickX != null, (b) => b.child(div().absolute().top(-0.5).left(tickX).w(1).h(4.5).bg(t.foreground).opacity(0.75)));
}

async function writeLocalSnapshot(text) {
  const file = `${appHome().replace(/\/$/, "")}/${SNAPSHOT_FILE}`;
  for (let attempt = 0; attempt < 2; attempt++) {
    const expected = await readTextFile(file).catch(() => null);
    if (expected === text) return true;
    try {
      await writeTextFile(file, text, expected);
      return true;
    } catch {
      if (attempt === 0) {
        const dir = file.slice(0, file.lastIndexOf("/"));
        await exec("mkdir", ["-p", dir]).catch(() => {});
      }
    }
  }
  return false;
}

export default class UsageLimits extends View {
  init(_props, cx) {
    const p = props() ?? {};
    this.popup = p.view === "popup" || Boolean(p.overlay);
    this.width = 0;
    this.lastResizePx = null;
    this.panel = p.panel || "limits"; // or "settings"
    this.terminal = this.popup && p.session ? (focused()?.terminal ?? null) : null;
    this.session = p.session ?? null;   // { data: Session, title } or null
    this.sessionAt = 0;    // ms, last session read
    this.sessionBusy = false;
    this.viewport = null;
    this.viewportHeight = p.viewportHeight || 0;
    this.anchor = null;
    this.scroll = this.popup && !checking() ? ScrollHandle.new() : null;
    this.lastFetch = {};   // providerId → epoch s of last local attempt
    this.busy = {};        // providerId → local fetch in flight
    this.spend = coerceSpend(shared(KEY_SPEND)); // last reading; null when missing or unusable
    this.spendInstalled = null;
    this.spendBusy = false;
    this.spendStarted = 0;   // ms, so a hung exec cannot block the next attempt forever
    this.lastSpendFetch = 0;
    this.publishing = false;
    this.publishDirty = false;
    this.remoteHomes = {};     // machine → remote HOME path
    this.remoteReading = {};   // machine → ms startedAt
    this.remoteLastRead = {};  // machine → epoch s
    this.seenRefresh = shared(KEY_REFRESH) ?? 0;
    if (checking()) return;
    if (this.popup) {
      if (!this.session) {
        this.terminal = focused()?.terminal ?? null;
        this.readSession(cx);
      }
      return;
    }
    this.publishLocal(cx);
    this.tick(cx, true);
    cx.timer.every(60 * 1000, (cx) => this.tick(cx, false));
    cx.spawn(async () => {
      for (;;) {
        if ((await nextCommand()) === "open") this.open();
      }
    });
  }

  close() {
    try { this.scroll?.release?.(); } catch {}
    this.scroll = null;
    if (!this.popup) return;
    const myOverlay = props()?.overlay;
    const cur = shared(KEY_BOTTOM_POPUP);
    if (cur?.overlayId && myOverlay && cur.overlayId === myOverlay) {
      setShared(KEY_BOTTOM_POPUP, { ...cur, active: null, overlayId: null });
    }
  }

  // Only this machine writes its own data/usage-limits.json (other machines read it read-only).
  publishLocal(cx) {
    if (checking()) return;
    this.publishDirty = true;
    if (this.publishing) return;
    this.publishing = true;
    cx.spawn(async () => {
      try {
        while (this.publishDirty) {
          this.publishDirty = false;
          const prefs = this.prefs();
          const spend = visibleLocalSpend(this.spend, prefs, now());
          const body = JSON.stringify(buildSnapshot(states(), prefs, undefined, spend, now()), null, 2) + "\n";
          await writeLocalSnapshot(body);
        }
      } finally {
        this.publishing = false;
      }
    });
  }

  connectedRemotes() {
    return machines()
      .filter((m) => m.name != null && m.layout !== "unavailable")
      .map((m) => m.name)
      .sort((a, b) => a.localeCompare(b));
  }

  activeRemotes() {
    const all = remotes();
    const out = {};
    for (const name of this.connectedRemotes()) {
      if (all[name]) out[name] = all[name];
    }
    return out;
  }

  async resolveRemoteHome(machine) {
    if (this.remoteHomes[machine]) return this.remoteHomes[machine];
    const fromShared = shared(REMOTE_HOMES_SHARED)?.[machine];
    const candidate = Array.isArray(fromShared) ? fromShared[0] : fromShared;
    if (typeof candidate === "string" && candidate.trim()) {
      this.remoteHomes[machine] = candidate.trim().replace(/\/+$/, "");
      return this.remoteHomes[machine];
    }
    try {
      const r = await exec("printenv", ["HOME"], { on: machine, timeout: HOME_TIMEOUT_MS });
      if (r.code === 0 && r.stdout.trim()) {
        this.remoteHomes[machine] = r.stdout.trim().replace(/\/+$/, "");
        return this.remoteHomes[machine];
      }
    } catch {
      // Unreachable: ask again next poll.
    }
    return null;
  }

  // Read-only poll of a connected remote machine's data/usage-limits.json.
  readRemote(machine, cx) {
    if (checking() || !machine) return;
    const started = this.remoteReading[machine];
    if (started && Date.now() - started < STALE_READ_MS) return;
    const token = Date.now();
    this.remoteReading[machine] = token;
    this.remoteLastRead[machine] = now();
    cx.spawn(async (cx) => {
      try {
        const homeDir = await this.resolveRemoteHome(machine);
        if (!homeDir) return;
        const text = await readTextFile(`${homeDir}/.config/herdr-app/${SNAPSHOT_FILE}`, { on: machine });
        const prev = remotes();
        let next = prev[machine] ?? null;
        if (text === null) {
          next = null;
        } else {
          const parsed = parseSnapshot(text);
          if (!parsed) return; // keep last good snapshot on invalid/partial file
          next = parsed;
        }
        if (JSON.stringify(prev[machine] ?? null) !== JSON.stringify(next)) {
          const updated = { ...prev };
          if (next) updated[machine] = next;
          else delete updated[machine];
          setShared(KEY_REMOTES, updated);
          cx.notify();
        }
      } catch {
        // Unreachable: keep the last snapshot while connected.
      } finally {
        if (this.remoteReading[machine] === token) delete this.remoteReading[machine];
      }
    });
  }

  pollRemotes(cx, force) {
    if (checking()) return;
    const t = now();
    for (const name of this.connectedRemotes()) {
      if (force || t - (this.remoteLastRead[name] ?? 0) >= REMOTE_EVERY) this.readRemote(name, cx);
    }
  }

  // Fetch whatever is due, then redraw (countdowns and pace move every minute).
  tick(cx, force) {
    const st = states();
    for (const p of PROVIDERS) {
      const every = st[p.id]?.installed === false ? MISSING_EVERY : FETCH_EVERY;
      if (force || now() - (this.lastFetch[p.id] ?? 0) >= every) this.fetch(p, cx);
    }
    const spendEvery = this.spendInstalled === false ? MISSING_EVERY : FETCH_EVERY;
    if (force || now() - (this.lastSpendFetch ?? 0) >= spendEvery) this.fetchSpend(cx);
    this.pollRemotes(cx, force);
    this.readSession(cx);
    cx.notify();
  }

  fetch(p, cx) {
    if (checking() || this.busy[p.id]) return;
    this.busy[p.id] = true;
    this.lastFetch[p.id] = now();
    cx.spawn(async (cx) => {
      let next;
      const prev = states()[p.id] ?? { report: null, lastGood: null, installed: null };
      try {
        const r = await exec("sh", [`${appHome()}/mods/${MOD}/${p.helper}`]);
        next = r.code === 127 ? nextState(prev, null, false) : nextState(prev, p.parse(r.stdout, now()), true);
      } catch (e) {
        next = { ...prev, report: { status: "error", message: String(e?.message ?? e), plan: null, observedAt: now(), source: p.helper, windows: [] } };
      }
      this.busy[p.id] = false;
      setShared(KEY_STATE, { ...states(), [p.id]: next });
      this.publishLocal(cx);
      cx.notify();
    });
  }

  // Local magpie only. Never pass `on:` — a remote machine's spend arrives through its snapshot.
  // The CSV is written to a file: a day's usage is hundreds of KB, and piping that
  // through exec can fill the pipe and never exit. A hung attempt is reaped so the
  // next tick can try again; otherwise yesterday's reading stays up and the $ disappears.
  fetchSpend(cx) {
    if (checking()) return;
    if (this.spendBusy && Date.now() - (this.spendStarted ?? 0) < SPEND_TIMEOUT_MS + 5000) return;
    const token = Date.now();
    this.spendBusy = true;
    this.spendStarted = token;
    this.lastSpendFetch = now();
    cx.spawn(async (cx) => {
      const prev = this.spend;
      let next = prev;
      const file = `${appHome().replace(/\/$/, "")}/${SPEND_FILE}`;
      try {
        const r = await exec("sh", [`${appHome()}/mods/${MOD}/helpers/magpie-spend.sh`, file], { timeout: SPEND_TIMEOUT_MS });
        if (this.spendStarted !== token) return;
        if (r.code === 127) {
          this.spendInstalled = false;
          next = null;
        } else if (r.code === 0) {
          this.spendInstalled = true;
          const text = await readTextFile(file);
          const parsed = text == null ? null : parseSpend(text, now());
          // A broken CSV is not an empty day: keep the last reading if it is still today.
          next = parsed ?? (isSpendCurrent(prev, now()) ? prev : null);
        } else if (!isSpendCurrent(prev, now())) {
          next = null;
        }
      } catch {
        if (this.spendStarted !== token) return;
        if (!isSpendCurrent(prev, now())) next = null;
      } finally {
        if (this.spendStarted === token) this.spendBusy = false;
      }
      if (this.spendStarted !== token) return;
      const changed = JSON.stringify(prev ?? null) !== JSON.stringify(next ?? null);
      this.rememberSpend(next);
      if (changed) this.publishLocal(cx);
      cx.notify();
    });
  }

  // Keep the last reading across reload. The first publish otherwise runs with an
  // empty this.spend and strips spend from data/usage-limits.json. A later day is
  // still hidden by isSpendCurrent; this only stops the empty first frame.
  rememberSpend(next) {
    this.spend = next ?? null;
    if (checking()) return;
    const prev = shared(KEY_SPEND) ?? null;
    if (JSON.stringify(prev) !== JSON.stringify(this.spend)) setShared(KEY_SPEND, this.spend);
  }

  // Terminal → its agent's process → that process's session. Any step failing means
  // no block at all: another session's numbers would be worse than none.
  readSession(cx) {
    if (checking() || this.sessionBusy) return; // a hung hc mustn't pile up; it re-reads below if focus moved
    const terminal = this.terminal;
    this.sessionAt = Date.now();
    if (!terminal) {
      this.session = null;
      return;
    }
    this.sessionBusy = true;
    cx.spawn(async (cx) => {
      let next = null;
      try {
        const info = JSON.parse((await exec("hc", ["get", terminal])).stdout);
        const app = AGENTS[info.status?.app];
        const pid = info.foreground?.pid;
        if (app && pid) {
          const r = await exec("sh", [`${appHome()}/mods/${MOD}/helpers/session.sh`, app, String(pid)]);
          const data = r.code === 0 ? parseSession(r.stdout, app) : null;
          if (data) next = { data, title: (info.cwd ?? "").split("/").pop() };
        }
      } catch {
        next = null;
      } finally {
        this.sessionBusy = false;
      }
      if (terminal !== this.terminal) {
        this.readSession(cx); // focus moved on while this was reading
        return;
      }
      this.session = next;
      cx.notify();
    });
  }

  cooling() {
    return now() - Math.floor((shared(KEY_REFRESH) ?? 0) / 1000) < REFRESH_COOLDOWN;
  }

  refresh(cx) {
    if (!this.cooling()) setShared(KEY_REFRESH, Date.now());
    cx.notify();
  }

  // Herdr's props come from props(), not init's first argument (shipped mods ignore it too).
  prefs() {
    return effectivePrefs(shared(KEY_PREFS), props());
  }


  show(panel, cx) {
    this.panel = panel;
    cx.notify();
  }

  // ---------- status bar ----------

  popupHeight(panel, viewportHeight, model = null) {
    const maxH = Math.min(480, Math.max(220, (viewportHeight || 800) - 64));
    if (panel === "settings" || model?.empty) {
      const st = states();
      const windowCount = PROVIDERS.reduce((sum, p) => {
        const s = st[p.id] ?? {};
        const ws = (s.report?.status === "ok" ? s.report : s.lastGood)?.windows ?? [];
        return sum + ws.length;
      }, 0);
      const remotesCount = this.connectedRemotes().length;
      const est = 250 + PROVIDERS.length * 26 + windowCount * 24 + (remotesCount > 0 ? 34 + remotesCount * 24 : 0);
      return Math.min(maxH, Math.max(220, est));
    }
    const machinesList = model?.machines ?? [];
    const showHeaders = machinesList.length > 1 || (machinesList[0]?.remote ?? false);
    let est = 76;
    machinesList.forEach((m, i) => {
      if (i > 0) est += 24;
      if (showHeaders) est += 24;
      for (const g of m.groups ?? []) {
        est += 28 + (g.age != null ? 18 : 0);
        for (const r of g.rows ?? []) est += r.detail ? 38 : 24;
        est += 12;
      }
      if (m.spend) {
        const card = spendCard(m.spend);
        if (card) est += 50 + card.rows.length * 20;
      }
    });
    if (sessionView(this.session?.data, this.session?.title)) est += 54;
    return Math.min(maxH, Math.max(180, est));
  }

  togglePopup() {
    const cur = shared(KEY_BOTTOM_POPUP);
    if (cur?.active === "usage" && cur?.overlayId) {
      closeOverlay(cur.overlayId);
      setShared(KEY_BOTTOM_POPUP, { ...cur, active: null, overlayId: null });
      return;
    }
    this.open();
  }

  open() {
    const cur = shared(KEY_BOTTOM_POPUP);
    if (cur?.overlayId) closeOverlay(cur.overlayId);
    const v = this.viewport ?? globalThis.window?.viewport_size?.();
    const viewportWidth = v?.width || 1200;
    const viewportHeight = v?.height || 0;
    const st = states();
    const active = this.activeRemotes();
    const prefs = this.prefs();
    const model = machineCardModels(st, active, now(), undefined, this.spend, prefs);
    const panelKind = model.empty ? "settings" : this.panel;
    const height = this.popupHeight(panelKind, viewportHeight, model);
    const zoom = settings()?.zoom ?? 1;
    const left = props()?.align === "left";
    const b = this.anchor ?? (v && {
      x: left ? 8 : Math.max(8, viewportWidth - PANEL_W * zoom - 8),
      y: Math.max(8, (viewportHeight || 800) - 28),
      width: this.width || this.lastResizePx || 220,
      height: 28,
    });
    const maxX = Math.max(8, viewportWidth - PANEL_W * zoom - 8);
    const maxY = Math.max(8, (viewportHeight || 800) - height * zoom - 8);
    const at = b
      ? {
          x: left
            ? 8
            : Math.max(8, Math.min(b.x + b.width - PANEL_W * zoom, maxX)),
          y: Math.max(8, Math.min(b.y - height * zoom - 6, maxY)),
        }
      : "pointer";
    const id = openOverlay({
      mod: MOD,
      kind: "popup",
      at,
      width: PANEL_W,
      height,
      props: { view: "popup", height, panel: panelKind, session: this.session, viewportHeight },
    });
    setShared(KEY_BOTTOM_POPUP, { active: "usage", last: "usage", overlayId: id ?? null });
  }

  renderBar(cx) {
    this.viewport = globalThis.window?.viewport_size?.();
    const t = theme();
    const st = states();
    const active = this.activeRemotes();
    const prefs = this.prefs();
    const ts = now();
    const bar = machineBarModels(st, active, prefs, ts, undefined, this.spend);
    const machineRows = machineDualBarGroups(bar, ts);
    const targetPx = bottomBarWidth(machineRows, BAR_MINI_W);
    if (!checking() && targetPx !== this.lastResizePx) {
      this.lastResizePx = targetPx;
      run("layout.resize", { id: "usage-limits", px: targetPx });
    }

    const trackAnchor = (e) => { this.anchor = e.bounds ?? this.anchor; };
    const root = h_flex().id("root").size_full().px(6).items_center().overflow_hidden().bg(t.chrome).border_t(1).border_color(t.border)
      .on_size_change((size, cx) => { this.width = size.width; cx.notify(); });

    if (machineRows.length === 0) {
      return root.child(
        h_flex().id("ul-used").h(20).px(6).gap(5).items_center().rounded(5)
          .cursor_pointer().hover((s) => s.bg(t.hover))
          .tooltip("Usage limits")
          .on_mouse_move(trackAnchor)
          .on_mouse_down("left", trackAnchor)
          .on_click(() => this.togglePopup())
          .child(svg(`mods/${MOD}/icons/gauge.svg`).size(12).flex_none().text_color(t.dim))
          .child(div().id("ul-empty").flex_none().text_size(11).text_color(t.dim).whitespace_nowrap().child("Usage")),
      );
    }

    const strip = h_flex().id("ul-used").h(20).px(6).gap(6).items_center().rounded(5)
      .cursor_pointer().hover((s) => s.bg(t.hover))
      .on_mouse_move(trackAnchor)
      .on_mouse_down("left", trackAnchor)
      .on_click(() => this.togglePopup());
    machineRows.forEach((m, i) => {
      if (i > 0) strip.child(div().id(`ul-sep-${m.key}`).w(1).h(12).bg(t.border).flex_none());
      const section = h_flex().id(`ul-machine-${m.key}`).gap(5).items_center().flex_none()
        .tooltip(m.tooltip)
        .child(h_flex().gap(4).items_center().flex_none()
          .child(svg(`mods/workspace-chrome/${m.remote ? "server" : "monitor"}.svg`).size(12).flex_none().text_color(t.dim))
          .child(div().flex_none().text_size(11).text_color(m.dim ? t.dim : t.muted).whitespace_nowrap().child(m.label)));
      if (m.groups.length > 0) {
        for (const g of m.groups) {
          section.child(h_flex().id(`ul-provider-${m.key}-${g.providerId}`).gap(4).items_center().flex_none()
            .opacity(g.dim ? 0.55 : 1)
            .tooltip(g.tooltip)
            .child(image(g.icon).size(13).flex_none())
            .child(v_flex().id(`ul-dual-${m.key}-${g.providerId}`).gap(2).justify_center().flex_none()
              .child(miniBar(`ul-bar-${m.key}-${g.providerId}-5h`, g.fiveHour, BAR_MINI_W, t))
              .child(miniBar(`ul-bar-${m.key}-${g.providerId}-7d`, g.sevenDay, BAR_MINI_W, t))));
        }
      } else if (m.spend) {
        section.child(div().flex_none().text_size(11).text_color(t.dim).whitespace_nowrap().child(spendBarText(m.spend)));
      }
      strip.child(section);
    });
    return root.child(strip);
  }

  // ---------- panel: limits ----------

  cardRow(r, keyPrefix, t) {
    return v_flex().gap(3)
      .child(h_flex().id(`ul-row-${keyPrefix}-${r.id}`).gap(8).items_center()
        .when(r.hint != null, (e) => e.tooltip(r.hint))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(r.long))
        .child(usageBar(PANEL_BAR_W, r.fill, r.tick, levelColor(r.level, t), t))
        .child(div().w(PCT_W).flex_none().flex().justify_end().whitespace_nowrap().text_color(textColor(r.level, r.percent, t)).child(r.percent))
        .child(div().w(LEFT_W).flex_none().flex().justify_end().whitespace_nowrap().text_size(11).text_color(t.dim).child(r.left)))
      .when(r.detail !== "", (e) => e.child(div().text_size(11).text_color(t.dim).truncate().child(r.detail)));
  }

  cardGroup(g, machineKey, t) {
    return v_flex().gap(8)
      .child(h_flex().gap(6).items_center()
        .child(image(g.icon).size(13))
        .child(div().flex_none().font_semibold().child(g.name))
        .when(g.plan != null, (e) => e.child(div().flex_none().px(5).rounded(4).bg(t.raised).text_size(10).text_color(t.accent).child(g.plan)))
        .child(div().flex_1())
        .child(div().min_w(0).truncate().text_size(11).text_color(g.failed ? levelColor("hot", t) : t.dim).child(g.status)))
      .when(g.age != null, (e) => e.child(div().text_size(11).text_color(t.dim).child(g.age)))
      .child(v_flex().gap(6).opacity(g.dim ? 0.55 : 1).children(g.rows.map((r) => this.cardRow(r, `${machineKey}-${g.providerId}`, t))));
  }

  // At most four model lines, each truncated so a long name cannot widen the 360px card.
  spendBlock(spend, machineKey, t) {
    const card = spendCard(spend);
    if (!card) return null;
    return v_flex().id(`ul-spend-card-${machineKey}`).gap(4)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_none().font_semibold().child(card.title))
        .child(div().flex_1())
        .child(div().flex_none().whitespace_nowrap().child(card.total)))
      .child(div().text_size(11).text_color(t.dim).truncate().child(card.summary))
      .children(card.rows.map((r, i) => h_flex().id(`ul-spend-row-${machineKey}-${i}`).gap(8).items_center()
        .when(Boolean(r.tag), (e) => e.tooltip(r.label))
        .child(h_flex().flex_1().min_w(0).gap(6).items_center()
          .child(div().min_w(0).truncate().text_color(t.muted)
            .when(Boolean(r.tag), (n) => n.flex_initial())
            .when(!r.tag, (n) => n.flex_1())
            .child(r.name))
          .when(Boolean(r.tag), (e) => e.child(div().flex_none().h(16).px(5).flex().items_center().rounded(4).bg(t.raised).text_size(10).text_color(t.dim).child(r.tag)))
          .when(Boolean(r.tag), (e) => e.child(div().flex_1().min_w(0))))
        .child(div().flex_none().whitespace_nowrap().text_size(11).text_color(t.dim).child(r.detail))
        .child(div().w(72).flex_none().flex().justify_end().whitespace_nowrap().child(r.cost))));
  }

  sessionBlock(v, t) {
    const stats = [v.context.detail, v.calls, v.compactions, v.last].filter(Boolean).join(" · ");
    return v_flex().gap(4)
      .child(h_flex().gap(6).items_center()
        .child(div().flex_none().font_semibold().child("This session"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(v.title))
        .when(v.context.fill != null, (r) => r.child(usageBar(SESSION_BAR_W, v.context.fill, null, levelColor(v.context.level, t), t)))
        .child(div().flex_none().whitespace_nowrap().text_color(textColor(v.context.level, v.context.text, t)).child(`ctx ${v.context.text}`)))
      .child(div().text_size(11).text_color(t.dim).child(stats));
  }

  iconButton(id, icon, label, enabled, onClick, t) {
    return div().id(id).size(24).rounded(5).flex().items_center().justify_center().tooltip(label)
      .when(enabled, (e) => e.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
      .child(svg(`mods/${MOD}/icons/${icon}.svg`).size(14).text_color(enabled ? t.muted : t.dim));
  }

  cliUpdatesButton(t) {
    const summary = shared(KEY_CLI_UPDATES);
    const cliUpdates = Number(summary?.cliUpdates) || 0;
    const outdatedAgents = Number(summary?.outdatedAgents) || 0;
    const hasAlert = cliUpdates > 0 || outdatedAgents > 0;
    const parts = [];
    if (cliUpdates > 0) parts.push(`${cliUpdates} CLI update${cliUpdates > 1 ? "s" : ""}`);
    if (outdatedAgents > 0) parts.push(`${outdatedAgents} outdated agent${outdatedAgents > 1 ? "s" : ""}`);
    const label = parts.length
      ? `CLI & Agent Updates · ${parts.join(" · ")}`
      : summary?.busy ? "CLI & Agent Updates · Checking…" : "CLI & Agent Updates";
    return div().id("ul-cli-updates").relative().size(24).rounded(5).flex().items_center().justify_center()
      .cursor_pointer().hover((s) => s.bg(t.hover)).tooltip(label)
      .on_click(() => run("mod.open", { name: "cli-updater" }))
      .child(svg("mods/cli-updater/icon.svg").size(14).text_color(hasAlert ? t.foreground : t.muted))
      .when(hasAlert, (el) => el.child(
        div().id("ul-cli-updates-dot").absolute().top(3).right(3).size(5).rounded(3)
          .bg(outdatedAgents > 0 ? (t.ansi3 ?? t.accent) : t.accent)
      ));
  }

  shell(t) {
    const height = props()?.height ?? this.popupHeight(this.panel, this.viewportHeight);
    return v_flex().id("ul-panel-body").w_full().h(height).bg(t.popover)
      .text_size(12.5).text_color(t.foreground).overflow_hidden();
  }

  wrapPanel(t, items) {
    const body = this.shell(t);
    if (!this.popup) return body.children(items);
    return body.child(
      div().flex_1().min_h(0).relative()
        .child(
          v_flex().id("ul-panel-scroll").absolute().inset_0()
            .overflow_y_scroll()
            .when(this.scroll, (el) => el.track_scroll(this.scroll))
            .p(14).gap(14)
            .children(items),
        )
        .child(Scrollbar.vertical("ul-panel-scroll").absolute().inset_0()),
    );
  }

  limits(model, t) {
    const items = [];
    const showHeaders = model.machines.length > 1 || (model.machines[0]?.remote ?? false);
    model.machines.forEach((m, i) => {
      const section = v_flex().gap(12)
        .when(i > 0, (e) => e.pt(12).border_t(1).border_color(t.border));
      if (showHeaders) {
        section.child(h_flex().gap(6).items_center()
          .child(svg(`mods/workspace-chrome/${m.remote ? "server" : "monitor"}.svg`).size(12).flex_none().text_color(t.dim))
          .child(div().flex_1().text_size(11).font_semibold().text_color(t.muted).child(m.label))
          .when(m.remote, (e) => e.child(div().text_size(10).text_color(t.dim).child("read-only"))));
      }
      m.groups.forEach((g) => section.child(this.cardGroup(g, m.id ?? "local", t)));
      if (m.spend) {
        const block = this.spendBlock(m.spend, m.id ?? "local", t);
        if (block) section.child(block);
      }
      items.push(section);
    });
    const session = sessionView(this.session?.data, this.session?.title);
    if (session) items.push(v_flex().pt(10).border_t(1).border_color(t.border).child(this.sessionBlock(session, t)));
    const cooling = this.cooling();
    items.push(h_flex().gap(2).items_center()
      .child(div().flex_1().min_w(0).truncate().text_size(10.5).text_color(t.dim).child("Local CLIs · remotes read data/usage-limits.json."))
      .child(this.cliUpdatesButton(t))
      .child(this.iconButton("ul-refresh", "refresh", cooling ? "Refreshing…" : "Refresh now", !cooling, (cx) => this.refresh(cx), t))
      .child(this.iconButton("ul-settings", "gear", "Settings", true, (cx) => this.show("settings", cx), t)));
    return this.wrapPanel(t, items);
  }

  // ---------- panel: settings ----------

  check(id, on, label, onToggle, t, indent = 0, extra = null) {
    return h_flex().id(id).gap(8).items_center().pl(indent).py(3).rounded(4).cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { onToggle(cx); cx.notify(); })
      .child(div().size(13).rounded(3).border(1).border_color(on ? t.accent : t.input).bg(on ? t.accent : t.popover)
        .flex().items_center().justify_center().text_size(9).text_color(t.accent_foreground).child(on ? "✓" : ""))
      .children(label)
      .when(extra != null, (e) => e.child(div().text_color(t.dim).truncate().child(extra)));
  }

  settings(canGoBack, cx, t) {
    const prefs = this.prefs();
    const st = states();
    const save = (p, publish = false) => {
      setShared(KEY_PREFS, p);
      if (publish) this.publishLocal(cx);
    };
    const rows = [];
    for (const p of PROVIDERS) {
      const s = st[p.id] ?? {};
      const on = isShown(prefs, p.id);
      const reason = s.installed === false ? "not installed" : s.report && s.report.status !== "ok" ? s.report.message : null;
      rows.push(this.check(`p-${p.id}`, on, [image(p.icon).size(13), div().text_color(s.installed === false ? t.dim : t.foreground).child(p.name)],
        () => save(toggleProvider(this.prefs(), p.id), true), t, 0, reason));
      const windows = (s.report?.status === "ok" ? s.report : s.lastGood)?.windows ?? [];
      for (const w of windows) {
        const def = w.barDefault !== false;
        rows.push(this.check(`w-${p.id}-${w.id}`, on && isShown(prefs, p.id, w.id, def), [div().text_color(on ? t.muted : t.dim).child(w.long)],
          () => save(toggleWindow(this.prefs(), p.id, w.id, def), true), t, 21));
      }
    }
    const connected = this.connectedRemotes();
    const allRemotes = remotes();
    const items = [
      h_flex().gap(6).items_center().h(24)
        .when(canGoBack, (e) => e.child(this.iconButton("ul-back", "back", "Back to limits", true, (cx) => this.show("limits", cx), t)))
        .child(div().font_semibold().child("Settings")),
      div().text_size(11).text_color(t.dim).child("This computer's bar & shared usage."),
      v_flex().gap(1).children(rows),
    ];
    if (connected.length > 0) {
      items.push(div().h(1).bg(t.border).flex_none());
      items.push(v_flex().gap(1)
        .child(div().font_semibold().pb(3).child("Remote machines (read-only)"))
        .children(connected.map((name) => {
          const snap = allRemotes[name];
          const hasData = Boolean(snap && (Object.keys(snap.states ?? {}).length > 0 || isSpendCurrent(snap.spend, now())));
          return this.check(`m-${name}`, isMachineShown(prefs, name),
            [svg("mods/workspace-chrome/server.svg").size(12).text_color(t.dim), div().text_color(t.foreground).child(name)],
            () => save(toggleMachine(this.prefs(), name)), t, 0, hasData ? null : "no shared data");
        })));
    }
    items.push(
      div().h(1).bg(t.border).flex_none(),
      this.check("opt-spend", prefs.showSpend !== false,
        [div().text_color(t.foreground).child("Today's API spend")],
        (cx) => {
          const next = toggleShowSpend(this.prefs());
          save(next, true);
          if (next.showSpend) this.fetchSpend(cx);
        }, t, 0, this.spendInstalled === false ? "not installed" : null),
      this.check("opt-reset-time", prefs.showResetTime, [div().text_color(t.foreground).child("Always show time to reset")],
        () => save(toggleShowResetTime(this.prefs())), t),
      this.check("opt-bars", prefs.showBars, [div().text_color(t.foreground).child("Show bars")],
        () => save(toggleShowBars(this.prefs())), t),
      div().h(1).bg(t.border).flex_none(),
      v_flex().gap(1)
        .child(div().font_semibold().pb(3).child("This session"))
        .children(["Context", "Calls", "Compactions"].map((name) => {
          const row = name.toLowerCase();
          return this.check(`s-${row}`, isOnBar(prefs, row), [div().text_color(t.foreground).child(name)],
            () => save(toggleOnBar(this.prefs(), row)), t);
        })),
      div().text_size(10.5).text_color(t.dim).child("Each machine owns its data/usage-limits.json."),
    );
    return this.wrapPanel(t, items);
  }

  renderPopup(cx) {
    const t = theme();
    const st = states();
    const active = this.activeRemotes();
    const prefs = this.prefs();
    const model = machineCardModels(st, active, now(), undefined, this.spend, prefs);
    return this.panel === "settings" || model.empty
      ? this.settings(!model.empty, cx, t)
      : this.limits(model, t);
  }

  render(cx) {
    const terminal = focused()?.terminal ?? null;
    if (terminal !== this.terminal) {
      this.terminal = terminal;
      this.session = null;
      this.readSession(cx);
    }
    if (this.popup) return this.renderPopup(cx);
    if (!checking()) {
      for (const name of this.connectedRemotes()) {
        if (!this.remoteLastRead[name]) this.readRemote(name, cx);
      }
    }
    const asked = shared(KEY_REFRESH) ?? 0;
    if (asked !== this.seenRefresh) {
      this.seenRefresh = asked;
      for (const p of PROVIDERS) this.fetch(p, cx);
      this.fetchSpend(cx);
      this.pollRemotes(cx, true);
    }
    return this.renderBar(cx);
  }
}
