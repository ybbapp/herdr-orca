import { sameRenderPanes } from "./render-panes.js";

const leader = { pane: "pane", tab: "tab", terminal: "term", cwd: "/work", branch: "main",
  title: "Tests", focused: true, program: { agent: true, name: "Codex", key: "codex" } };

Deno.test("every checkout and label input invalidates the snapshot", () => {
  const changes = { pane: "other", tab: "other", terminal: null, cwd: "/other", branch: "branch",
    title: "New title", focused: false, program: null };
  for (const [field, value] of Object.entries(changes)) {
    if (sameRenderPanes([leader], [{ ...leader, [field]: value }])) throw new Error(`${field} did not invalidate`);
  }
  const adjacent = { ...leader, pane: "other" };
  if (sameRenderPanes([leader, adjacent], [adjacent, leader])) throw new Error("Pane order determines the checkout and lead");
});

Deno.test("unrelated pane updates don't redraw Spaces", () => {
  const updated = { ...leader, status: "working", scroll: { offset: 1 }, program: { ...leader.program } };
  if (!sameRenderPanes([leader], [updated])) throw new Error("Status comes from the live agent feed");
  if (sameRenderPanes(undefined, [leader])) throw new Error("The first snapshot must be stored");
});
