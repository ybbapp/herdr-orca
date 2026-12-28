export const RAIL_WIDTH = 76;
export const expandedWidth = px => Number.isFinite(px) ? Math.max(200, Math.min(480, Math.round(px))) : 268;
export const dragWidth = (drag, event, zoom) =>
  Math.max(RAIL_WIDTH, Math.min(480, Math.round(drag.start + (event.position.x - drag.x) / zoom)));
export function releaseWidth(px, start, saved) {
  const opening = start === RAIL_WIDTH;
  if (px < (opening ? 118 : 160)) return RAIL_WIDTH;
  const target = expandedWidth(saved);
  if ((opening && px < 200) || (px !== start && Math.abs(px - target) <= 10)) return target;
  return expandedWidth(px);
}
export const progress = (px, from, to) => Math.max(0, Math.min(1, (px - from) / (to - from)));
export const tween = (start, end, ms) => Math.round(end + (start - end) * (1 - progress(ms, 0, 160)) ** 3);

// The last full row at 180px fits three pins. Move each to its own row.
export function pinPosition(i, width) {
  // Separate vertically before closing the horizontal gaps to avoid overlaps.
  const across = progress(width, RAIL_WIDTH, 142);
  const down = progress(width, 142, 180);
  return {
    x: (width - 40) / 2 * (1 - across) + (6 + i % 3 * 44) * across,
    y: 5 + 44 * (i * (1 - down) + Math.floor(i / 3) * down),
  };
}
