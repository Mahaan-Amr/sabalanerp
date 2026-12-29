// Measure the root scale independently of the overlay. Its offsetWidth rounds
// to whole pixels and would feed rounding errors back into ResizeObserver.
export function readOverlayZoom() {
  return [document.documentElement, document.body].reduce((total, element) => {
    const value = Number.parseFloat(getComputedStyle(element).getPropertyValue('zoom'));
    return total * (Number.isFinite(value) && value > 0 ? value : 1);
  }, 1);
}
