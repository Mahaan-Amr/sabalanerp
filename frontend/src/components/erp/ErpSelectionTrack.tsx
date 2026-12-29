'use client';

import React from 'react';
import { ErpDropdownOptics } from './ErpDropdownOptics';
import { useErpGlassMaterial } from './ErpPresentation';

const optionSelector = ':scope > button:is([aria-pressed], [aria-checked], [aria-selected])';
const activeSelector = ':scope > button:is([aria-pressed=true], [aria-checked=true], [aria-selected=true])';

// Measure from the layer's anchored edge. Both it and the buttons scroll
// together, even when WebKit reports a negative scrollLeft on an RTL rail.
function measureTrack(root: HTMLDivElement, layer: HTMLElement) {
  const rtl = getComputedStyle(root).direction === 'rtl';
  const bounds = layer.getBoundingClientRect();
  const scale = root.getBoundingClientRect().width / root.offsetWidth || 1;
  const options = Array.from(root.querySelectorAll<HTMLButtonElement>(optionSelector), button => {
    const rect = button.getBoundingClientRect();
    const left = (rect.left - (rtl ? bounds.right : bounds.left)) / scale;
    return { button, left, top: (rect.top - bounds.top) / scale, width: rect.width / scale, height: rect.height / scale };
  });
  const min = Math.min(...options.map(option => option.left));
  const max = Math.max(...options.map(option => option.left + option.width));
  const top = Math.min(...options.map(option => option.top));
  const bottom = Math.max(...options.map(option => option.top + option.height));
  // Buttons on separate rows have non-overlapping vertical ranges.
  const firstRowEnd = Math.min(...options.filter(option => option.height > 0).map(option => option.top + option.height));
  const wrapped = options.some(option => option.height > 0 && option.top >= firstRowEnd);
  return { options, min, max, top, bottom, wrapped, rtl, scale };
}

export function ErpSelectionTrack({ children, className, compact, ...props }: React.ComponentPropsWithoutRef<'div'> & { compact?: boolean }) {
  const classes = [compact && 'inline-flex min-h-11 rounded-[var(--sds-radius-control)] border border-[var(--sds-border-default)] bg-[var(--sds-surface-subtle)] p-0.5', className].filter(Boolean).join(' ');
  const enabled = useErpGlassMaterial();
  const track = React.useRef<HTMLDivElement>(null);
  const lens = React.useRef<HTMLSpanElement>(null);
  const drag = React.useRef<{
    id: number; x: number; left: number; origin: number; scale: number;
    min: number; max: number; position: number; frame: number | null; active: boolean;
    y: number; top: number; minTop: number; maxTop: number; positionY: number; wrapped: boolean;
  } | null>(null);
  const dragClick = React.useRef(false);

  const update = React.useCallback(() => {
    const root = track.current;
    const indicator = lens.current;
    if (!root || !indicator || drag.current?.active) return;
    const active = root.querySelector<HTMLButtonElement>(activeSelector);
    if (!active) {
      delete root.dataset.lensReady;
      return;
    }
    const layer = indicator.parentElement;
    if (!layer) return;
    const { options, min, max, wrapped, rtl } = measureTrack(root, layer);
    root.toggleAttribute('data-wrapped', wrapped);
    const box = options.find(option => option.button === active);
    if (!box?.width || !box.height) {
      delete root.dataset.lensReady;
      return;
    }
    root.style.setProperty('--lens-rail-width', `${Math.max(root.clientWidth, rtl ? -min : max)}px`);
    root.style.setProperty('--lens-left', `${box.left + (rtl ? box.width : 0)}px`);
    root.style.setProperty('--lens-top', `${box.top}px`);
    root.style.setProperty('--lens-width', `${box.width}px`);
    root.style.setProperty('--lens-height', `${box.height}px`);
    root.dataset.lensReady = '';
  }, []);

  React.useLayoutEffect(() => {
    if (!enabled) return;
    update();
    const root = track.current;
    if (!root) return;
    const resize = new ResizeObserver(update);
    resize.observe(root);
    root.querySelectorAll(optionSelector).forEach(button => resize.observe(button));
    const observe = new MutationObserver(update);
    observe.observe(root, { subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-checked', 'aria-selected'] });
    return () => { resize.disconnect(); observe.disconnect(); };
  }, [enabled, update, children]);

  React.useEffect(() => () => {
    const frame = drag.current?.frame;
    if (frame != null) cancelAnimationFrame(frame);
    drag.current = null;
  }, [enabled]);

  const finish = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    drag.current = null;
    if (start.frame != null) cancelAnimationFrame(start.frame);
    const root = event.currentTarget;
    if (start.active) {
      root.style.setProperty('--lens-left', `${start.position}px`);
      root.style.setProperty('--lens-top', `${start.positionY}px`);
    }
    delete root.dataset.dragging;
    if (!cancelled && start.active) {
      const target = Array.from(root.querySelectorAll<HTMLButtonElement>(optionSelector)).find(button => {
        const bounds = button.getBoundingClientRect();
        return !button.disabled && event.clientX >= bounds.left && event.clientX <= bounds.right
          && event.clientY >= bounds.top && event.clientY <= bounds.bottom;
      });
      target?.click();
      dragClick.current = true;
    }
    update();
  };

  if (!enabled) return <div className={classes} {...props}>{children}</div>;

  return <div {...props} ref={track} className={`sds-glass-choice ${classes}`}
    onKeyDown={event => {
      props.onKeyDown?.(event);
      if (event.defaultPrevented) return;
      const root = event.currentTarget;
      const options = Array.from(root.querySelectorAll<HTMLButtonElement>(optionSelector)).filter(option => !option.disabled);
      const index = options.findIndex(option => option === event.target);
      if (index < 0) return;
      const direction = getComputedStyle(root).direction === 'rtl' ? -1 : 1;
      const navigation: Partial<Record<string, HTMLButtonElement>> = {
        ArrowLeft: options[(index - direction + options.length) % options.length],
        ArrowRight: options[(index + direction + options.length) % options.length],
        Home: options[0],
        End: options.at(-1),
      };
      const target = navigation[event.key];
      if (!target) return;
      event.preventDefault();
      target.focus();
      target.click();
    }}
    onPointerDown={event => {
      if (!event.isPrimary || event.button !== 0) return;
      dragClick.current = false;
      const root = event.currentTarget;
      const active = root.querySelector<HTMLButtonElement>(activeSelector);
      if (active && active.contains(event.target as Node) && !active.disabled) {
        const layer = lens.current?.parentElement;
        if (!layer) return;
        const { options, min, max, top, bottom, wrapped, rtl, scale } = measureTrack(root, layer);
        const box = options.find(option => option.button === active);
        if (!box) return;
        const { left, width } = box;
        const origin = rtl ? width : 0;
        drag.current = {
          id: event.pointerId, x: event.clientX, left, origin, scale,
          min, max: max - width,
          y: event.clientY, top: box.top, minTop: top, maxTop: bottom - box.height, positionY: box.top, wrapped,
          position: left + origin, frame: null, active: false,
        };
      }
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      const root = event.currentTarget;
      const movement = event.clientX - start.x;
      const vertical = start.wrapped ? event.clientY - start.y : 0;
      if (!start.active && Math.hypot(movement, vertical) < 6) return;
      if (!start.active) {
        start.active = true;
        root.dataset.dragging = '';
        root.setPointerCapture(event.pointerId);
      }
      const left = Math.max(start.min, Math.min(start.max, start.left + movement / start.scale));
      start.position = left + start.origin;
      start.positionY = Math.max(start.minTop, Math.min(start.maxTop, start.top + vertical / start.scale));
      if (start.frame == null) start.frame = requestAnimationFrame(() => {
        start.frame = null;
        root.style.setProperty('--lens-left', `${start.position}px`);
        root.style.setProperty('--lens-top', `${start.positionY}px`);
      });
    }}
    onPointerUp={event => finish(event, false)}
    onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => {
      // Touch releases its implicit capture on the child when the track takes over.
      if (event.target === event.currentTarget) finish(event, true);
    }}
    onPointerLeave={event => { if (!drag.current?.active) finish(event, true); }}
    onClickCapture={event => {
      if (!event.detail || !dragClick.current) return;
      dragClick.current = false;
      event.stopPropagation();
      event.preventDefault();
    }}
  >
    <span className="sds-glass-choice-layer" aria-hidden="true">
      <span ref={lens} className="sds-glass-choice-lens" aria-hidden="true"
        onTransitionRun={event => {
          if (event.propertyName === 'transform' && track.current) track.current.dataset.sliding = '';
        }}
        onTransitionEnd={event => {
          if (event.propertyName === 'transform' && track.current) delete track.current.dataset.sliding;
        }}
        onTransitionCancel={event => {
          if (event.propertyName === 'transform' && track.current) delete track.current.dataset.sliding;
        }}
      />
    </span>
    <span className="sds-glass-choice-layer sds-glass-choice-front" aria-hidden="true">
      <span className="sds-glass-choice-optics" aria-hidden="true"><ErpDropdownOptics /></span>
    </span>
    {children}
  </div>;
}
