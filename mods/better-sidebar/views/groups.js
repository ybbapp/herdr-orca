// Your folders: named sections in the spaces list holding the projects and spaces you file there.
// Each machine keeps its own list in ~/.config/herdr-app/data/folders.json (views/folders.js);
// the popups here (props.view "groups") name, color, fill and delete them.
import { div } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, theme, closeOverlay, openOverlay } from "herdr";
import { TEXT, SIZE, RADIUS, Icon } from "./ui.js";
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
