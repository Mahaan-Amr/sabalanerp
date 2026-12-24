export function persianCalendarLayout(
  rect: { width: number; top: number; bottom: number; left: number },
  viewport: { width: number; height: number; left?: number; top?: number },
  desiredHeight: number,
) {
  const mobile = viewport.width < 640;
  const margin = mobile ? 8 : 16;
  const x = viewport.left ?? 0;
  const y = viewport.top ?? 0;
  const width = Math.max(1, Math.min(mobile ? 420 : 376, viewport.width - margin * 2));
  const maxHeight = Math.max(1, Math.min(desiredHeight, viewport.height - margin * 2));
  const bottom = y + viewport.height - margin;
  const right = x + viewport.width - margin;
  // Align the RTL edges. If neither side fits, use the larger free space first.
  const below = bottom - rect.bottom - 8;
  const above = rect.top - y - margin - 8;
  const preferredTop = below >= maxHeight || below >= above ? rect.bottom + 8 : rect.top - maxHeight - 8;
  const top = Math.max(y + margin, Math.min(preferredTop, bottom - maxHeight));
  const left = mobile ? x + (viewport.width - width) / 2
    : Math.max(x + margin, Math.min(rect.left + rect.width - width, right - width));
  return { width, maxHeight, top, left };
}
