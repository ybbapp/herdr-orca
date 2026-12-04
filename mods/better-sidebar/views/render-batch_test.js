import { renderBatch } from "./render-batch.js";

Deno.test("views share a read within one turn, but not across turns", async () => {
  let reads = 0;
  const get = renderBatch(() => ++reads);
  if (get("spaces") !== 1 || get("agents") !== 1 || get("footer") !== 1) throw new Error("Views did not share their read");
  await Promise.resolve();
  if (get("agents") !== 2) throw new Error("A newer turn reused stale state");
});

Deno.test("a repeated view can start a new render before the cleanup runs", async () => {
  let reads = 0;
  const get = renderBatch(() => ++reads);
  if (get("spaces") !== 1 || get("spaces") !== 2 || get("agents") !== 2) throw new Error("Repeated view did not refresh the snapshot");
  await Promise.resolve();
  if (get("agents") !== 3) throw new Error("The latest read must also be cleared");
});
