'use client';

import React from 'react';
import { createPortal } from 'react-dom';
import { FaChevronDown, FaEllipsisV, FaTimes } from 'react-icons/fa';
import { ErpButton, ErpIconButton, ErpPressable, ErpSheet, useErpPresentationScope, type ErpAction } from './index';
import { useErpComplementWarnings, useErpGlassDropdowns } from './ErpPresentation';
import { ErpDropdownOptics } from './ErpDropdownOptics';
import { ErpShortcutLink } from './ErpWorkspaceLanding';

export type ErpAnchoredActionTrigger = {
  id: string;
  open: boolean;
  onOpenChange: (id: string, open: boolean) => void;
  boundary: React.RefObject<HTMLElement | null>;
};

const focusable = 'button:not([disabled]),a[href]';

/** Portaled action menu. A labeled trigger keeps the popover anchored at every width. */
export default function ErpFloatingActionMenu({ label, actions, anchor }: {
  label: string;
  actions: ErpAction[];
  anchor?: ErpAnchoredActionTrigger;
}) {
  const [localOpen, setLocalOpen] = React.useState(false);
  const open = anchor?.open ?? localOpen;
  const anchorId = anchor?.id;
  const onOpenChange = anchor?.onOpenChange;
  const boundary = anchor?.boundary;
  const [mobile, setMobile] = React.useState(false);
  const [position, setPosition] = React.useState<React.CSSProperties>({ left: 8, top: 8, maxHeight: 400 });
  const trigger = React.useRef<HTMLButtonElement>(null);
  const popup = React.useRef<HTMLDivElement>(null);
  const list = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const scope = useErpPresentationScope();
  const complementWarnings = useErpComplementWarnings();
  const glass = useErpGlassDropdowns();
  const useSheet = mobile && !glass && !anchor;

  const setOpen = React.useCallback((next: boolean) => {
    if (anchorId !== undefined && onOpenChange) onOpenChange(anchorId, next);
    else setLocalOpen(next);
  }, [anchorId, onOpenChange]);

  const close = React.useCallback((restore = true) => {
    if (restore) trigger.current?.focus({ preventScroll: true });
    setOpen(false);
  }, [setOpen]);

  React.useEffect(() => {
    if (boundary) return;
    const query = window.matchMedia('(max-width: 639px)');
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [boundary]);

  React.useLayoutEffect(() => {
    if (!open || useSheet) return;
    const place = () => {
      const anchor = trigger.current?.getBoundingClientRect();
      if (!anchor || !popup.current) return;
      const bounds = boundary?.current?.getBoundingClientRect();
      if (bounds && list.current) {
        const zoom = [document.documentElement, document.body].reduce((scale, element) =>
          scale * (Number.parseFloat(getComputedStyle(element).zoom) || 1), 1);
        const viewport = window.visualViewport;
        const viewportLeft = (viewport?.offsetLeft ?? 0) / zoom;
        const viewportTop = (viewport?.offsetTop ?? 0) / zoom;
        const viewportWidth = (viewport?.width ?? window.innerWidth) / zoom;
        const viewportHeight = (viewport?.height ?? window.innerHeight) / zoom;
        if (anchor.bottom / zoom <= viewportTop || anchor.top / zoom >= viewportTop + viewportHeight) {
          close(false);
          return;
        }
        const height = list.current.scrollHeight + popup.current.offsetHeight - list.current.clientHeight;
        const outerGap = 8;
        const aboveEdge = bounds.top / zoom - outerGap;
        const belowEdge = bounds.bottom / zoom + outerGap;
        const above = aboveEdge - viewportTop - outerGap;
        const below = viewportTop + viewportHeight - outerGap - belowEdge;
        // Keep both rows of triggers accessible when they wrap on narrow screens.
        const opensAbove = above >= Math.min(height, 180) || above >= below;
        const maxHeight = Math.max(0, Math.min(viewportHeight - 2 * outerGap, opensAbove ? above : below));
        const leftEdge = Math.max(bounds.left / zoom, viewportLeft + outerGap);
        const rightEdge = Math.min(bounds.right / zoom, viewportLeft + viewportWidth - outerGap);
        const width = Math.max(0, Math.min(360, rightEdge - leftEdge));
        const left = Math.max(leftEdge, Math.min(anchor.right / zoom - width, rightEdge - width));
        const top = opensAbove ? aboveEdge - Math.min(height, maxHeight) : belowEdge;
        setPosition(previous => previous.left === left && previous.top === top && previous.maxHeight === maxHeight && previous.width === width
          ? previous : { left, top, maxHeight, width });
        return;
      }
      const zoom = Number.parseFloat(getComputedStyle(document.documentElement).zoom) || 1;
      const height = popup.current.scrollHeight;
      const below = window.innerHeight / zoom - anchor.bottom / zoom - 16;
      const above = anchor.top / zoom - 16;
      const flip = below < height && above > below;
      const maxHeight = Math.max(44, flip ? above : below);
      const width = Math.min(240, window.innerWidth / zoom - 16);
      setPosition({
        left: Math.max(8, Math.min(glass ? anchor.right / zoom - width : anchor.left / zoom, window.innerWidth / zoom - width - 8)),
        top: flip ? Math.max(8, anchor.top / zoom - Math.min(height, maxHeight) - 8) : anchor.bottom / zoom + 8,
        maxHeight,
      });
    };
    place();
    (list.current ?? popup.current)?.querySelector<HTMLElement>(focusable)?.focus({ preventScroll: true });
    const outside = (event: PointerEvent) => {
      if (!popup.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close(false);
    };
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    const viewport = boundary ? window.visualViewport : null;
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    const observer = boundary && popup.current ? new ResizeObserver(place) : null;
    if (popup.current && observer) observer.observe(popup.current);
    if (boundary?.current && observer) observer.observe(boundary.current);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
      observer?.disconnect();
    };
  }, [open, useSheet, close, glass, boundary]);

  const content = actions.map(action => {
    const activate = () => { close(!anchor || !action.href); action.onClick?.(); };
    if (anchor && action.href && !action.variant && !action.disabled && !action.ariaDisabled) {
      return <ErpShortcutLink key={action.label} href={action.href} label={action.label} icon={action.icon} onClick={activate} />;
    }
    return <ErpButton {...action} key={action.label} variant={anchor ? action.variant ?? 'ghost' : 'ghost'}
      className="w-full justify-start border-0" onClick={activate} />;
  });
  const headingId = `${id}-heading`;
  const triggerProps = {
    'aria-haspopup': 'dialog' as const,
    'aria-expanded': open,
    'aria-controls': open ? id : undefined,
    onClick: () => setOpen(!open),
  };

  return <>
    {anchor ? <ErpPressable ref={trigger} {...triggerProps} tone={open ? 'primary' : 'neutral'}
      variant={open ? 'soft' : 'outline'} className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-2 text-start text-sm font-semibold">
      {label}
      <FaChevronDown aria-hidden="true" className={`size-3 shrink-0 ${open ? 'rotate-180' : ''}`} />
    </ErpPressable> : <button ref={trigger} type="button" aria-label={label} {...triggerProps}
      className="sds-action sds-action-outline relative inline-flex h-11 w-11 shrink-0 items-center justify-center p-0">
      <FaEllipsisV aria-hidden="true" className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2" />
    </button>}
    {open && !useSheet && createPortal(
      <div ref={popup} id={id} role="dialog" aria-label={anchor ? undefined : label}
        aria-labelledby={anchor ? headingId : undefined} dir="rtl"
        data-erp-warning-palette={complementWarnings ? 'complement' : undefined}
        data-erp-dropdown-material={glass ? 'glass' : undefined}
        data-erp-anchored-actions={anchor ? '' : undefined}
        className={`${glass ? 'enhanced-dropdown-portal ' : ''}${scope === 'workspace' ? 'sds-neumorphic-scope ' : ''}fixed z-[90] rounded-xl border p-1.5 ${anchor ? 'flex w-[22.5rem] min-w-0 flex-col overflow-hidden' : 'w-60 max-w-[calc(100vw-1rem)] overflow-y-auto'} ${glass ? '' : 'border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] shadow-[var(--sds-shadow-raised)]'}`}
        style={position} onKeyDown={event => {
          if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
          if (event.key === 'Tab') {
            const controls = Array.from(popup.current?.querySelectorAll<HTMLElement>(focusable) ?? []);
            if (!anchor || document.activeElement === controls[event.shiftKey ? 0 : controls.length - 1]) close();
          }
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault();
            const controls = Array.from((list.current ?? popup.current)?.querySelectorAll<HTMLElement>(focusable) ?? []);
            if (!controls.length) return;
            const index = controls.indexOf(document.activeElement as HTMLElement);
            const last = controls.length - 1;
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
              : event.key === 'ArrowDown' ? (index + 1) % controls.length : index <= 0 ? last : index - 1;
            controls[next]?.focus();
          }
        }}>
        {glass && <ErpDropdownOptics />}
        {anchor ? <>
          <div className="flex shrink-0 items-center justify-between gap-2 ps-2">
            <h2 id={headingId} className="sds-text-primary text-sm font-bold">{label}</h2>
            <ErpIconButton label="بستن" icon={FaTimes} onClick={() => close()} />
          </div>
          <div ref={list} className="sds-anchored-action-list min-h-0 overflow-y-auto overscroll-contain">{content}</div>
        </> : content}
      </div>, document.body)}
    <ErpSheet open={open && useSheet} onClose={close} title={label} scope={scope} returnFocusElement={trigger.current}>
      <div id={id} className="space-y-1">{content}</div>
    </ErpSheet>
  </>;
}
