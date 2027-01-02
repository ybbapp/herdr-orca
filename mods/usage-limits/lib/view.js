// What the bar and its hover card show, as plain data. Pure: no Herdr imports.
import { timeLeft, resetIn, level, pace, ago } from "./format.js";
import { isShown } from "./prefs.js";
import { spendBarWidth } from "./spend.js";
import { usedPercent } from "./report.js";
import { PROVIDERS } from "../providers/index.js";

// Normalize older snapshots too. Keep expired windows after live readings.
function orderedWindows(windows, now) {
  const rank = (w) => w.resetsAt != null && w.resetsAt <= now ? Infinity : w.percent;
  return windows.filter((w) => Number.isFinite(w.percent))
    .map((w) => ({ ...w, percent: usedPercent(w.percent) }))
    .sort((a, b) => rank(a) - rank(b));
}

const STALE_AFTER = 15 * 60; // s

// text is the full reading; brief is what's left when the bar runs out of room:
// an amber or red window keeps its time, a calm one gives it up.
export function segmentView(w, now, showResetTime = false) {
  if (w.resetsAt != null && w.resetsAt <= now) {
    return { id: w.id, short: w.short, percent: null, left: "", text: "—", brief: "—", compact: "—", level: "ok", fill: 0, tick: null, expired: true };
  }
  const lv = level(w.percent);
  const countdown = w.resetsAt != null ? resetIn(w.resetsAt - now) : "";
  const timeLeftStr = w.resetsAt != null ? timeLeft(w.resetsAt - now) : "";
  const left = timeLeftStr ? ` · ${timeLeftStr}` : "";
  const shown = w.percent;
  const elapsed = pace(w, now)?.elapsed ?? null;
  const brief = `${shown}%${lv !== "ok" ? left : ""}`;
  return {
    id: w.id,
    short: w.short,
    percent: shown,
    left: timeLeftStr,
    text: showResetTime ? `${shown}%${left}` : brief,
    brief,
    // Bottom bar: 84%(4h), the same compact unit the agy status line uses.
    compact: ["5h", "wk"].includes(w.short)
      ? `${shown}%${countdown ? `(${countdown})` : ""}`
      : `${shown}% ${w.short}`,
    level: lv,
    fill: Math.min(1, Math.max(0, shown / 100)),
    tick: elapsed == null ? null : elapsed,
    expired: false,
  };
}

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const VERDICT = { "on pace": "you're on pace", ahead: "you're using it up too fast", under: "you have room to spare" };

// What the tick means, in this limit's own numbers. No tick, nothing to explain.
function tickHint(percent, p) {
  if (!p) return null;
  return `Tick: ${Math.round(p.elapsed * 100)}% of the time has passed.\nYou've used ${percent}%, so ${VERDICT[p.verdict]}.`;
}

function cardRow(w, now) {
  if (w.resetsAt != null && w.resetsAt <= now) {
    return { id: w.id, long: w.long, percent: "—", level: "ok", fill: 0, tick: null, hint: null, left: "", detail: "reset, waiting for a new reading" };
  }
  const p = pace(w, now);
  const shown = w.percent;
  return {
    id: w.id,
    long: w.long,
    percent: `${shown}%`,
    level: level(w.percent),
    fill: Math.min(1, Math.max(0, shown / 100)),
    tick: p == null ? null : p.elapsed,
    hint: shown === 100 ? "Limit reached. No quota left for this window." : tickHint(w.percent, p),
    left: w.resetsAt != null ? timeLeft(w.resetsAt - now) : "",
    detail: "",
  };
}

// The hover panel: everything known. What's hidden is hidden from the bar only.
export function cardModel(states, now, providers = PROVIDERS) {
  const groups = [];
  for (const p of providers) {
    const { report = null, lastGood = null, installed = null } = states[p.id] ?? {};
    if (installed === false) continue;
    const g = { providerId: p.id, name: p.name, icon: p.icon, plan: null, status: "loading…", failed: false, dim: false, age: null, rows: [] };
    if (report?.status === "ok") {
      g.plan = report.plan ? cap(report.plan) : null;
      g.status = `updated ${ago(report.observedAt, now)}`;
      g.dim = now - report.observedAt > STALE_AFTER;
      g.rows = orderedWindows(report.windows, now).map((w) => cardRow(w, now));
    } else if (report) {
      g.status = report.message ?? report.status;
      g.failed = true;
      g.dim = true;
      g.age = lastGood ? `Last reading ${ago(lastGood.observedAt, now)}` : null;
      g.rows = orderedWindows(lastGood?.windows ?? [], now).map((w) => cardRow(w, now));
    }
    if (g.rows.length === 0) continue;
    groups.push(g);
  }
  return { groups, empty: groups.length === 0 };
}

// The panel opens on limits: settings last only until it closes. It closes closeDelay
// after the pointer leaves, and nothing reports that, so it's worked out on the way back.
export function panelOnEnter(panel, leftAt, nowMs, closeDelay) {
  return leftAt != null && nowMs - leftAt > closeDelay ? "limits" : panel;
}

// ProviderState: { report: Report|null, lastGood: Report|null, installed: true|false|null }
export function barModel(states, prefs, now, providers = PROVIDERS) {
  const groups = [];
  for (const p of providers) {
    if (!isShown(prefs, p.id)) continue;
    const st = states[p.id] ?? { report: null, lastGood: null, installed: null };
    if (st.installed === false) continue;
    let mark = null;
    let source = st.report;
    if (!st.report) {
      mark = "…";
      source = null;
    } else if (st.report.status !== "ok") {
      mark = "!";
      source = st.lastGood;
    }
    const segments = orderedWindows(source?.windows ?? [], now)
      .filter((w) => isShown(prefs, p.id, w.id, w.barDefault !== false))
      .map((w) => segmentView(w, now, prefs.showResetTime));
    if (segments.length === 0) continue;
    const dim = mark === "!" || (source != null && now - source.observedAt > STALE_AFTER);
    groups.push({ providerId: p.id, name: p.name, icon: p.icon, mark, dim, segments });
  }
  return { groups, empty: groups.length === 0 };
}

// Rough text widths at 11.8px (labels 10.5px): enough to pick a density, not to lay out.
const GROUP = 20; // icon + gaps
function segmentWidth(s, density) {
  const text = 7 * (density === 3 ? s.brief : s.text).length + 12;
  if (density >= 2) return text;
  const label = 8 + 6.5 * s.short.length;
  return density === 1 ? label + text : label + 30 + text;
}

// Rough width of the compact bar, including each machine's API-spend label, so a
// tight bar drops the progress bars before it clips the numbers.
export function compactBarWidth(bar, extra = 0, bars = true) {
  const machines = bar?.machines ?? [];
  const multi = machines.length > 1;
  return machines.reduce((total, m, i) => {
    const prefix = multi || m.remote ? 28 + 6.5 * m.label.length : 0;
    const sep = i > 0 ? 18 : 0;
    const groupsW = (m.groups ?? []).reduce((w, g) => w + 34 + (bars ? 50 : 0)
      + (g.segments ?? []).reduce((a, s) => a + 6.8 * s.compact.length + 16, 0), 0);
    return total + sep + prefix + groupsW + spendBarWidth(m.spend);
  }, 80 + extra);
}

// 0 = label + bar + percent, 1 = no bars, 2 = no labels, 3 = no time on calm windows.
export function chooseDensity(model, widthPx, showBars = true) {
  for (const d of showBars ? [0, 1, 2, 3] : [1, 2, 3]) {
    const need = model.groups.reduce((sum, g) => sum + GROUP + g.segments.reduce((a, s) => a + segmentWidth(s, d), 0), 0);
    if (need <= widthPx) return d;
  }
  return 3;
}

const FIVE_HOUR_RE = /\b5h\b/i;
const SEVEN_DAY_RE = /\b(wk|7d|5d|weekly)\b/i;

function classifyWindow(s) {
  const id = String(s?.id ?? "");
  const short = String(s?.short ?? "");
  if (id === "session" || short === "5h" || FIVE_HOUR_RE.test(short)) return "fiveHour";
  if (id === "weekly_all" || short === "wk" || SEVEN_DAY_RE.test(short)) return "sevenDay";
  return null;
}

function emptyTrack() {
  return { percent: null, fill: 0, tick: null, level: "ok", source: "", text: "—", expired: true };
}

function formatDualPart(label, track) {
  if (!track || track.percent == null) return `${label} —`;
  return `${label} ${track.text}${track.source ? ` (${track.source})` : ""}`;
}

function formatProviderPart(label, track) {
  if (!track || track.percent == null) return `${label} —`;
  return `${label} ${track.text}`;
}

function makeCandidate(s, source) {
  const fill = Number.isFinite(s.fill) ? Math.min(1, Math.max(0, s.fill)) : 0;
  const pct = Number.isFinite(s.percent) ? s.percent : Math.round(fill * 100);
  const lv = s.level ?? level(pct);
  const left = s.left || "";
  const text = left ? `${pct}% · ${left}` : `${pct}%`;
  return {
    percent: pct,
    fill,
    tick: s.tick ?? null,
    level: lv,
    source,
    text,
    expired: false,
  };
}

function pickHigher(cur, candidate) {
  if (!cur || candidate.percent > cur.percent || (candidate.percent === cur.percent && candidate.fill > cur.fill)) {
    return candidate;
  }
  return cur;
}

function formatShortPct(track) {
  return !track || track.percent == null ? "—" : `${track.percent}%`;
}

function sortProviderIds(ids) {
  const order = PROVIDERS.map((p) => p.id);
  return [...ids].sort((a, b) => {
    const ia = order.indexOf(a);
    const ib = order.indexOf(b);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return 0;
  });
}

// Per-machine dual-bar rows for the left sidebar, keeping Local first and connected
// visible remotes in bar.machines order so machines never mask each other.
export function machineDualBarGroups(bar, _now) {
  const out = [];
  for (const m of bar?.machines ?? []) {
    const id = m.id ?? null;
    const key = id ? String(id) : "local";
    const label = m.label || (m.remote ? (id ?? "Remote") : "Local");
    const remote = Boolean(m.remote);
    const byId = new Map();
    for (const g of m.groups ?? []) {
      const pid = g.providerId;
      if (!pid) continue;
      let entry = byId.get(pid);
      if (!entry) {
        entry = {
          providerId: pid,
          name: g.name || pid,
          icon: g.icon,
          dim: Boolean(g.dim),
          fiveHour: null,
          sevenDay: null,
          fallback: null,
        };
        byId.set(pid, entry);
      } else if (!g.dim) {
        entry.dim = false;
      }
      const source = [label, entry.name].filter(Boolean).join(" · ");
      for (const s of g.segments ?? []) {
        if (!s || s.expired === true) continue;
        const candidate = makeCandidate(s, source);
        const bucket = classifyWindow(s);
        if (bucket === "fiveHour") entry.fiveHour = pickHigher(entry.fiveHour, candidate);
        else if (bucket === "sevenDay") entry.sevenDay = pickHigher(entry.sevenDay, candidate);
        else entry.fallback = pickHigher(entry.fallback, candidate);
      }
    }
    const groups = sortProviderIds(byId.keys()).map((pid) => {
      const entry = byId.get(pid);
      const fh = entry.fiveHour ?? (!entry.sevenDay && entry.fallback ? entry.fallback : emptyTrack());
      const sd = entry.sevenDay ?? emptyTrack();
      const tooltip = `${label} · ${entry.name} · 5h ${formatShortPct(fh)} · 7d ${formatShortPct(sd)}`;
      return {
        providerId: entry.providerId,
        name: entry.name,
        icon: entry.icon,
        dim: entry.dim,
        fiveHour: fh,
        sevenDay: sd,
        tooltip,
      };
    });
    if (groups.length === 0 && !m.spend) continue;
    const dim = groups.length > 0 && groups.every((g) => g.dim);
    const summaryParts = groups.map((g) => `${g.name} ${formatShortPct(g.fiveHour)}/${formatShortPct(g.sevenDay)}`);
    const tooltip = summaryParts.length > 0
      ? `${label} · ${summaryParts.join(" · ")}`
      : `${label} · Today's API spend`;
    out.push({
      id,
      key,
      label,
      remote,
      dim,
      tooltip,
      groups,
      spend: m.spend ?? null,
    });
  }
  return out;
}

// Collapse all visible machines per provider into separate 5h + 7d dual-bar groups,
// preserving PROVIDERS order (claude, codex, agy) followed by any custom providers.
export function dualBarGroups(bar, _now) {
  const byId = new Map();
  for (const m of bar?.machines ?? []) {
    const machineLabel = m.label || (m.remote ? (m.id ?? "Remote") : "Local");
    for (const g of m.groups ?? []) {
      const id = g.providerId;
      if (!id) continue;
      let entry = byId.get(id);
      if (!entry) {
        entry = {
          providerId: id,
          name: g.name || id,
          icon: g.icon,
          dim: true,
          fiveHour: null,
          sevenDay: null,
        };
        byId.set(id, entry);
      }
      if (!g.dim) entry.dim = false;
      const source = [machineLabel, entry.name].filter(Boolean).join(" · ");
      for (const s of g.segments ?? []) {
        if (!s || s.expired === true) continue;
        const bucket = classifyWindow(s);
        if (!bucket) continue;
        const candidate = makeCandidate(s, source);
        if (bucket === "fiveHour") entry.fiveHour = pickHigher(entry.fiveHour, candidate);
        else entry.sevenDay = pickHigher(entry.sevenDay, candidate);
      }
    }
  }
  const sortedIds = sortProviderIds(byId.keys());
  return sortedIds.map((id) => {
    const entry = byId.get(id);
    const fh = entry.fiveHour ?? emptyTrack();
    const sd = entry.sevenDay ?? emptyTrack();
    const empty = fh.percent == null && sd.percent == null;
    const tooltip = empty
      ? `${entry.name} · No data`
      : `${entry.name} · ${formatProviderPart("5h", fh)} · ${formatProviderPart("7d", sd)}`;
    return {
      providerId: entry.providerId,
      name: entry.name,
      icon: entry.icon,
      dim: entry.dim,
      fiveHour: fh,
      sevenDay: sd,
      tooltip,
    };
  });
}

// Collapse all visible machines & providers into two tracks: highest 5h usage and highest 7d usage.
export function dualBarModel(bar, now) {
  let fiveHour = null;
  let sevenDay = null;
  for (const g of dualBarGroups(bar, now)) {
    if (g.fiveHour && g.fiveHour.percent != null) fiveHour = pickHigher(fiveHour, g.fiveHour);
    if (g.sevenDay && g.sevenDay.percent != null) sevenDay = pickHigher(sevenDay, g.sevenDay);
  }
  const fh = fiveHour ?? emptyTrack();
  const sd = sevenDay ?? emptyTrack();
  const empty = fh.percent == null && sd.percent == null;
  const tooltip = empty
    ? "Usage · No data"
    : `Usage · ${formatDualPart("5h", fh)} · ${formatDualPart("7d", sd)}`;
  return { empty, fiveHour: fh, sevenDay: sd, tooltip };
}
