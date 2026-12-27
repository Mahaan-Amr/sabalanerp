'use client';

import { toPersianDigits } from '@/lib/numberFormat';
import { ErpButton, ErpPressable, useErpOverlayPortalContainer, useErpPresentationScope } from '@/components/erp';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {useUnarchivedDraftGuard} from '@/lib/useUnarchivedDraftGuard';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'framer-motion';
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';
import { FaCalendarAlt, FaCheck, FaChevronDown, FaChevronLeft, FaChevronRight, FaTimes } from 'react-icons/fa';
import moment from 'moment-jalaali';
import PersianCalendar from '@/lib/persian-calendar';
import PersianTimePicker from './PersianTimePicker';
import { isCalendarOwnedInteraction } from './calendarOverlayPolicy';
import { resolveDateTimeSelection } from './persianCalendarCommitPolicy';
import styles from './PersianCalendar.module.css';
import { persianCalendarLayout } from './persianCalendarLayout';
import { useErpComplementWarnings, useErpGlassDropdowns } from './erp/ErpPresentation';
import { ErpDropdownOptics } from './erp/ErpDropdownOptics';
import { normalizeYearOnlyValue, yearOnlyOptions } from './persianCalendarYearPolicy';

import { calendarDisplayDate, calendarStoredDate, type CalendarValueFormat } from './persianCalendarValueFormat';

export interface PersianCalendarProps {
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  value?: string;
  valueFormat?: CalendarValueFormat;
  onChange: (date: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  showTime?: boolean;
  requireTime?: boolean;
  autoCommitDateTime?: boolean;
  enableYearSelection?: boolean;
  minYear?: number;
  maxYear?: number;
  disablePastDates?: boolean;
  disableFutureDates?: boolean;
  clearable?: boolean;
  yearOnly?: boolean;
  persianDigits?: boolean;
}

const splitDateTime = (raw?: string) => {
  if (!raw) return { date: '', time: '' };
  const [datePart, timePart = ''] = raw.trim().split(/\s+/, 2);
  return { date: datePart, time: timePart };
};

const dateOnly = (year: number, month: number, day: number) => `${year}/${String(month).padStart(2, '0')}/${String(day).padStart(2, '0')}`;

export default function PersianCalendarComponent({
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-invalid': ariaInvalid,
  value,
  onChange,
  valueFormat = 'jalali',
  placeholder = 'انتخاب تاریخ',
  className = '',
  disabled = false,
  showTime = false,
  requireTime = false,
  autoCommitDateTime = false,
  enableYearSelection = false,
  minYear = 1300,
  maxYear = 1410,
  disablePastDates = false,
  disableFutureDates = false,
  clearable = false,
  yearOnly = false,
  persianDigits = false,
}: PersianCalendarProps) {
  const overlayPortalContainer = useErpOverlayPortalContainer();
  const presentationScope = useErpPresentationScope();
  const glass = useErpGlassDropdowns();
  const complementWarnings = useErpComplementWarnings();
  const pickerValue = yearOnly ? value : calendarDisplayDate(value || '', valueFormat);
  const initial = yearOnly
    ? { date: normalizeYearOnlyValue(value, minYear, maxYear), time: '' }
    : splitDateTime(pickerValue);
  const [open, setOpen] = useState(false);
  useUnarchivedDraftGuard('calendar-selection-buffer',open);
  const [draftDate, setDraftDate] = useState(initial.date);
  const [draftTime, setDraftTime] = useState(initial.time);
  const [currentMonth, setCurrentMonth] = useState(yearOnly
    ? `${initial.date || PersianCalendar.now().slice(0, 4)}/01`
    : (initial.date || PersianCalendar.now()).slice(0, 7));
  const [selector, setSelector] = useState<'month' | 'year' | null>(null);
  const dialogId = React.useId();
  const todayDate = PersianCalendar.now();
  const [focusedDate, setFocusedDate] = useState('');
  const [mobile, setMobile] = useState(false);
  const [position, setPosition] = useState({ top: 0, bottom: 8, left: 0, width: 376, maxHeight: 460 });
  const bodyRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const reduceMotion = usePrefersReducedMotion();

  const monthNames = PersianCalendar.getMonthNames();
  const dayNames = PersianCalendar.getDayNames();
  const compactDayNames = ['ش', 'ی', 'د', 'س', 'چ', 'پ', 'ج'];
  const [year, month] = currentMonth.split('/').map(Number);
  const daysInMonth = open && !yearOnly ? moment.jDaysInMonth(year, month - 1) : 0;
  const firstWeekday = (() => {
    const weekday = moment(dateOnly(year, month, 1), 'jYYYY/jMM/jDD').day();
    return weekday === 6 ? 0 : weekday + 1;
  })();

  const isPast = useCallback((date: string) => disablePastDates && moment(date, 'jYYYY/jMM/jDD').isBefore(moment().startOf('day'), 'day'), [disablePastDates]);
  const isFuture = useCallback((date: string) => disableFutureDates && moment(date, 'jYYYY/jMM/jDD').isAfter(moment().startOf('day'), 'day'), [disableFutureDates]);

  useEffect(() => {
    if (open) return;
    const next = yearOnly
      ? { date: normalizeYearOnlyValue(value, minYear, maxYear), time: '' }
      : splitDateTime(pickerValue);
    setDraftDate(next.date);
    setDraftTime(next.time);
    if (next.date) setCurrentMonth(yearOnly ? `${next.date}/01` : next.date.slice(0, 7));
  }, [maxYear, minYear, open, pickerValue, value, yearOnly]);

  const updateLayout = useCallback(() => {
    if (!triggerRef.current) return;
    const viewport = window.visualViewport;
    const width = viewport?.width ?? window.innerWidth;
    const height = viewport?.height ?? window.innerHeight;
    const isMobile = width < 640;
    setMobile(isMobile);
    const rect = triggerRef.current.getBoundingClientRect();
    const contentHeight = bodyRef.current?.scrollHeight;
    const desired = contentHeight ? contentHeight + 2 : yearOnly ? 380 : showTime ? 600 : 460;
    const layout = persianCalendarLayout(rect, {
      width, height, left: viewport?.offsetLeft, top: viewport?.offsetTop,
    }, isMobile ? height : desired);
    setPosition({ ...layout, bottom: Math.max(8, window.innerHeight - (viewport?.offsetTop ?? 0) - height + 8) });
  }, [showTime, yearOnly]);

  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    if (panel?.popover === 'manual' && !panel.matches(':popover-open')) panel.showPopover();
    updateLayout();
    const observer = new ResizeObserver(updateLayout);
    if (bodyRef.current) observer.observe(bodyRef.current);
    const viewport = window.visualViewport;
    const onScroll = (event: Event) => {
      if (event.target instanceof Node && panel?.contains(event.target)) return;
      updateLayout();
    };
    viewport?.addEventListener('resize', updateLayout);
    viewport?.addEventListener('scroll', updateLayout);
    window.addEventListener('resize', updateLayout);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', updateLayout);
      viewport?.removeEventListener('scroll', updateLayout);
      window.removeEventListener('resize', updateLayout);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [open, updateLayout]);

  useEffect(() => {
    if (!open) return;
    const panel = panelRef.current;
    const target = panel?.querySelector<HTMLElement>(selector || yearOnly ? '[aria-pressed="true"]' : '[data-date][tabindex="0"]')
      ?? panel?.querySelector<HTMLElement>('button:enabled');
    target?.focus({ preventScroll: true });
    if (target && (yearOnly || selector)) {
      const list = target.parentElement;
      if (list) list.scrollTop = target.getBoundingClientRect().top - list.getBoundingClientRect().top
        + list.scrollTop - (list.clientHeight - target.offsetHeight) / 2;
    }
  }, [open, selector, yearOnly]);

  useEffect(() => {
    if (!open) return;
    const trigger = triggerRef.current;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!isCalendarOwnedInteraction({
        target: target instanceof Element ? target : null,
        triggerContains: Boolean(triggerRef.current?.contains(target)),
        panelContains: Boolean(panelRef.current?.contains(target)),
      })) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      const overlays = document.querySelectorAll('[data-erp-overlay-root]');
      if (overlays.item(overlays.length - 1) !== panelRef.current) return;
      event.preventDefault();
      setOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      if (panelRef.current?.contains(document.activeElement) || document.activeElement === document.body) trigger?.focus({ preventScroll: true });
    };
  }, [open, updateLayout]);

  const displayValue = useMemo(() => {
    if (!draftDate) return '';
    if (yearOnly) return draftDate;
    return PersianCalendar.formatForDisplay(showTime && draftTime ? `${draftDate} ${draftTime}` : draftDate, showTime && Boolean(draftTime));
  }, [draftDate, draftTime, showTime, yearOnly]);

  const commit = (date: string, time = draftTime) => {
    const storedDate = calendarStoredDate(date, valueFormat);
    onChange(showTime && time ? `${storedDate} ${time}` : storedDate);
    setOpen(false);
  };

  const canConfirm = Boolean(draftDate && (!requireTime || draftTime));

  const chooseDate = (date: string) => {
    if (isPast(date) || isFuture(date)) return;
    if (showTime && autoCommitDateTime) {
      const selection = resolveDateTimeSelection({
        initialValue: pickerValue || '', draftDate, draftTime,
        changedPart: 'date', nextValue: date,
      });
      setDraftDate(selection.date);
      if (selection.commitValue) commit(selection.date, selection.time);
      return;
    }
    setDraftDate(date);
    setFocusedDate(date);
    if (!showTime) commit(date);
  };

  const chooseTime = (time: string) => {
    if (!autoCommitDateTime) {
      setDraftTime(time);
      return;
    }
    const selection = resolveDateTimeSelection({
      initialValue: pickerValue || '', draftDate, draftTime,
      changedPart: 'time', nextValue: time,
    });
    setDraftTime(selection.time);
    if (selection.commitValue) commit(selection.date, selection.time);
  };

  const moveMonth = (amount: number) => {
    const next = moment(`${currentMonth}/01`, 'jYYYY/jMM/jDD').add(amount, 'jMonth');
    const nextYear = next.jYear();
    if (nextYear < minYear || nextYear > maxYear) return;
    setCurrentMonth(next.format('jYYYY/jMM'));
  };

  const moveFocusedDate = (date: string, amount: number) => {
    const next = moment(date, 'jYYYY/jMM/jDD').add(amount, 'day');
    const nextDate = next.format('jYYYY/jMM/jDD');
    if (next.jYear() < minYear || next.jYear() > maxYear || isPast(nextDate) || isFuture(nextDate)) return;
    setFocusedDate(nextDate);
    setCurrentMonth(next.format('jYYYY/jMM'));
    window.requestAnimationFrame(() => panelRef.current?.querySelector<HTMLButtonElement>(`[data-date="${nextDate}"]`)?.focus());
  };

  const openCalendar = () => {
    if (disabled) return;
    setSelector(null);
    setFocusedDate('');
    updateLayout();
    const next = yearOnly
      ? { date: normalizeYearOnlyValue(value, minYear, maxYear), time: '' }
      : splitDateTime(pickerValue);
    setDraftDate(next.date);
    setDraftTime(next.time);
    setCurrentMonth(yearOnly
      ? `${next.date || PersianCalendar.now().slice(0, 4)}/01`
      : (next.date || PersianCalendar.now()).slice(0, 7));
    setOpen((current) => !current);
  };

  const chooseYear = (selectedYear: number) => {
    const next = String(selectedYear);
    setDraftDate(next);
    setCurrentMonth(`${next}/01`);
    onChange(next);
    setOpen(false);
  };

  const dates = Array.from({ length: daysInMonth }, (_, index) => dateOnly(year, month, index + 1));
  const available = dates.filter(date => !isPast(date) && !isFuture(date));
  const tabDate = [focusedDate, draftDate, todayDate].find(date => available.includes(date)) ?? available[0];
  const yearLabel = year.toLocaleString('fa-IR', { useGrouping: false });

  const navigateOptions = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof HTMLButtonElement)) return;
    const buttons = Array.from(event.currentTarget.querySelectorAll('button'));
    const columns = getComputedStyle(event.currentTarget).gridTemplateColumns.split(' ').length;
    const moves: Record<string, number> = { ArrowRight: -1, ArrowLeft: 1, ArrowUp: -columns, ArrowDown: columns };
    if (moves[event.key] === undefined) return;
    event.preventDefault();
    buttons[buttons.indexOf(event.target) + moves[event.key]]?.focus();
  };

  const panel = (
    <motion.div
      id={dialogId}
      data-erp-overlay-root
      data-erp-presentation={presentationScope}
      data-erp-dropdown-material={glass ? 'glass' : undefined}
      data-erp-warning-palette={complementWarnings ? 'complement' : undefined}
      ref={panelRef}
      popover={overlayPortalContainer ? 'manual' : undefined}
      className={`${styles.panel} persian-calendar-portal fixed z-[99999] overflow-hidden rounded-[var(--sds-radius-dialog)] border ${glass ? '' : 'border-[var(--sds-border-default)] bg-[var(--sds-surface-panel)] shadow-[var(--sds-shadow-raised)]'} ${presentationScope === 'workspace' ? 'sds-neumorphic-scope sds-neumorphic-workflow-scope' : ''}`}
      style={mobile
        ? { inset: 'auto', bottom: position.bottom, left: position.left, width: position.width, margin: 0, maxHeight: position.maxHeight }
        : { inset: 'auto', top: position.top, left: position.left, margin: 0, width: position.width, maxHeight: position.maxHeight }}
      initial={reduceMotion ? false : mobile ? { opacity: 0, y: 28 } : { opacity: 0, y: -6, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={reduceMotion ? { opacity: 0 } : mobile ? { opacity: 0, y: 20 } : { opacity: 0, y: -4, scale: 0.98 }}
      transition={{ duration: reduceMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
      role="dialog"
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          event.preventDefault();
          if (selector) setSelector(null);
          else setOpen(false);
        }
        if (event.key === 'Tab') {
          const buttons = event.currentTarget.querySelectorAll<HTMLElement>('button:enabled:not([tabindex="-1"]), input:enabled, select:enabled');
          const first = buttons[0], last = buttons[buttons.length - 1];
          if ((event.shiftKey && event.target === first) || (!event.shiftKey && event.target === last)) {
            event.preventDefault();
            (event.shiftKey ? last : first)?.focus();
          }
        }
      }}
      aria-label={yearOnly ? "انتخاب سال شمسی" : "انتخاب تاریخ شمسی"}
      dir="rtl"
    >
      {glass && <ErpDropdownOptics />}
      <div ref={bodyRef} className={styles.body}>
        {yearOnly ? (
          <div className="space-y-3">
            <p className="text-sm font-bold sds-text-primary">انتخاب سال</p>
            <div className={`${styles.options} ${styles.years} max-h-64`} onKeyDown={navigateOptions}>
              {yearOnlyOptions(minYear, maxYear).map((option) => (
                <ErpPressable
                  key={option}
                  type="button"
                  onClick={() => chooseYear(option)}
                  tone={draftDate === String(option) ? 'primary' : 'neutral'}
                  variant={draftDate === String(option) ? 'solid' : 'ghost'}
                  className="min-h-11 font-semibold"
                  aria-pressed={draftDate === String(option)}
                >
                  {option.toLocaleString('fa-IR', { useGrouping: false })}
                </ErpPressable>
              ))}
            </div>
            <div className="flex justify-between border-t border-[var(--sds-border-subtle)] pt-3">
              {clearable ? <ErpButton label="پاک‌کردن" variant="ghost" onClick={() => { setDraftDate(''); onChange(''); setOpen(false); }} /> : <span />}
              <ErpButton label="بستن" variant="soft" onClick={() => setOpen(false)} />
            </div>
          </div>
        ) : <>
        <div className={styles.header}>
          <ErpPressable onClick={() => { setSelector(null); moveMonth(-1); }} disabled={year <= minYear && month === 1} aria-label="ماه قبل"><FaChevronRight /></ErpPressable>
          <div className="flex min-w-0 items-center justify-center gap-1" aria-live="polite">
            <ErpPressable aria-label={`انتخاب ماه، ${monthNames[month - 1]}`} aria-expanded={selector === 'month'}
              variant={selector === 'month' ? 'soft' : 'ghost'} className="gap-2 font-bold"
              onClick={() => setSelector(selector === 'month' ? null : 'month')}>
              {monthNames[month - 1]} <FaChevronDown className="h-3 w-3" />
            </ErpPressable>
            {enableYearSelection ? <ErpPressable aria-label={`انتخاب سال، ${yearLabel}`} aria-expanded={selector === 'year'}
              variant={selector === 'year' ? 'soft' : 'ghost'} className="gap-2 font-bold"
              onClick={() => setSelector(selector === 'year' ? null : 'year')}>
              {yearLabel} <FaChevronDown className="h-3 w-3" />
            </ErpPressable> : <span className="px-2 font-bold sds-text-primary">{yearLabel}</span>}
          </div>
          <ErpPressable onClick={() => { setSelector(null); moveMonth(1); }} disabled={year >= maxYear && month === 12} aria-label="ماه بعد"><FaChevronLeft /></ErpPressable>
        </div>

        {selector ? <div key={selector} onKeyDown={navigateOptions} className={`${styles.options} ${selector === 'year' ? styles.years : ''}`}>
          {(selector === 'year' ? yearOnlyOptions(minYear, maxYear) : monthNames.map((_, i) => i + 1)).map(option => {
            const active = option === (selector === 'year' ? year : month);
            return <ErpPressable key={option} aria-pressed={active} tone={active ? 'primary' : 'neutral'}
              variant={active ? 'solid' : 'ghost'} onClick={() => {
                setCurrentMonth(dateOnly(selector === 'year' ? option : year, selector === 'month' ? option : month, 1).slice(0, 7));
                setSelector(null);
              }}>
              {selector === 'year' ? option.toLocaleString('fa-IR', { useGrouping: false }) : monthNames[option - 1]}
            </ErpPressable>;
          })}
        </div> : <>
        <div className={styles.week} aria-hidden="true">
          {dayNames.map((name, index) => <span key={name} title={name}>{compactDayNames[index]}</span>)}
        </div>
        <div className={styles.days} role="grid" aria-label={`${monthNames[month - 1]} ${yearLabel}`}>
          {Array.from({ length: Math.ceil((firstWeekday + dates.length) / 7) }, (_, week) => (
            <div role="row" key={week} className={styles.weekRow}>
              {Array.from({ length: 7 }, (_, column) => {
                const index = week * 7 + column - firstWeekday;
                const date = dates[index];
                if (!date) return <span key={column} aria-hidden="true" />;
                const day = index + 1;
                const selected = draftDate === date;
                const today = todayDate === date;
                const unavailable = !available.includes(date);
                return (
                  <ErpPressable
                    key={date}
                    data-date={date}
                    tabIndex={tabDate === date ? 0 : -1}
                    aria-current={today ? 'date' : undefined}
                    type="button"
                    role="gridcell"
                    disabled={unavailable}
                    aria-selected={selected}
                    aria-label={`${dayNames[(firstWeekday + index) % 7]} ${PersianCalendar.formatForDisplay(date)}`}
                    onClick={() => chooseDate(date)}
                    onKeyDown={(event) => {
                      const moves: Record<string, number> = { ArrowRight: -1, ArrowLeft: 1, ArrowUp: -7, ArrowDown: 7 };
                      if (moves[event.key] != null) { event.preventDefault(); moveFocusedDate(date, moves[event.key]); }
                      if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); chooseDate(date); }
                    }}
                    tone={selected ? 'primary' : 'neutral'}
                    variant={selected ? 'solid' : 'ghost'}
                    className="font-semibold"
                  >
                    {day.toLocaleString('fa-IR')}
                  </ErpPressable>
                );
              })}
            </div>
          ))}
        </div>
        </>}

        {showTime && (
          <div className="mt-4 border-t border-[var(--sds-border-subtle)] pt-4">
            <span className="mb-2 block text-xs font-semibold sds-text-muted">زمان{requireTime && !draftTime ? ' (الزامی)' : ''}</span>
            <PersianTimePicker value={draftTime} onChange={chooseTime} className="w-full" />
          </div>
        )}

        <div className={styles.footer}>
          <div className="flex items-center gap-1">
            <ErpPressable type="button" onClick={() => { setSelector(null); setCurrentMonth(todayDate.slice(0, 7)); chooseDate(todayDate); }} disabled={Number(todayDate.slice(0, 4)) < minYear || Number(todayDate.slice(0, 4)) > maxYear} tone="primary" className="min-h-11 px-3 font-bold">امروز</ErpPressable>
            {clearable && <ErpPressable type="button" onClick={() => { setDraftDate(''); setDraftTime(''); onChange(''); setOpen(false); }} className="min-h-11 px-3 font-semibold">پاک‌کردن</ErpPressable>}
          </div>
          <div className="flex items-center gap-1">
          {showTime && !autoCommitDateTime && (
            <ErpPressable type="button" onClick={() => canConfirm && commit(draftDate)} disabled={!canConfirm} tone="primary" variant="solid" className="min-h-11 px-4 font-bold"><FaCheck />تأیید</ErpPressable>
          )}
            <ErpPressable type="button" onClick={() => setOpen(false)} className="inline-flex h-11 w-11 items-center justify-center p-0" aria-label="بستن"><FaTimes /></ErpPressable>
          </div>
        </div>
        </>}
      </div>
    </motion.div>
  );

  return (
    <div className={`relative ${className}`}>
      <ErpPressable id={id} ref={triggerRef} type="button" disabled={disabled} onClick={openCalendar} aria-haspopup="dialog" aria-controls={open ? dialogId : undefined} aria-expanded={open} aria-describedby={ariaDescribedBy} aria-invalid={ariaInvalid} className="sds-field flex min-h-12 w-full items-center justify-between gap-3 px-3 text-right">
        <span className="flex min-w-0 items-center gap-2"><FaCalendarAlt className="h-4 w-4 flex-shrink-0 text-[var(--sds-accent)] " /><span className={`truncate ${draftDate ? 'font-semibold sds-text-primary ' : 'sds-text-muted'}`}>{draftDate ? (persianDigits ? toPersianDigits(displayValue) : displayValue) : placeholder}</span></span>
        <FaChevronLeft className={`h-3.5 w-3.5 flex-shrink-0 sds-text-muted motion-safe:transition-transform ${open ? '-rotate-90' : ''}`} />
      </ErpPressable>
      {typeof document !== 'undefined' && createPortal(<AnimatePresence>{open && panel}</AnimatePresence>, overlayPortalContainer?.current || document.body)}
    </div>
  );
}

export function PersianDateRangePicker({ value, onChange, className = '', disablePastDates = false }: { value: { startDate: string; endDate: string }; onChange: (value: { startDate: string; endDate: string }) => void; className?: string; disablePastDates?: boolean }) {
  return (
    <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${className}`}>
      <label className="block"><span className="mb-1.5 block text-xs font-semibold sds-text-muted">از تاریخ</span><PersianCalendarComponent value={value.startDate} onChange={(startDate) => onChange({ ...value, startDate })} disablePastDates={disablePastDates} /></label>
      <label className="block"><span className="mb-1.5 block text-xs font-semibold sds-text-muted">تا تاریخ</span><PersianCalendarComponent value={value.endDate} onChange={(endDate) => onChange({ ...value, endDate })} disablePastDates={disablePastDates} /></label>
    </div>
  );
}
