export function sameRenderPanes(before, after) {
  if (before?.length !== after.length) return false;
  return after.every((pane, index) => {
    const prev = before[index];
    return prev.pane === pane.pane && prev.tab === pane.tab && prev.terminal === pane.terminal
      && prev.cwd === pane.cwd && prev.branch === pane.branch && prev.title === pane.title
      && prev.focused === pane.focused && prev.program?.agent === pane.program?.agent
      && prev.program?.key === pane.program?.key && prev.program?.name === pane.program?.name;
  });
}
