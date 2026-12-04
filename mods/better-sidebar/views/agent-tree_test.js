import { agentTrees } from "./agent-tree.js";

Deno.test("indexed subtree preserves display order and connector lines", () => {
  const tree = agentTrees([
    { address: "first", parent: "root", state: "live" },
    { address: "ignored", parent: "root", state: "exited" },
    { address: "last", parent: "root", state: "live" },
    { address: "grandchild", parent: "first", state: "live" },
  ]);
  const rows = tree("root");
  const actual = JSON.stringify(rows.map(({ t, lines }) => [t.address, lines]));
  const expected = JSON.stringify([["first", ["├"]], ["grandchild", ["│", "└"]], ["last", ["└"]]]);
  if (actual !== expected || tree("root") !== rows || tree("missing").length) throw new Error(`Bad tree: ${actual}`);
});
