export function clampOffset(offset, height, viewport) {
  return Math.max(0, Math.min(offset, height - viewport));
}

export function rowWindow(rows, viewport, requestedOffset, overscan = 64) {
  const height = rows.reduce((sum, row) => sum + row.height, 0);
  const offset = clampOffset(requestedOffset, height, viewport);
  const from = Math.max(0, offset - overscan);
  const to = offset + viewport + overscan;
  let start = 0;
  let top = 0;
  while (start < rows.length && top + rows[start].height <= from) top += rows[start++].height;
  let end = start;
  let bottom = top;
  while (end < rows.length && bottom < to) bottom += rows[end++].height;
  return { start, end, top, height, offset };
}

export function thumbGeometry(offset, height, viewport) {
  if (!(height > viewport && viewport > 0)) return null;
  const size = Math.min(viewport, Math.max(18, viewport * viewport / height));
  const travel = viewport - size;
  const scale = travel > 0 ? (height - viewport) / travel : 0;
  return { size, top: scale ? offset / scale : 0, scale };
}
