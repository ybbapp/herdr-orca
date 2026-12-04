import { clampOffset, rowWindow, thumbGeometry } from "./row-window.js";

function equal(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("window includes intersecting rows with variable heights and overscan", () => {
  const rows = [30, 34, 26, 30, 26].map((height) => ({ height }));
  equal(rowWindow(rows, 26, 64, 0), { start: 2, end: 3, top: 64, height: 146, offset: 64 });
  equal(rowWindow(rows, 26, 64, 4), { start: 1, end: 4, top: 30, height: 146, offset: 64 });
});

Deno.test("narrowed and empty lists clamp the old position", () => {
  equal(rowWindow([{ height: 30 }], 20, 1000, 0), { start: 0, end: 1, top: 0, height: 30, offset: 10 });
  equal(rowWindow([], 20, 1000), { start: 0, end: 0, top: 0, height: 0, offset: 0 });
  equal(clampOffset(-5, 400, 100), 0);
});

Deno.test("thumb stays aligned with both ends of the page", () => {
  equal(thumbGeometry(0, 100, 100), null);
  equal(thumbGeometry(0, 400, 100), { size: 25, top: 0, scale: 4 });
  equal(thumbGeometry(300, 400, 100), { size: 25, top: 75, scale: 4 });
  equal(thumbGeometry(90, 100, 10), { size: 10, top: 0, scale: 0 });
});
