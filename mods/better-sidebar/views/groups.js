// Your folders: named sections in the spaces list holding the projects and spaces you file there.
// Each machine keeps its own list in ~/.config/herdr-app/data/folders.json (views/folders.js);
// the popups here (props.view "groups") name, color, fill and delete them.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, theme, closeOverlay, openOverlay } from "herdr";
import { TEXT, SIZE, RADIUS, Icon } from "./ui.js";
import { Spaces } from "./spaces.js";
import {
  changeGroups,
  childrenOf,
  deleteGroup,
  fileUnder,
  folderDepth,
  foldOthers,
  groupsOn,
  isFolded,
  newGroupWith,
  readGroups,
  setFold,
  toggleFold,
  unitMachineOf,
  GROUP_COLORS,
  groupTint,
} from "./folders.js";

// { groups: [{ id, name, color, home }], projects: { <unit key>: <group id> }, folds: { "<machine>|<id>": bool } }
// A unit key is a repo's `[machine, git common dir]`, or `space:<id>` for a space outside any repo.
export { deleteGroup, fileUnder, foldOthers, groupsOn, isFolded, newGroupWith, readGroups, setFold, toggleFold, unitMachineOf };
export { GROUP_COLORS, groupTint };

const popup = (mode, extra, height = 220) =>
  openOverlay({ mod: "better-sidebar", kind: "popup", width: 260, height, props: { view: "groups", mode, ...extra } });

// Names a new folder (made on machine `home`), or renames `group`.
export const openNameDialog = (group = null, home = null, parent = null) =>
  openOverlay({ mod: "better-sidebar", kind: "dialog", width: 380, height: 150, props: { view: "groups", mode: "name", group, home, parent } });
export const newFolderButton = ({ id, machine, parent }) => ({ id, icon: "folder-plus",
  label: parent ? "New subfolder" : "New folder",
  onClick: () => openNameDialog(null, machine ?? null, parent ?? null) });
// `projects`: [{ key, name }] on the folder's machine, as the spaces list knows them now.
export const openProjectPicker = (group, projects) =>
  popup("projects", { group, projects }, Math.min(420, 70 + projects.length * SIZE.menu));
// `machine` and `shown`: the machine section it was opened in and the folders shown there.
export const openGroupMenu = (group, projects, machine = null, shown = []) =>
  popup("menu", { group, projects, machine, shown }, 320);
// "Move to folder" for one unit; my-menu opens it from a space's menu too. Only folders on
// the unit's own machine are choices, so the height counts those and not every folder.
export const openMoveMenu = (key, name, machine = null) =>
  popup("move", { key, name, machine }, Math.min(460, 112 + (groupsOn(readGroups(), machine ?? null).length + 1) * SIZE.menu));

// "Move to folder" for a folder: only its own machine can hold the new parent, and the
// folder itself and everything below it are not choices.
export const openReparentMenu = (key, name, machine = null) =>
  popup("reparent", { key, name, machine }, Math.min(460, 112 + (groupsOn(readGroups(), machine ?? null).length + 1) * SIZE.menu));

// The folder id of self or an ancestor, for hiding a folder and its descendants.
function underFolder(s, id, folder) {
  const seen = new Set();
  for (let at = id; at && !seen.has(at);) {
    if (at === folder) return true;
    seen.add(at);
    at = s.groups.find((g) => g.id === at)?.parent ?? null;
  }
  return false;
}

// One machine's folders in tree order, with the indentation their folderDepth gives.
function folderRows(s, m, except = null) {
  const groups = groupsOn(s, m);
  const out = [];
  const shown = new Set();
  const visit = (g) => {
    if (shown.has(g.id) || (except && underFolder(s, g.id, except))) return;
    shown.add(g.id);
    out.push({ group: g, depth: folderDepth(s, g.id) });
    for (const child of childrenOf(s, m, g.id)) visit(child);
  };
  for (const g of groups) if (folderDepth(s, g.id) === 0) visit(g);
  for (const g of groups) visit(g);
  return out;
}

// Changing a folder's parent writes only the file of the machine that owns the folder.
export function setParent(id, parent) {
  const s = readGroups();
  const folder = s.groups.find((g) => g.id === id);
  if (!folder) return;
  const home = folder.home ?? null;
  const target = s.groups.find((g) => g.id === parent);
  if (parent && ((target?.home ?? null) !== home || underFolder(s, parent, id))) return;
  changeGroups((st) => {
    const g = st.groups.find((x) => x.id === id && (x.home ?? null) === home);
    if (g) g.parent = parent ?? null;
  }, [home]);
}

// Where a dragged folder lands: before another sibling, or inside a folder as its last child.
// The move is written to the dragged folder's own machine, where the groups array is its order.
// folders.js's optional helper: moveGroup(id, m, beforeId) moves the folder within machine
// m's array (beforeId null = last among its siblings). It must keep the folder and its tree.
function placeFolder(id, parent, beforeId = null) {
  const s = readGroups();
  const folder = s.groups.find((g) => g.id === id);
  if (!folder) return false;
  const home = folder.home ?? null;
  const parentId = parent ?? null;
  const target = parentId ? s.groups.find((g) => g.id === parentId) : null;
  if (parentId && (!target || (target.home ?? null) !== home || underFolder(s, parentId, id))) return false;
  const before = beforeId ? s.groups.find((g) => g.id === beforeId) : null;
  if (beforeId && (!before || (before.home ?? null) !== home || before.id === id)) return false;

  changeGroups((st) => {
    const at = st.groups.findIndex((g) => g.id === id && (g.home ?? null) === home);
    if (at < 0) return;
    const [moved] = st.groups.splice(at, 1);
    moved.parent = parentId;
    let to = beforeId ? st.groups.findIndex((g) => g.id === beforeId && (g.home ?? null) === home) : -1;
    if (to < 0) {
      // Last among this parent's children, not merely the end of the whole machine's list.
      to = st.groups.length;
      for (let i = st.groups.length - 1; i >= 0; i -= 1) {
        const g = st.groups[i];
        if ((g.home ?? null) === home && (g.parent ?? null) === parentId) { to = i + 1; break; }
      }
    }
    st.groups.splice(to, 0, moved);
  }, [home]);
  return true;
}

// Reorder a folder among its siblings. It keeps its parent; only the groups array moves.
export const moveGroup = (id, beforeId = null) => {
  const s = readGroups();
  const folder = s.groups.find((g) => g.id === id);
  const before = beforeId ? s.groups.find((g) => g.id === beforeId) : null;
  if (!folder || (beforeId && (!before || (before.home ?? null) !== (folder.home ?? null)))) return false;
  if (before && (before.parent ?? null) !== (folder.parent ?? null)) return false;
  return placeFolder(id, folder.parent ?? null, beforeId);
};

// Move a folder inside another folder on the same machine. A folder never becomes its own
// child, nor a child of one below it.
export const moveGroupInto = (id, parent) => {
  const folder = readGroups().groups.find((g) => g.id === id);
  if (!folder || !parent || parent === id) return false;
  return placeFolder(id, parent, null);
};

// Folder drag state. The folder list is drawn by spaces.js; this object is the one place
// that knows what a folder drag means, while the storage writes above stay in folders.js.
const folderDrag = { id: null, from: null, active: false, over: null };

const clearFolderDrag = () => {
  folderDrag.id = null;
  folderDrag.from = null;
  folderDrag.active = false;
  folderDrag.over = null;
};

// The same rectangle test a hit target would do, against the header's own bounds.
const insideHeader = (bounds, position) =>
  Boolean(bounds && position &&
    position.x >= bounds.x && position.x <= bounds.x + bounds.width &&
    position.y >= bounds.y && position.y <= bounds.y + bounds.height);

function overFolder(id, localY, height) {
  const s = readGroups();
  const source = s.groups.find((g) => g.id === folderDrag.id);
  const target = s.groups.find((g) => g.id === id);
  if (!source || !target || target.id === source.id) return null;
  if ((target.home ?? null) !== (source.home ?? null)) {
    return { id: target.id, blocked: true, before: false, into: false };
  }
  // Top of a sibling header reorders; the rest of a header is the re-parent target.
  const siblings = groupsOn(s, target.home ?? null)
    .filter((g) => (g.parent ?? null) === (target.parent ?? null));
  const sibling = (target.parent ?? null) === (source.parent ?? null);
  const from = siblings.findIndex((g) => g.id === source.id);
  const to = siblings.findIndex((g) => g.id === target.id);
  const before = sibling && localY < Math.min(15, (height ?? 30) * 0.45);
  if (before) return { id: target.id, blocked: false, before: true, after: from >= 0 && to >= 0 && from < to, into: false };
  if (underFolder(s, target.id, source.id)) return null;
  return { id: target.id, blocked: false, before: false, after: false, into: true };
}

// A press on a folder header arms a drag; movement past a few pixels turns it on, so a click
// still folds the folder and a right-click still opens its menu.
export function folderHeaderDown(id, position) {
  const folder = readGroups().groups.find((g) => g.id === id);
  clearFolderDrag();
  if (!folder) return;
  folderDrag.id = folder.id;
  folderDrag.from = position ?? null;
}

export function folderHeaderMove(id, event, cx) {
  if (!folderDrag.id) return;
  if (event.pressed_button && event.pressed_button !== "left") {
    clearFolderDrag();
    cx.notify();
    return;
  }
  const from = folderDrag.from;
  if (!folderDrag.active && from && event.position) {
    const moved = Math.abs(event.position.x - from.x) + Math.abs(event.position.y - from.y);
    if (moved < 4) return;
    folderDrag.active = true;
  }
  if (!folderDrag.active) return;
  const next = insideHeader(event.bounds, event.position)
    ? overFolder(id, event.local_position?.y ?? 0, event.bounds?.height)
    : (folderDrag.over?.id === id ? null : folderDrag.over);
  if (JSON.stringify(next) === JSON.stringify(folderDrag.over)) return;
  folderDrag.over = next;
  cx.notify();
}

export function folderHeaderUp(id, cx) {
  if (folderDrag.id !== id) return false;
  const source = folderDrag.id;
  const over = folderDrag.active ? folderDrag.over : null;
  clearFolderDrag();
  let changed = false;
  if (over && !over.blocked) {
    if (over.before) {
      // Dropping down the list lands after the target; dropping up lands before it.
      let beforeId = over.id;
      if (over.after) {
        const s = readGroups();
        const target = s.groups.find((g) => g.id === over.id);
        const siblings = groupsOn(s, target?.home ?? null)
          .filter((g) => (g.parent ?? null) === (target?.parent ?? null));
        const at = siblings.findIndex((g) => g.id === over.id);
        beforeId = siblings[at + 1]?.id ?? null;
      }
      changed = moveGroup(source, beforeId);
    } else changed = moveGroupInto(source, over.id);
  }
  cx?.notify?.();
  return changed;
}

// What a header paints while a folder drag is over it: a line for a reorder, a light fill
// for a re-parent, and a refusal colour across machines.
export const folderDropMark = (id) => {
  if (folderDrag.over?.id !== id) return null;
  if (folderDrag.over.blocked) return "blocked";
  return folderDrag.over.into ? "into" : folderDrag.over.after ? "after" : "before";
};

// Add folder dragging to a header drawn by spaces.js. Top zone: reorder among siblings;
// body: drop inside this folder. Calls are no-ops until spaces.js opts in by importing this
// function; the drop rules themselves stay here.
export function decorateFolderHeader(header, group, m, t, cx) {
  if (!header || typeof header.on_mouse_down !== "function") return header;
  const mark = folderDropMark(group.id);
  if (mark === "before") header.border_t_2().border_color(t.accent);
  else if (mark === "after") header.border_b_2().border_color(t.accent);
  else if (mark === "into") header.border_1().border_color(t.accent).bg(t.accent + "1f");
  else if (mark === "blocked") header.border_1().border_color(t.ansi1).bg(t.ansi1 + "1a");
  // The source header observes the whole window, so a drag keeps following once it leaves.
  return header
    .on_mouse_down("left", (e) => folderHeaderDown(group.id, e.position))
    .on_window_mouse_move((e, cx) => folderHeaderMove(group.id, e, cx))
    .on_window_mouse_up("left", (_e, cx) => folderHeaderUp(group.id, cx));
}

// Temporary bridge while only views/groups.js may change. Called when the sidebar's Spaces
// class is made; a direct decorateFolderHeader(header, group, m, t) in its groupHeader
// replaces this one-liner without changing any rule above.
export function installFolderDrag(Spaces, cx) {
  if (typeof Spaces !== "function" || !Spaces.prototype || Spaces.prototype.__folderDrag) return;
  if (typeof Spaces.prototype.groupHeader !== "function") return;
  const original = Spaces.prototype.groupHeader;
  Spaces.prototype.groupHeader = function (group, m, ids, folded, t) {
    return decorateFolderHeader(original.call(this, group, m, ids, folded, t), group, m, t);
  };
  Spaces.prototype.__folderDrag = true;
  cx?.notify?.();
}

// Temporary module bridge: spaces.js imports this file already. A microtask waits until
// Spaces itself has been declared, then the one wrapper above makes folder headers draggable.
// Remove this line once spaces.js calls decorateFolderHeader(header, group, m, t) directly.
Promise.resolve().then(() => installFolderDrag(Spaces));

export class Groups {
  init(_props, cx) {
    const p = props();
    this.handle = cx.focus_handle();
    if (p.mode !== "name") return;
    const current = readGroups().groups.find((g) => g.id === p.group)?.name ?? "";
    this.input = InputState.new({ value: current, placeholder: "Folder name" });
    if (current) this.input.set_selected_range({ start: 0, end: current.length });
    this.input.on("submit", () => this.saveName());
    this.input.focus();
    cx.timer.after(300, () => this.input.focus());
  }

  close() {
    closeOverlay(props().overlay);
  }

  saveName() {
    const name = this.input.value().trim();
    const { group, home, parent } = props();
    if (name) {
      const found = readGroups().groups.find((x) => x.id === group);
      if (found) {
        changeGroups((s) => {
          const g = s.groups.find((x) => x.id === group);
          if (g) g.name = name;
        }, [found.home ?? null]);
      } else {
        newGroupWith(null, home ?? null, name, home ?? null, parent ?? null);
      }
    }
    this.close();
  }

  render() {
    const mode = props().mode;
    const body = mode === "name" ? this.nameView() : mode === "projects" ? this.projectsView()
      : mode === "move" ? this.moveView() : mode === "reparent" ? this.reparentView() : this.menuView();
    return body.id("groups-popup").track_focus(this.handle).on_key_down((e, cx) => {
      if (e.key === "escape") { cx.stop_propagation(); this.close(); }
    });
  }

  nameView() {
    const t = theme();
    const renaming = Boolean(readGroups().groups.find((g) => g.id === props().group));
    const button = (id, text, primary, action) => h_flex().id(id).h(30).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover((s) => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().w_full().p(18).gap(14).bg(t.popover).text_color(t.foreground)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().child(renaming ? "Rename folder" : "New folder"))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(Input.new(this.input).h(34).px(10).rounded(8).border_1().border_color(t.accent).bg(t.background).text_size(12.8))
      .child(h_flex().gap(8).justify_end()
        .child(button("group-cancel", "Cancel", false, () => this.close()))
        .child(button("group-save", renaming ? "Save" : "Create", true, () => this.saveName())));
  }

  item(id, icon, label, action, { danger = false, dot = null, check = false, note = null, indent = 0 } = {}) {
    const t = theme();
    return h_flex().id(id).h(SIZE.menu).flex_none().px(8 + indent * 14).gap(9).items_center()
      .rounded(RADIUS.row).cursor_pointer().text_size(TEXT.menu).text_color(danger ? t.ansi1 : t.foreground)
      .hover((s) => s.bg(t.hover)).on_click(() => { this.close(); action(); })
      .child(div().w(14).flex_none().flex().items_center().justify_center()
        .when(Boolean(dot), (el) => el.child(div().size(9).rounded(5).bg(dot)))
        .when(!dot && Boolean(icon), (el) => el.child(Icon(icon, 14).text_color(danger ? t.ansi1 : t.muted))))
      .child(div().flex_1().min_w(0).truncate().child(label))
      .when(Boolean(note), (el) => el.child(div().flex_none().text_size(TEXT.caption).text_color(t.dim).child(note)))
      .when(check, (el) => el.child(Icon("check", 14).text_color(t.accent)));
  }

  // Click a project to put it in this folder, or take it back out.
  projectsView() {
    const t = theme();
    const { group, projects } = props();
    const s = readGroups();
    // Membership is stored in the folder's own machine's file, so writes go there too.
    const home = s.groups.find((g) => g.id === group)?.home ?? null;
    const name = (id) => s.groups.find((g) => g.id === id)?.name;
    return v_flex().w_full().p(5).gap(1).bg(t.popover).text_color(t.foreground)
      .child(div().px(8).pt(6).pb(4).text_size(TEXT.caption).font_medium().text_color(t.dim)
        .child(`In ${name(group) ?? "folder"}`))
      .when(!projects.length, (el) => el.child(div().px(8).py(6).text_size(TEXT.small).text_color(t.dim).child("Open a space first.")))
      .children(projects.map((pr, i) => {
        const owner = s.projects[pr.key];
        const mine = owner === group;
        const elsewhere = owner && !mine ? name(owner) : null;
        return h_flex().id(`group-project-${i}`).h(SIZE.menu).flex_none().px(8).gap(9).items_center()
          .rounded(RADIUS.row).cursor_pointer().text_size(TEXT.menu).hover((st) => st.bg(t.hover))
          .on_click((_e, cx) => {
            fileUnder(pr.key, mine ? null : group, home);
            cx.notify();
          })
          .child(div().w(14).flex_none().child(mine ? Icon("check", 14) : div()))
          .child(div().flex_1().min_w(0).truncate().child(pr.name))
          .when(Boolean(elsewhere), (el) => el.child(div().text_size(TEXT.caption).text_color(t.dim).child(`in ${elsewhere}`)));
      }));
  }

  // Every folder on the unit's machine, the unit's own checked.
  moveView() {
    const t = theme();
    const { key, name, machine } = props();
    const s = readGroups();
    const owner = s.projects[key];
    return v_flex().w_full().p(5).gap(1).bg(t.popover).text_color(t.foreground)
      .child(div().px(8).pt(6).pb(3).text_size(TEXT.caption).font_medium().text_color(t.dim).truncate().child(`Move ${name ?? "space"} to`))
      .children(groupsOn(s, machine ?? null).map((g) => this.item(`move-${g.id}`, null, g.name, () => fileUnder(key, g.id, machine ?? null), {
        dot: (g.color && t[g.color]) || t.dim, check: owner === g.id })))
      .child(this.item("move-new", "folder-plus", "New folder with it", () => openNameDialog(newGroupWith(key, machine ?? null, "New folder", machine ?? null), machine ?? null)))
      .when(Boolean(owner), (el) => el
        .child(div().h(1).mx(4).my(2).bg(t.border))
        .child(this.item("move-out", "pin-off", "Take out of folder", () => fileUnder(key, null, machine ?? null))));
  }

  // Every folder on the folder's machine as a tree; top level is always a choice.
  reparentView() {
    const t = theme();
    const { key, name, machine } = props();
    const s = readGroups();
    const folder = s.groups.find((g) => g.id === key);
    const current = folder?.parent ?? null;
    const rows = folderRows(s, machine ?? null, key);
    return v_flex().w_full().p(5).gap(1).bg(t.popover).text_color(t.foreground)
      .child(div().px(8).pt(6).pb(3).text_size(TEXT.caption).font_medium().text_color(t.dim).truncate().child(`Move ${name ?? "folder"} to`))
      .child(this.item("reparent-none", "folder", "No folder (top level)", () => setParent(key, null), { check: current === null }))
      .when(rows.length > 0, (el) => el.child(div().h(1).mx(4).my(2).bg(t.border)))
      .children(rows.map(({ group: g, depth }) => this.item(`reparent-${g.id}`, null, g.name, () => setParent(key, g.id), {
        dot: (g.color && t[g.color]) || t.dim, check: current === g.id, indent: depth })));
  }

  menuView() {
    const t = theme();
    const { group, projects, machine, shown } = props();
    const s = readGroups();
    const current = s.groups.find((g) => g.id === group)?.color ?? null;
    const folder = s.groups.find((x) => x.id === group);
    const setColor = (color) => changeGroups((st) => {
      const g = st.groups.find((x) => x.id === group);
      if (g) g.color = color;
    }, [folder?.home ?? null]);
    const swatch = (color) => div().id(`group-color-${color ?? "none"}`).size(20).flex_none().rounded(10).cursor_pointer()
      .border_2().border_color(current === color ? t.foreground : "#00000000")
      .when(Boolean(color), (el) => el.bg(t[color]))
      .when(!color, (el) => el.border_1().border_color(current === null ? t.foreground : t.input).flex().items_center()
        .justify_center().text_size(10).text_color(t.dim).child("∅"))
      .tooltip(color ? "Background" : "No background")
      .on_click((_e, cx) => { setColor(color); cx.notify(); });
    return v_flex().w_full().p(5).gap(1).bg(t.popover)
      .child(h_flex().h(SIZE.menu + 6).flex_none().px(8).gap(7).items_center()
        .children([null, ...GROUP_COLORS].map(swatch)))
      .child(div().h(1).mx(4).my(2).bg(t.border))
      .child(this.item("group-rename", "settings", "Rename…", () => openNameDialog(group, folder?.home ?? null)))
      .child(this.item("group-subfolder", "folder-plus", "New subfolder…", () => openNameDialog(null, folder?.home ?? null, group)))
      .child(this.item("group-add", "plus", "Add projects…", () => openProjectPicker(group, projects)))
      .child(this.item("group-move", "folder", "Move to folder…", () => openReparentMenu(group, folder?.name, folder?.home ?? null)))
      .when(Boolean(folder?.parent), (el) => el
        .child(this.item("group-unparent", "pin-off", "Remove from parent", () => setParent(group, null))))
      .child(this.item("group-fold-others", "chevron-right", "Fold the others", () => foldOthers(group, machine ?? null, shown ?? [])))
      .child(div().h(1).mx(4).my(2).bg(t.border))
      .child(this.item("group-delete", "folder", "Delete folder", () => deleteGroup(group), { danger: true }));
  }
}
