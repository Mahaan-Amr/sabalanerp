'use client';

import React from 'react';
import { ErpDropdownOptics } from './ErpDropdownOptics';
import { useErpGlassMaterial } from './ErpPresentation';

const optionSelector = ':scope > button:is([aria-pressed], [aria-checked], [aria-selected])';
const activeSelector = ':scope > button:is([aria-pressed=true], [aria-checked=true], [aria-selected=true])';

function setLensLeft(root: HTMLDivElement, left: number, width: number) {
  const rtl = getComputedStyle(root).direction === 'rtl';
  const position = rtl ? left + width - root.clientWidth : left;
  root.style.setProperty('--lens-left', `${position}px`);
}

export function ErpSelectionTrack({ children, className, compact, ...props }: React.ComponentPropsWithoutRef<'div'> & { compact?: boolean }) {
  const classes = [compact && 'inline-flex min-h-11 rounded-[var(--sds-radius-control)] border border-[var(--sds-border-default)] bg-[var(--sds-surface-subtle)] p-0.5', className].filter(Boolean).join(' ');
  const enabled = useErpGlassMaterial();
  const track = React.useRef<HTMLDivElement>(null);
  const lens = React.useRef<HTMLSpanElement>(null);
  const drag = React.useRef<{ id: number; x: number; left: number; active: boolean } | null>(null);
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
    setLensLeft(root, active.offsetLeft, active.offsetWidth);
    root.style.setProperty('--lens-top', `${active.offsetTop}px`);
    root.style.setProperty('--lens-width', `${active.offsetWidth}px`);
    root.style.setProperty('--lens-height', `${active.offsetHeight}px`);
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

  const finish = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const start = drag.current;
    if (!start || start.id !== event.pointerId) return;
    drag.current = null;
    const root = event.currentTarget;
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
        drag.current = { id: event.pointerId, x: event.clientX, left: active.offsetLeft, active: false };
      }
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (!start || start.id !== event.pointerId) return;
      const root = event.currentTarget;
      const movement = event.clientX - start.x;
      if (!start.active && Math.abs(movement) < 6) return;
      if (!start.active) {
        start.active = true;
        root.dataset.dragging = '';
        root.setPointerCapture(event.pointerId);
      }
      const indicator = lens.current;
      if (!indicator) return;
      const scale = root.getBoundingClientRect().width / root.offsetWidth || 1;
      const options = Array.from(root.querySelectorAll<HTMLButtonElement>(optionSelector));
      const minLeft = Math.min(...options.map(option => option.offsetLeft));
      const maxRight = Math.max(...options.map(option => option.offsetLeft + option.offsetWidth));
      const width = indicator.offsetWidth;
      const left = Math.max(minLeft, Math.min(maxRight - width, start.left + movement / scale));
      setLensLeft(root, left, width);
    }}
    onPointerUp={event => finish(event, false)}
    onPointerCancel={event => finish(event, true)}
    onLostPointerCapture={event => finish(event, true)}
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
