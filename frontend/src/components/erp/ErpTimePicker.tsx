'use client';

import { useCallback, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { FaChevronDown, FaClock, FaTimes } from 'react-icons/fa';
import { ErpButton, ErpInput, ErpPressable, useErpOverlayPortalContainer } from '@/components/erp';
import { normalizeDigits, toPersianDigits } from '@/lib/numberFormat';
import { useUnarchivedDraftGuard } from '@/lib/useUnarchivedDraftGuard';
import { ErpDropdownOptics } from './ErpDropdownOptics';
import { persianCalendarLayout } from '../persianCalendarLayout';
import { readOverlayZoom } from './overlayViewport';
import styles from './ErpTimePicker.module.css';

interface ErpTimePickerProps {
  id?: string;
  value?: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  'aria-describedby'?: string;
  precision?: 'minute' | 'second';
}

const units = ['ساعت', 'دقیقه', 'ثانیه'];
const limit = (index: number) => index === 0 ? 23 : 59;
const pad = (value: number | string) => String(value).padStart(2, '0');
const valid = (value: string, index: number) => /^\d{1,2}$/.test(value) && Number(value) <= limit(index);

function TimeWheel({ index, value, select }: {
  index: number; value: number; select: (next: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const max = limit(index);
  // Only external edits move the wheel. Resetting scrollTop during a swipe stops its momentum.
  const current = useRef(-1);

  // The parent opens the native popover after child layout effects. Align once it has a size.
  useLayoutEffect(() => {
    const wheel = ref.current!;
    const observer = new ResizeObserver(() => {
      if (current.current >= 0) wheel.scrollTop = current.current * wheel.firstElementChild!.clientHeight;
    });
    observer.observe(wheel);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const wheel = ref.current!;
    if (value < 0 || current.current === value) return;
    current.current = value;
    wheel.scrollTop = value * wheel.firstElementChild!.clientHeight;
  }, [value]);

  return <div className={styles.wheel} ref={ref} role="spinbutton" tabIndex={0}
    aria-label={units[index]} aria-valuemin={0} aria-valuemax={max}
    aria-valuenow={value >= 0 ? value : undefined} aria-invalid={value < 0}
    onKeyDown={event => {
      const next = { ArrowUp: value + 1, ArrowDown: value - 1, Home: 0, End: max }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(Math.min(max, Math.max(0, next)));
    }}
    onScroll={event => {
      const wheel = event.currentTarget;
      const height = wheel.firstElementChild!.clientHeight;
      if (!height) return;
      const next = Math.max(0, Math.min(max, Math.round(wheel.scrollTop / height)));
      if (next === current.current) return;
      current.current = next;
      select(next);
    }}>
    {Array.from({ length: max + 1 }, (_, number) => (
      <ErpPressable key={number} tabIndex={-1} data-selected={number === value}
        onClick={() => select(number)}>{toPersianDigits(pad(number))}</ErpPressable>
    ))}
  </div>;
}

function TimePanel({ anchor, value, precision, onChange, close, panelId }: {
  anchor: RefObject<HTMLButtonElement | null>; panelId: string; close: () => void;
} & ErpTimePickerProps) {
  const count = precision === 'second' ? 3 : 2;
  const [parts, setParts] = useState(() => {
    const initial = normalizeDigits(value || '').split(':');
    return Array.from({ length: count }, (_, i) =>
      valid(initial[i], i) ? pad(initial[i]) : i === 0 ? '08' : '00');
  });
  const panel = useRef<HTMLDivElement>(null);
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const error = parts.findIndex((part, i) => !valid(part, i));
  const update = (index: number, part: string) =>
    setParts(previous => previous.map((old, i) => i === index ? part : old));
  const commit = (next: string) => { onChange(next); close(); };
  const confirm = () => { if (error === -1) commit(parts.map(pad).join(':')); };

  useLayoutEffect(() => {
    const node = panel.current!;
    const trigger = anchor.current!;
    const viewport = window.visualViewport;
    if (node.popover === 'manual' && !node.matches(':popover-open')) node.showPopover();
    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const zoom = readOverlayZoom();
      const layout = persianCalendarLayout({
        width: rect.width / zoom, top: rect.top / zoom, bottom: rect.bottom / zoom, left: rect.left / zoom,
      }, {
        width: (viewport?.width ?? window.innerWidth) / zoom,
        height: (viewport?.height ?? window.innerHeight) / zoom,
        left: (viewport?.offsetLeft ?? 0) / zoom, top: (viewport?.offsetTop ?? 0) / zoom,
      }, node.scrollHeight + 2);
      node.toggleAttribute('data-compact', layout.width < 230);
      Object.assign(node.style, {
        width: layout.width + 'px', top: layout.top + 'px', left: layout.left + 'px',
        maxHeight: layout.maxHeight + 'px',
      });
    };
    const outside = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!node.contains(target) && !trigger.contains(target)) close();
    };
    const scroll = (event: Event) => { if (!node.contains(event.target as Node)) position(); };
    position();
    node.focus({ preventScroll: true });
    const observer = new ResizeObserver(position);
    observer.observe(node);
    const zoomObserver = new MutationObserver(position);
    zoomObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    zoomObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
    window.addEventListener('resize', position);
    document.addEventListener('scroll', scroll, true);
    document.addEventListener('pointerdown', outside);
    viewport?.addEventListener('resize', position);
    viewport?.addEventListener('scroll', position);
    return () => {
      observer.disconnect();
      zoomObserver.disconnect();
      window.removeEventListener('resize', position);
      document.removeEventListener('scroll', scroll, true);
      document.removeEventListener('pointerdown', outside);
      viewport?.removeEventListener('resize', position);
      viewport?.removeEventListener('scroll', position);
      if (node.contains(document.activeElement)) trigger.focus({ preventScroll: true });
    };
  }, [anchor, close]);

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.key === 'Enter' && !(event.target instanceof HTMLButtonElement)) {
      event.preventDefault();
      event.stopPropagation();
      confirm();
    } else if (event.key === 'Tab') {
      event.stopPropagation();
      const items = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]), input, [tabindex="0"]');
      const first = items[0], last = items[items.length - 1];
      if (event.target === event.currentTarget || event.target === (event.shiftKey ? first : last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }
  }

  return <div id={panelId} ref={panel} role="dialog" aria-label="انتخاب زمان" dir="rtl"
    popover="manual" tabIndex={-1} onKeyDown={handleKey} data-erp-overlay-root
    data-persian-calendar-owned-overlay="true" data-erp-dropdown-material="glass" className={styles.panel}>
    <ErpDropdownOptics />
    <div className="flex items-center justify-between gap-2">
      <strong>انتخاب زمان <small className="sds-text-secondary">۲۴ ساعته</small></strong>
      <ErpPressable aria-label="انصراف" onClick={close} className="h-11 w-11 shrink-0 p-0"><FaTimes /></ErpPressable>
    </div>
    <div dir="ltr" className={styles.columns}>
      {parts.map((part, i) => <label key={i}>
        {units[i]}
        <ErpInput ref={node => { inputs.current[i] = node; }} autoComplete="off" inputMode="numeric"
          aria-invalid={!valid(part, i)} aria-describedby={panelId + '-hint'}
          value={toPersianDigits(part)} maxLength={2}
          onFocus={event => event.currentTarget.select()}
          onClick={event => event.currentTarget.select()}
          onChange={event => {
            const next = normalizeDigits(event.currentTarget.value).replace(/\D/g, '');
            update(i, next);
            if (next.length === 2 && valid(next, i)) inputs.current[i + 1]?.focus();
          }}
          onBlur={() => setParts(previous => previous.map((item, j) =>
            i === j && valid(item, j) ? pad(item) : item))}
          onPaste={event => {
            const text = normalizeDigits(event.clipboardData.getData('text')).trim();
            if (text.length <= 2) return;
            event.preventDefault();
            if (!/^\d{1,2}:\d{2}(:\d{2})?$|^\d{4}(\d{2})?$/.test(text)) return;
            const pasted = text.includes(':') ? text.split(':') : text.match(/../g)!;
            if (pasted.length <= count) setParts(parts.map((old, j) => j < pasted.length ? pad(pasted[j]) : old));
          }} />
      </label>)}
    </div>
    <p id={panelId + '-hint'} role="status" className={styles.hint} data-error={error >= 0}>
      {error < 0 ? 'عددها را تایپ کن یا چرخ‌ها را حرکت بده.' :
        units[error] + ' را بین ۰۰ و ' + toPersianDigits(String(limit(error))) + ' وارد کن.'}
    </p>
    <div dir="ltr" className={styles.wheels}>
      {parts.map((part, i) => (
        <div className={styles.track} key={i}>
          <TimeWheel index={i} value={valid(part, i) ? Number(part) : -1}
            select={number => update(i, pad(number))} />
        </div>
      ))}
    </div>
    <div className="mt-3 flex flex-wrap gap-2 border-t border-[var(--sds-border-subtle)] pt-3">
      <ErpButton label="ثبت ساعت" variant="solid" className="flex-1" disabled={error >= 0} onClick={confirm} />
      <ErpButton label="پاک کردن" tone="neutral" variant="ghost" onClick={() => commit('')} />
    </div>
  </div>;
}

export default function ErpTimePicker(props: ErpTimePickerProps) {
  const { value, disabled, className, ariaLabel, placeholder = 'انتخاب ساعت' } = props;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const portal = useErpOverlayPortalContainer();
  const panelId = useId();
  useUnarchivedDraftGuard('time-selection-buffer', open);
  const close = useCallback(() => setOpen(false), []);
  useLayoutEffect(() => { if (disabled) close(); }, [disabled, close]);
  return <div className={className}>
    <ErpPressable id={props.id} ref={anchor} disabled={disabled} variant="outline"
      aria-label={ariaLabel ? [ariaLabel, value].filter(Boolean).join(' ') : undefined}
      aria-invalid={props['aria-invalid']} aria-describedby={props['aria-describedby']}
      aria-expanded={open} aria-haspopup="dialog" aria-controls={open ? panelId : undefined}
      onClick={() => setOpen(current => !current)} className={styles.trigger}>
      <span className="flex items-center gap-2"><FaClock aria-hidden className="text-[var(--sds-accent)]" />
        <bdi>{value ? toPersianDigits(value) : placeholder}</bdi></span>
      <FaChevronDown aria-hidden className={open ? 'rotate-180' : ''} />
    </ErpPressable>
    {open && !disabled && createPortal(<TimePanel key={value} {...props} panelId={panelId} anchor={anchor} close={close} />,
      portal?.current || document.body)}
  </div>;
}
