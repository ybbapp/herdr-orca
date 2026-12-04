export function agentTrees(terminals) {
  const children = new Map();
  for (const terminal of terminals) {
    if (terminal.state !== "live") continue;
    if (!children.has(terminal.parent)) children.set(terminal.parent, []);
    children.get(terminal.parent).push(terminal);
  }
  const walk = (address, lead) => {
    const kids = children.get(address) ?? [];
    return kids.flatMap((child, index) => {
      const last = index === kids.length - 1;
      return [
        { t: child, lines: [...lead, last ? "└" : "├"] },
        ...walk(child.address, [...lead, last ? "" : "│"]),
      ];
    });
  };
  const trees = new Map();
  return (address) => {
    if (!trees.has(address)) trees.set(address, walk(address, []));
    return trees.get(address);
  };
}
