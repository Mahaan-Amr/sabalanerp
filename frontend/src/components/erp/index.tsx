'use client';
export { default as ErpSearchableSelect } from './ErpSearchableSelect';

import React from 'react';
import { issueGuidance, visibleInvalidField, focusIssue } from './issueGuidance';
import { restoreErpSheetWorkflowFocus } from './sheetWorkflowFocus';
import ErpFloatingActionMenu from './ErpFloatingActionMenu';
import type { ErpAnchoredActionTrigger } from './ErpFloatingActionMenu';
import { ErpSelectionTrack } from './ErpSelectionTrack';
export { ErpSelectionTrack } from './ErpSelectionTrack';
import { ErpGlassLens } from './ErpGlassLens';
import { ErpPresentationProvider, useErpComplementWarnings, useErpGlassMaterial, useErpGlassDropdowns, useErpPresentationScope } from './ErpPresentation';
import { ErpDropdownOptics } from './ErpDropdownOptics';
import { selectOptions } from './ErpSearchableSelect';
import { ErpNeumorphicMetricGrid } from './NeumorphicPrimitives';
export { ErpPresentationProvider, useErpPresentationScope } from './ErpPresentation';
export { ErpGlassDropdowns } from './ErpPresentation';
export { default as ErpTimePicker } from './ErpTimePicker';
export { default as ErpPersianDateField } from './ErpPersianDateField';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { workspaceBackDestination, WORKSPACE_HISTORY_KEY } from '@/lib/workspaceBackNavigation';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { readOverlayZoom } from './overlayViewport';
import { usePrefersReducedMotion } from '@/hooks/usePrefersReducedMotion';
import { FaArrowRight, FaChevronDown, FaCheck, FaEllipsisV, FaExclamationTriangle, FaInfoCircle, FaRedo, FaSearch, FaSort, FaSortDown, FaSortUp, FaTimes } from 'react-icons/fa';
import EnhancedDropdown from '@/components/EnhancedDropdown';
import { formatNumericInputText, formatPersianMoneyInput, normalizeDigits } from '@/lib/numberFormat';
import { useUnarchivedDraftRefGuard } from '@/lib/useUnarchivedDraftGuard';

type IconType = React.ComponentType<{ className?: string }>;

export type ErpTone = 'primary' | 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'purple';

export type ErpAction = {
  label: string;
  type?: 'button' | 'submit' | 'reset';
  href?: string;
  onClick?: () => void;
  icon?: IconType;
  tone?: ErpTone;
  variant?: 'solid' | 'soft' | 'outline' | 'ghost' | 'glass';
  disabled?: boolean;
  ariaDisabled?: boolean;
  opensDialog?: boolean;
  title?: string;
  className?: string;
  size?: 'compact';
};

export type ErpMetric = {
  onClick?: () => void;
  href?: string;
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: IconType;
  tone?: ErpTone;
};

export type ErpActionTile = {
  title: React.ReactNode;
  description?: React.ReactNode;
  href?: string;
  onClick?: () => void;
  icon?: IconType;
  tone?: ErpTone;
  badge?: React.ReactNode;
  meta?: React.ReactNode;
  disabled?: boolean;
};

export type ErpQuickFilter = {
  id: string;
  label: string;
  value: string;
  count?: number;
  tone?: ErpTone;
};

export type ErpSegmentOption<T extends string> = {
  value: T;
  label: React.ReactNode;
  icon?: IconType;
  count?: number;
  countTone?: ErpTone;
  countSuffix?: string;
  disabled?: boolean;
};

export type ErpFilter =
  | {
      id: string;
      label: string;
      type: 'search';
      value: string;
      placeholder?: string;
      onChange: (value: string) => void;
      onSubmit?: () => void;
    }
  | {
      id: string;
      label: string;
      type: 'select';
      value: string;
      options: Array<{ label: string; value: string; count?: number }>;
      clearable?: boolean;
      onChange: (value: string) => void;
    };

export type ErpColumn<T> = {
  id: string;
  header: React.ReactNode;
  cell: (row: T) => React.ReactNode;
  mobileLabel?: React.ReactNode;
  priority?: 'primary' | 'secondary' | 'meta' | 'hidden-mobile';
  mobilePlacement?: 'header';
  align?: 'start' | 'center' | 'end';
  sortValue?: (row: T) => string | number | null | undefined;
  sortLabel?: string;
};

const listSortCollator = new Intl.Collator('fa-IR', { numeric: true, sensitivity: 'base' });

type WithChildren = {
  children: React.ReactNode;
  className?: string;
};

const cx = (...classes: Array<string | false | null | undefined>) => classes.filter(Boolean).join(' ');

export const erpFieldClassName = 'sds-field w-full px-4 py-3 text-sm';
export const erpFieldLabelClassName = 'sds-text-secondary mb-2 block text-sm font-medium';

const toneClasses: Record<ErpTone, { badge: string; metric: string; icon: string; buttonSoft: string }> = {
  primary: {
    badge: 'sds-tone-primary sds-tone-surface',
    metric: 'sds-tone-primary sds-tone-surface',
    icon: 'sds-tone-primary sds-tone-surface',
    buttonSoft: 'sds-tone-primary sds-action-soft',
  },
  neutral: {
    badge: 'sds-tone-neutral sds-tone-surface',
    metric: 'sds-tone-neutral sds-tone-surface',
    icon: 'sds-tone-neutral sds-tone-surface',
    buttonSoft: 'sds-tone-neutral sds-action-soft',
  },
  success: {
    badge: 'sds-tone-success sds-tone-surface',
    metric: 'sds-tone-success sds-tone-surface',
    icon: 'sds-tone-success sds-tone-surface',
    buttonSoft: 'sds-tone-success sds-action-soft',
  },
  warning: {
    badge: 'sds-tone-warning sds-tone-surface',
    metric: 'sds-tone-warning sds-tone-surface',
    icon: 'sds-tone-warning sds-tone-surface',
    buttonSoft: 'sds-tone-warning sds-action-soft',
  },
  danger: {
    badge: 'sds-tone-danger sds-tone-surface',
    metric: 'sds-tone-danger sds-tone-surface',
    icon: 'sds-tone-danger sds-tone-surface',
    buttonSoft: 'sds-tone-danger sds-action-soft',
  },
  info: {
    badge: 'sds-tone-info sds-tone-surface',
    metric: 'sds-tone-info sds-tone-surface',
    icon: 'sds-tone-info sds-tone-surface',
    buttonSoft: 'sds-tone-info sds-action-soft',
  },
  purple: {
    badge: 'sds-tone-purple sds-tone-surface',
    metric: 'sds-tone-purple sds-tone-surface',
    icon: 'sds-tone-purple sds-tone-surface',
    buttonSoft: 'sds-tone-purple sds-action-soft',
  },
};

const buttonClasses = (tone: ErpTone, variant: ErpAction['variant']) => {
  if (variant === 'glass') return 'sds-glass-action';

  if (variant === 'solid') {
    return `sds-tone-${tone} sds-action-solid`;
  }

  if (variant === 'outline') {
    return `sds-tone-${tone} sds-action-outline`;
  }

  if (variant === 'ghost') {
    return `sds-tone-${tone} sds-action-ghost`;
  }

  return toneClasses[tone].buttonSoft;
};

export function ErpButton({
  label,
  type = 'button',
  href,
  onClick,
  icon: Icon,
  tone = 'primary',
  variant = 'soft',
  disabled,
  ariaDisabled,
  opensDialog,
  title,
  className: extraClassName,
  size,
}: ErpAction) {
  const actionVariant = variant === 'glass' && tone !== 'primary' ? 'solid' : variant;
  const className = cx(
    'sds-action inline-flex items-center justify-center gap-2 px-3 py-2 text-sm font-semibold disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
    buttonClasses(tone, actionVariant),
    size === 'compact' && 'sds-action-compact',
    extraClassName
  );

  const labelContent = (
    <>
      {Icon && <Icon className="h-4 w-4" aria-hidden="true" />}
      <span>{label}</span>
    </>
  );
  const content = actionVariant === 'glass' ? (
    <span className="sds-glass-action-surface">
      {!disabled && !ariaDisabled && <ErpGlassLens />}
      <span className="sds-glass-action-content">{labelContent}</span>
    </span>
  ) : labelContent;

  if (href && !disabled) {
    return (
      <Link href={href} aria-disabled={ariaDisabled || undefined} onClick={ariaDisabled ? event => event.preventDefault() : onClick} className={className} title={title}>
        {content}
      </Link>
    );
  }

  return (
    <button type={type} aria-haspopup={opensDialog ? 'dialog' : undefined}
      onClick={ariaDisabled ? event => event.preventDefault() : opensDialog ? event => {
        // Safari does not focus a tapped button. Give the sheet a stable return target.
        event.currentTarget.focus({ preventScroll: true });
        onClick?.();
      } : onClick} disabled={disabled}
      aria-disabled={ariaDisabled || undefined} className={className} title={title}>
      {content}
    </button>
  );
}

export function ErpIconButton({ label, icon: Icon, href, onClick, tone = 'neutral', disabled, ariaDisabled, title }: ErpAction) {
  const className = cx(
    'sds-action inline-flex h-11 w-11 flex-shrink-0 items-center justify-center text-sm disabled:cursor-not-allowed disabled:opacity-50 aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
    buttonClasses(tone, 'ghost')
  );

  const content = Icon ? <Icon className="h-4 w-4" /> : <span className="text-xs">{label}</span>;

  if (href && !disabled) {
    return (
      <Link href={href} aria-disabled={ariaDisabled || undefined} onClick={ariaDisabled ? event => event.preventDefault() : undefined}
        className={className} aria-label={label} title={title || label}>
        {content}
      </Link>
    );
  }

  return (
    <button type="button" onClick={ariaDisabled ? event => event.preventDefault() : onClick} disabled={disabled}
      aria-disabled={ariaDisabled || undefined} className={className} aria-label={label} title={title || label}>
      {content}
    </button>
  );
}

export const ErpInput = React.forwardRef<
  HTMLInputElement,
  React.InputHTMLAttributes<HTMLInputElement> & { numberFormat?: 'money' | 'persian-money' }
>(function ErpInput({ className, type, inputMode, onChange, onInput, numberFormat, value, ...props }, ref) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  React.useImperativeHandle(ref, () => inputRef.current!, []);
  const money = numberFormat === 'money' || numberFormat === 'persian-money';
  const formatMoney = numberFormat === 'persian-money' ? formatPersianMoneyInput : formatNumericInputText;
  const badInput = React.useRef(false);
  useUnarchivedDraftRefGuard('native-number-buffer', badInput);
  const observeValidity = (input: HTMLInputElement) => {
    badInput.current = !money && type === 'number' && input.validity.badInput;
  };
  React.useLayoutEffect(() => {
    if (inputRef.current) observeValidity(inputRef.current);
  });
  const controlClassName =
    type === 'checkbox'
      ? 'h-5 w-5 shrink-0 rounded border-[var(--sds-border-default)] accent-[var(--sds-accent)]'
      : type === 'radio'
        ? 'h-5 w-5 shrink-0 rounded-full border-[var(--sds-border-default)] accent-[var(--sds-accent)]'
        : type === 'range'
          ? 'h-11 w-full accent-[var(--sds-accent)]'
          : type === 'file'
            ? 'sds-file-input min-w-0 max-w-full'
          : type === 'hidden'
            ? undefined
            : erpFieldClassName;
  return <input ref={inputRef} type={money ? 'text' : type} inputMode={money ? 'decimal' : inputMode} className={cx(controlClassName, className)} {...props}
    value={money && value != null ? formatMoney(String(value)).displayText : value}
    onInput={event => {
      observeValidity(event.currentTarget);
      onInput?.(event);
    }}
    onChange={event => {
      observeValidity(event.currentTarget);
      if (money) {
        const formatted = formatMoney(event.currentTarget.value, event.currentTarget.selectionStart ?? event.currentTarget.value.length);
        event.currentTarget.value = formatted.canonicalText;
        onChange?.(event);
        requestAnimationFrame(() => {
          const input = inputRef.current;
          if (!input) return;
          input.value = formatMoney(input.value).displayText;
          input.setSelectionRange(formatted.caretPosition, formatted.caretPosition);
        });
        return;
      }
      if (inputMode === 'numeric' || inputMode === 'decimal' || inputMode === 'tel' ||
          type === 'number' || type === 'tel' || type === 'date' || type === 'datetime-local') {
        // Assigning even an empty string destroys the browser's pending numeric
        // text (for example "1e"). Keep that buffer mounted until valid input.
        if (!badInput.current) event.currentTarget.value = normalizeDigits(event.currentTarget.value);
      }
      onChange?.(event);
    }} />;
});

export function ErpFileInput({ label, file, onFileChange, accept, required }: {
  label: string;
  file: File | null;
  onFileChange: (file: File | null) => void;
  accept?: string;
  required?: boolean;
}) {
  const statusId = React.useId();
  const input = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (!file && input.current) input.current.value = '';
  }, [file]);

  return (
    <div className="min-w-0">
      <label className="block">
        <span className={erpFieldLabelClassName}>{label}</span>
        <span className="sds-field relative flex min-h-12 items-center justify-center px-2 py-3 text-sm font-semibold focus-within:ring-2 focus-within:ring-[var(--sds-focus-ring)]">
          انتخاب فایل
          <ErpInput ref={input} type="file" accept={accept} required={required}
            aria-describedby={statusId} className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            onChange={(event) => onFileChange(event.target.files?.[0] ?? null)} />
        </span>
      </label>
      <p id={statusId} role="status" className="sds-text-secondary mt-2 text-sm [overflow-wrap:anywhere]">
        {file ? <>فایل انتخاب‌شده <bdi dir="auto">{file.name}</bdi></> : 'فایلی انتخاب نشده است.'}
      </p>
    </div>
  );
}


export function ErpRialInput({
  value,
  onValueChange,
  maxDigits = 18,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type' | 'value' | 'onChange'> & {
  value: string;
  onValueChange: (canonicalValue: string) => void;
  maxDigits?: number;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const displayValue = formatNumericInputText(value, value.length, 0).displayText;

  return (
    <ErpInput
      {...props}
      ref={inputRef}
      type="text"
      inputMode="numeric"
      value={displayValue}
      onChange={(event) => {
        const formatted = formatNumericInputText(
          event.currentTarget.value,
          event.currentTarget.selectionStart ?? event.currentTarget.value.length,
          0
        );
        const canonicalValue = formatted.canonicalText.slice(0, maxDigits);
        onValueChange(canonicalValue);
        requestAnimationFrame(() => {
          const next = inputRef.current;
          if (!next) return;
          const caret = Math.min(formatted.caretPosition, next.value.length);
          next.setSelectionRange(caret, caret);
        });
      }}
    />
  );
}

export const ErpSelect = React.forwardRef<
  HTMLSelectElement,
  React.SelectHTMLAttributes<HTMLSelectElement> & { insetArrow?: boolean }
>(function ErpSelect({ className, children, insetArrow = false, ...props }, ref) {
  const select = <select ref={ref} className={cx(erpFieldClassName, className, insetArrow && 'appearance-none pl-8')} {...props}>
    {children}
  </select>;
  if (!insetArrow) return select;
  return <span className="relative block min-w-0">
    {select}
    <FaChevronDown aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-xs sds-text-muted" />
  </span>;
});

/** For a controlled choice that shares a native presentation with older workflows. */
export function ErpAdaptiveSelect({ children, value, onValueChange, id, label, disabled, required, className,
  'aria-describedby': describedBy, 'aria-invalid': invalid, calendarOwned }: {
  children: React.ReactNode;
  value: string | number;
  onValueChange: (value: string) => void;
  id?: string;
  label: string;
  disabled?: boolean;
  required?: boolean;
  className?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  calendarOwned?: boolean;
}) {
  const glass = useErpGlassDropdowns();
  return glass ? <EnhancedDropdown
    options={selectOptions(children)}
    value={String(value)}
    onChange={onValueChange}
    id={id} aria-label={label} aria-describedby={describedBy} aria-invalid={invalid}
    disabled={disabled} required={required} className={className} triggerClassName={className}
    calendarOwned={calendarOwned}
  /> : <ErpSelect id={id} value={value} onChange={event => onValueChange(event.target.value)} aria-label={label}
    aria-describedby={describedBy} aria-invalid={invalid} disabled={disabled} required={required} className={className}>
    {children}
  </ErpSelect>;
}

export function ErpCombobox({
  options,
  value,
  onChange,
  label,
  placeholder,
  disabled,
  className,
  noOptionsText = 'نتیجه‌ای پیدا نشد',
}: {
  options: Array<{ value: string; label: string; disabled?: boolean; group?: string }>;
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  noOptionsText?: string;
}) {
  return (
    <EnhancedDropdown
      options={options}
      value={value}
      onChange={onChange}
      label={label}
      placeholder={placeholder || label}
      disabled={disabled}
      className={className}
      searchable
      noOptionsText={noOptionsText}
    />
  );
}

export const ErpTextarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(function ErpTextarea({ className, ...props }, ref) {
  return <textarea ref={ref} className={cx(erpFieldClassName, 'min-h-24 resize-y', className)} {...props} />;
});

export function ErpField({
  label,
  hint,
  error,
  action,
  required = false,
  className,
  children,
}: {
  label: React.ReactNode;
  hint?: React.ReactNode;
  error?: React.ReactNode;
  action?: React.ReactNode;
  required?: boolean;
  className?: string;
  children: React.ReactElement<{
    id?: string;
    'aria-describedby'?: string;
    'aria-invalid'?: boolean | 'true' | 'false';
  }>;
}) {
  const generatedId = React.useId();
  const fieldId = children.props.id || generatedId;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const errorId = error ? `${fieldId}-error` : undefined;
  const describedBy = [children.props['aria-describedby'], hintId, errorId]
    .filter(Boolean)
    .join(' ') || undefined;
  const control = React.cloneElement(children, {
    id: fieldId,
    'aria-describedby': describedBy,
    'aria-invalid': error ? true : children.props['aria-invalid'],
  });

  return (
    <div className={cx('space-y-2', className)}>
      <label htmlFor={fieldId} className={erpFieldLabelClassName}>
        {label}
        {required ? <span aria-hidden="true"> *</span> : null}
      </label>
      {action ? <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-2">{control}{action}</div> : control}
      {hint ? <p id={hintId} className="sds-text-secondary text-xs leading-5">{hint}</p> : null}
      {error ? <p id={errorId} className="text-sm text-[var(--sds-danger)]" role="alert">{error}</p> : null}
    </div>
  );
}

export const ErpCheckboxControl = React.forwardRef<
  HTMLInputElement,
  Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>
>(function ErpCheckboxControl({ className, ...props }, ref) {
  return (
    <input
      {...props}
      ref={ref}
      type="checkbox"
      className={cx(
        'h-5 w-5 shrink-0 rounded border-[var(--sds-border-default)] accent-[var(--sds-accent)]',
        className
      )}
    />
  );
});

export function ErpCheckbox({
  label,
  className,
  ...props
}: Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'> & {
  label: React.ReactNode;
}) {
  return (
    <label className={cx('sds-text-secondary inline-flex min-h-11 cursor-pointer items-center gap-2 text-sm', className)}>
      <ErpCheckboxControl {...props} />
      <span>{label}</span>
    </label>
  );
}

type ErpPressableProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  tone?: ErpTone;
  variant?: Exclude<ErpAction['variant'], 'glass'>;
  size?: 'compact';
};

export const ErpPressable = React.forwardRef<HTMLButtonElement, ErpPressableProps>(function ErpPressable({
  children,
  className,
  tone = 'neutral',
  variant = 'ghost',
  size,
  ...props
}, ref) {
  return (
    <button
      {...props}
      ref={ref}
      type={props.type || 'button'}
      className={cx('sds-action', buttonClasses(tone, variant), size === 'compact' && 'sds-action-compact', className)}
    >
      {children}
    </button>
  );
});

export const ErpSelectionCard = React.forwardRef<HTMLButtonElement, React.ComponentPropsWithoutRef<typeof ErpPressable> & {
  selected?: boolean;
}>(function ErpSelectionCard({ selected = false, className, ...props }, ref) {
  return <ErpPressable {...props} ref={ref} data-selected={selected || undefined}
    className={cx('sds-selection-card', className)} />;
});

export function ErpBadge({ children, tone = 'neutral', variant = 'soft' }: WithChildren & { tone?: ErpTone; variant?: 'soft' | 'outline' | 'solid' }) {
  const solid = `sds-tone-${tone} sds-action-solid`;
  return (
    <span className={cx('inline-flex min-w-0 max-w-full items-center break-words rounded-full border px-2.5 py-1 text-xs font-semibold [overflow-wrap:anywhere]', variant === 'solid' ? solid : toneClasses[tone].badge)}>
      {children}
    </span>
  );
}

export function ErpCard({ children, className, tone = 'neutral', interactive = false }: WithChildren & { tone?: ErpTone; interactive?: boolean }) {
  return (
    <div
      className={cx(
        'sds-card',
        tone === 'neutral' ? null : toneClasses[tone].metric,
        interactive && 'sds-card-interactive',
        className
      )}
    >
      {children}
    </div>
  );
}

export function ErpSection({ title, description, actions, children, className }: WithChildren & { title?: React.ReactNode; description?: React.ReactNode; actions?: ErpAction[] }) {
  return (
    <ErpCard className={cx('p-4 sm:p-5', className)}>
      {(title || description || actions?.length) && (
        <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            {title && <h2 className="sds-text-primary text-base font-semibold">{title}</h2>}
            {description && <p className="sds-text-secondary mt-1 text-sm leading-6">{description}</p>}
          </div>
          {actions?.length ? (
            <div className="flex flex-wrap gap-2">
              {actions.map((action) => <ErpButton key={action.label} {...action} />)}
            </div>
          ) : null}
        </div>
      )}
      {children}
    </ErpCard>
  );
}

export function ErpMetricCard({ label, value, hint, tone = 'neutral', compactValue = false, href }: Pick<ErpMetric, 'label' | 'value' | 'hint' | 'tone' | 'href'> & { compactValue?: boolean }) {
  const card = (
    <ErpCard tone={tone} interactive={Boolean(href)} className="h-full min-w-0 p-4">
      <p className="sds-text-secondary text-xs font-semibold">{label}</p>
      <p className={cx('sds-text-primary mt-2 font-bold tabular-nums [overflow-wrap:anywhere]', compactValue ? 'text-base' : 'text-lg')}>{value}</p>
      {hint && <p className="sds-text-secondary mt-2 text-xs leading-5">{hint}</p>}
    </ErpCard>
  );
  return href ? <Link href={href} className="block min-w-0 rounded-[var(--sds-radius-card)] focus-visible:ring-2 focus-visible:ring-[var(--sds-focus-ring)]">{card}</Link> : card;
}

export function ErpMetricGrid({ items, density = 'default', label = 'شاخص‌های کلیدی' }: { items: ErpMetric[]; density?: 'default' | 'compact'; label?: string }) {
  const presentationScope = useErpPresentationScope();
  const glass = useErpGlassMaterial();
  if (!items.length) return null;
  if (presentationScope === 'workspace' && !glass) {
    return <ErpNeumorphicMetricGrid label={label} mobileColumns={1} items={items.map((item) => ({ ...item, id: item.label, icon: item.icon || FaInfoCircle }))} />;
  }
  const compact = density === 'compact';
  return (
    <div role="region" aria-label={label} className={cx('grid',
      compact ? 'grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-2 sm:gap-3' : 'grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4')}>
      {items.map((item) => {
        const tone = item.tone || 'neutral';
        const Icon = item.icon;
        const card = (
          <ErpCard key={item.label} tone={tone} className={compact ? 'h-full px-3 py-2.5 sm:p-4' : 'p-4'} interactive={Boolean(item.href || item.onClick)}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="sds-text-secondary text-xs">{item.label}</p>
                <p className="sds-text-primary mt-1 truncate text-lg font-semibold">{item.value}</p>
                {item.hint && <p className="sds-text-secondary mt-1 text-xs">{item.hint}</p>}
              </div>
              {Icon && (
                <span className={cx('h-9 w-9 shrink-0 items-center justify-center rounded-lg', compact ? 'hidden sm:inline-flex' : 'inline-flex', toneClasses[tone].icon)}>
                  <Icon className="h-4 w-4" />
                </span>
              )}
            </div>
          </ErpCard>
        );
        return item.href ? <Link key={item.label} href={item.href} className="block min-w-0 rounded-[var(--sds-radius-card)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--sds-focus-ring)]">{card}</Link> : item.onClick ? <ErpPressable key={item.label} onClick={item.onClick} className="block min-w-0 w-full text-start p-0">{card}</ErpPressable> : card;
      })}
    </div>
  );
}

export function ErpActionGrid({ items, columns = 3, compact = false }: { items: ErpActionTile[]; columns?: 1 | 2 | 3 | 4 | 5; compact?: boolean }) {
  if (!items.length) return null;

  const gridClass =
    columns === 1
      ? ''
      : columns === 5
      ? 'md:grid-cols-2 xl:grid-cols-5'
      : columns === 4
      ? 'sm:grid-cols-2 xl:grid-cols-4'
      : columns === 2
        ? 'sm:grid-cols-2'
        : 'sm:grid-cols-2 xl:grid-cols-3';

  return (
    <div className={cx('grid grid-cols-1 gap-3', gridClass)}>
      {items.map((item, index) => {
        const tone = item.tone || 'neutral';
        const Icon = item.icon;
        const className = cx(
          'group flex h-full items-start gap-3 rounded-lg border bg-[var(--sds-surface-raised)] p-4 text-right shadow-sm transition dark:bg-[var(--sds-surface-raised)]',
          tone === 'neutral' ? 'border-[var(--sds-border-default)] dark:border-[var(--sds-border-strong)]' : toneClasses[tone].metric,
          !item.disabled && 'hover:border-[var(--sds-accent)]/40 hover:shadow-md dark:hover:border-[var(--sds-border-strong)]',
          item.disabled && 'cursor-not-allowed opacity-60',
          compact && 'p-3'
        );

        const content = (
          <>
            {Icon && (
              <span className={cx('inline-flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg', toneClasses[tone].icon)}>
                <Icon className="h-4 w-4" />
              </span>
            )}
            <span className="min-w-0 flex-1">
              <span className="flex items-start justify-between gap-3">
                <span className="text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{item.title}</span>
                {item.badge && <span className="flex-shrink-0">{item.badge}</span>}
              </span>
              {item.description && <span className="mt-1 block text-xs leading-5 text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{item.description}</span>}
              {item.meta && <span className="mt-2 block text-xs font-medium text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">{item.meta}</span>}
            </span>
          </>
        );

        if (item.href && !item.disabled) {
          return (
            <Link key={`${item.href}-${index}`} href={item.href} className={className}>
              {content}
            </Link>
          );
        }

        if (item.onClick && !item.disabled) {
          return (
            <button key={`${String(item.title)}-${index}`} type="button" onClick={item.onClick} className={className}>
              {content}
            </button>
          );
        }

        return (
          <div key={`${String(item.title)}-${index}`} className={className}>
            {content}
          </div>
        );
      })}
    </div>
  );
}

export function ErpToolbar({ title, description, search, filters, actions = [], meta }: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  search?: {
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
  };
  filters?: React.ReactNode;
  actions?: ErpAction[];
  meta?: React.ReactNode;
}) {
  return (
    <ErpSection className="p-4">
      <div className="flex flex-col gap-3">
        {(title || description || actions.length > 0 || meta) && (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div>
              {title && <h2 className="text-base font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{title}</h2>}
              {description && <p className="mt-1 text-sm leading-6 text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{description}</p>}
              {meta && <p className="mt-1 text-xs font-medium text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">{meta}</p>}
            </div>
            {actions.length > 0 && (
              <div className="flex flex-wrap gap-2 sm:justify-end">
                {actions.map((action) => <ErpButton key={action.label} {...action} />)}
              </div>
            )}
          </div>
        )}
        {(search || filters) && (
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-[minmax(0,1fr)_auto]">
            {search && (
              <label className="block">
                <span className="sr-only">جستجو</span>
                <div className="relative">
                  <FaSearch className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--sds-text-muted)]" />
                  <input
                    type="text"
                    value={search.value}
                    placeholder={search.placeholder}
                    onChange={(event) => search.onChange(event.target.value)}
                    className="sds-field min-h-12 w-full py-3 pl-4 pr-10"
                  />
                </div>
              </label>
            )}
            {filters && <div className="flex flex-wrap items-center gap-2">{filters}</div>}
          </div>
        )}
      </div>
    </ErpSection>
  );
}

export function ErpQuickFilters({ items, value, onChange }: { items: ErpQuickFilter[]; value: string; onChange: (value: string) => void }) {
  if (!items.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {items.map((item) => {
        const active = item.value === value;
        const tone = item.tone || 'neutral';
        return (
          <button
            key={item.id}
            type="button"
            onClick={() => onChange(item.value)}
            className={cx(
              'inline-flex min-h-10 items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition',
              active ? buttonClasses(tone, 'solid') : buttonClasses(tone, 'soft')
            )}
          >
            <span>{item.label}</span>
            {item.count != null && <span className="text-xs opacity-80">{item.count.toLocaleString('fa-IR')}</span>}
          </button>
        );
      })}
    </div>
  );
}

export function CompactSwitch({
  checked,
  onChange,
  label,
  disabled = false
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  const glass = useErpGlassMaterial();
  const reduceMotion = usePrefersReducedMotion();
  const drag = React.useRef<{ pointerId: number; x: number; start: number; scale: number; active: boolean } | null>(null);
  const skipClick = React.useRef(false);
  const thumb = React.useRef<HTMLSpanElement>(null);
  const previous = React.useRef(checked);

  React.useEffect(() => {
    const changed = previous.current !== checked;
    previous.current = checked;
    if (!changed || !glass || !thumb.current || reduceMotion) return;
    const animation = thumb.current.animate([
      { scale: '1' },
      { scale: '1.46 1.07', backgroundColor: 'var(--sds-glass-switch-travel)', offset: 0.32 },
      { scale: '1.19 1.03', backgroundColor: 'var(--sds-glass-switch-travel)', offset: 0.68 },
      { scale: '1' },
    ], { duration: 370, easing: 'cubic-bezier(.19,.75,.22,1)' });
    return () => animation.cancel();
  }, [checked, glass, reduceMotion]);

  const finish = (event: React.PointerEvent<HTMLButtonElement>, cancelled: boolean) => {
    const start = drag.current;
    if (!start || start.pointerId !== event.pointerId) return;
    drag.current = null;
    const button = event.currentTarget;
    const position = Number.parseFloat(button.style.getPropertyValue('--switch-position'));
    delete button.dataset.dragging;
    button.style.removeProperty('--switch-position');
    if (!cancelled && start.active) {
      skipClick.current = true;
      if (!disabled && (position >= 10) !== checked) onChange(position >= 10);
    }
  };

  return (
    <ErpPressable
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={`${label}: ${checked ? 'روشن' : 'خاموش'}`}
      dir="ltr"
      disabled={disabled}
      onPointerDown={glass ? event => {
        if (!event.isPrimary || event.button !== 0 || disabled) return;
        skipClick.current = false;
        const button = event.currentTarget;
        const scale = button.getBoundingClientRect().width / button.offsetWidth || 1;
        drag.current = { pointerId: event.pointerId, x: event.clientX, start: checked ? 20 : 0, scale, active: false };
      } : undefined}
      onPointerMove={glass ? event => {
        const start = drag.current;
        if (!start || start.pointerId !== event.pointerId) return;
        const distance = event.clientX - start.x;
        if (!start.active && Math.abs(distance) < 5) return;
        const button = event.currentTarget;
        if (!start.active) {
          start.active = true;
          button.dataset.dragging = '';
          button.setPointerCapture(event.pointerId);
        }
        const position = Math.max(0, Math.min(20, start.start + distance / start.scale));
        button.style.setProperty('--switch-position', `${position}px`);
      } : undefined}
      onPointerUp={glass ? event => finish(event, false) : undefined}
      onPointerCancel={glass ? event => finish(event, true) : undefined}
      onLostPointerCapture={glass ? event => {
        if (event.target === event.currentTarget) finish(event, true);
      } : undefined}
      onPointerLeave={glass ? event => { if (!drag.current?.active) finish(event, true); } : undefined}
      onClick={event => {
        if (event.detail && skipClick.current) {
          skipClick.current = false;
          return;
        }
        onChange(!checked);
      }}
      className={cx(
        'relative h-11 !min-h-11 w-[51px] shrink-0 border-transparent !bg-transparent p-0',
        disabled && 'cursor-not-allowed opacity-40'
      )}
    >
      <span
        data-switch-track
        aria-hidden="true"
        className={cx(
          'absolute left-0 top-1/2 h-[31px] w-[51px] -translate-y-1/2 rounded-full border transition-colors',
          checked
            ? 'border-[var(--sds-accent)] bg-[var(--sds-accent)]'
            : 'border-[var(--sds-border-strong)] bg-[var(--sds-surface-subtle)]'
        )}
      >
        <span
          ref={thumb}
          data-switch-thumb
          className={cx(
            'absolute left-px top-px h-[27px] w-[27px] rounded-full shadow-sm transition-[transform,background-color]',
            checked
              ? 'translate-x-5 bg-[var(--sds-text-inverse)]'
              : 'translate-x-0 bg-[var(--sds-text-secondary)]'
          )}
        />
      </span>
    </ErpPressable>
  );
}

export function ErpSegmentedControl<T extends string>({ options, value, onChange, mobileColumns, appearance, mobileDensity, label = 'گزینه‌ها' }: {
  options: ErpSegmentOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
  mobileColumns?: 2;
  appearance?: 'toolbar';
  mobileDensity?: 'compact';
}) {
  if (!options.length) return null;
  return (
    <ErpSelectionTrack
      aria-label={label}
      role="group"
      className={cx('sds-segmented flex min-w-0 max-w-full flex-wrap gap-1 rounded-lg border border-[var(--sds-border-default)] bg-[var(--sds-surface-subtle)] p-1 dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)]',
        mobileColumns === 2 && 'sds-segmented-two-column',
        appearance === 'toolbar' && 'sds-segmented-toolbar',
        mobileDensity === 'compact' && 'sds-segmented-mobile-compact')}
    >
      {options.map((option) => {
        const Icon = option.icon;
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            tabIndex={0}
            aria-pressed={active}
            disabled={option.disabled}
            onClick={() => onChange(option.value)}
            className={cx(
              'inline-flex min-h-[var(--sds-control-height)] flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-md border px-3 py-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sds-focus-ring)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--sds-surface-subtle)] disabled:cursor-not-allowed dark:focus-visible:ring-offset-[var(--sds-surface-raised)]',
              active
                ? 'border-[var(--sds-accent)] bg-[var(--sds-accent-soft)] text-[var(--sds-text-primary)] shadow-sm'
                : 'border-transparent text-[var(--sds-text-primary)] hover:border-[var(--sds-border-strong)] hover:bg-[var(--sds-surface-raised)] disabled:text-[var(--sds-text-secondary)] disabled:hover:border-transparent disabled:hover:bg-transparent'
            )}
          >
            {Icon && <Icon aria-hidden="true" className="h-4 w-4 shrink-0" />}
            <span>{option.label}</span>
            {option.count != null && option.count > 0 && (
              <ErpBadge tone={option.countTone || 'danger'} variant="solid">
                {option.count.toLocaleString('fa-IR')}{option.countSuffix && ` ${option.countSuffix}`}
              </ErpBadge>
            )}
          </button>
        );
      })}
    </ErpSelectionTrack>
  );
}

export function ErpPagination({
  scrollToTop = false, currentPage, totalPages, totalItems, itemsPerPage, onPageChange,
  itemLabel = 'مورد', simple = false, disabled = false,
}: {
  scrollToTop?: boolean;
  currentPage: number;
  totalPages: number;
  totalItems?: number;
  itemsPerPage?: number;
  onPageChange: (page: number) => void;
  itemLabel?: string;
  simple?: boolean;
  disabled?: boolean;
}) {
  const pager = React.useRef<HTMLElement>(null);
  const reduceMotion = usePrefersReducedMotion();
  if (totalPages < 1 || (totalPages === 1 && !totalItems && !simple)) return null;

  const changePage = (page: number) => {
    if (page === currentPage) return;
    // The footer can disappear while the next set of rows loads.
    const results = pager.current?.closest<HTMLElement>('[data-erp-list-results]') ?? pager.current;
    results?.focus({ preventScroll: true });
    onPageChange(page);
    if (scrollToTop) window.scrollTo({ top: 0, behavior: reduceMotion ? 'instant' : 'smooth' });
  };

  const pages = simple ? [] : totalPages <= 7
    ? Array.from({ length: totalPages }, (_, index) => index + 1)
    : [1, ...[currentPage - 2, currentPage - 1, currentPage, currentPage + 1, currentPage + 2]
      .filter(page => page > 1 && page < totalPages), totalPages];
  const from = totalItems && itemsPerPage ? ((currentPage - 1) * itemsPerPage) + 1 : null;
  const to = totalItems && itemsPerPage ? Math.min(currentPage * itemsPerPage, totalItems) : null;
  const control = 'min-h-11 min-w-11 rounded-lg px-2 py-2 font-semibold disabled:cursor-not-allowed disabled:opacity-50';

  return (
    <nav ref={pager} tabIndex={-1} aria-label={`صفحه‌بندی ${itemLabel}`} className="sds-pagination w-full min-w-0">
      <div className="sds-pagination-layout flex flex-wrap items-center justify-between gap-3">
        {simple ? (
          <p aria-live="polite" className="sds-text-secondary text-xs">
            {totalItems != null && `${totalItems.toLocaleString('fa-IR')} ${itemLabel} · `}
            <span aria-current="page">صفحه {currentPage.toLocaleString('fa-IR')} از {totalPages.toLocaleString('fa-IR')}</span>
          </p>
        ) : totalItems != null && from != null && to != null && (
          <p aria-live="polite" className="sds-text-secondary text-sm">
            نمایش {from.toLocaleString('fa-IR')} تا {to.toLocaleString('fa-IR')} از {totalItems.toLocaleString('fa-IR')} {itemLabel}
          </p>
        )}
        <div className={cx('sds-pagination-controls flex min-w-0 flex-wrap items-center gap-1', simple ? 'text-xs' : 'text-sm')}>
          <ErpPressable variant="outline" className={control} disabled={disabled || currentPage <= 1}
            onClick={() => changePage(currentPage - 1)}>
            {simple ? 'صفحه قبل' : 'قبلی'}
          </ErpPressable>
          {pages.map((page, index) => {
            const current = page === currentPage;
            return (
              <React.Fragment key={page}>
                {index > 0 && page - pages[index - 1] > 1 && <span aria-hidden="true" className="sds-text-muted px-1">…</span>}
                <ErpPressable
                  onClick={() => changePage(page)}
                  disabled={disabled}
                  aria-current={current ? 'page' : undefined}
                  tone={current ? 'primary' : 'neutral'}
                  variant={current ? 'solid' : 'outline'}
                  className={cx(control, current ? 'underline decoration-2 underline-offset-4'
                    : Math.abs(page - currentPage) === 1 ? 'sds-page-neighbor' : 'sds-page-distant')}
                >
                  {page.toLocaleString('fa-IR')}
                </ErpPressable>
              </React.Fragment>
            );
          })}
          <ErpPressable variant="outline" className={control} disabled={disabled || currentPage >= totalPages}
            onClick={() => changePage(currentPage + 1)}>
            {simple ? 'صفحه بعد' : 'بعدی'}
          </ErpPressable>
        </div>
      </div>
    </nav>
  );
}

export function ErpSummaryGrid({ items, columns = 2 }: {
  items: Array<{ label: React.ReactNode; value: React.ReactNode; hint?: React.ReactNode; tone?: ErpTone }>;
  columns?: 2 | 3 | 4;
}) {
  if (!items.length) return null;
  return (
    <div className={cx('grid grid-cols-1 gap-3', columns === 4 ? 'sm:grid-cols-2 xl:grid-cols-4' : columns === 3 ? 'md:grid-cols-3' : 'md:grid-cols-2')}>
      {items.map((item, index) => (
        <ErpFieldView key={index} label={item.label} value={item.value} hint={item.hint} tone={item.tone} />
      ))}
    </div>
  );
}

// Nested pages use local section headings instead of claiming the shell title.
// The header portal may mount after the first render. Landmark ownership must
// stay stable independently of that portal so a form never remounts with it.
const InMain = React.createContext(false);

export function ErpMain({ children, ...props }: React.ComponentPropsWithoutRef<'main'>) {
  return <main {...props}><InMain.Provider value={true}>{children}</InMain.Provider></main>;
}

export const ErpPageHeadingContext = React.createContext<{
  target: HTMLElement;
  detailBackHref?: string;
} | null | false>(null);

export function ErpPageHeading({ children, id, className, backHref, onBack, backLabel, backDisabled }: {
  children: React.ReactNode;
  id?: string;
  className?: string;
  backHref?: string;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
}) {
  const header = React.useContext(ErpPageHeadingContext);
  if (header === false) return <h2 id={id} className={className}>{children}</h2>;
  if (!header) return <h1 id={id} className={className}>{children}</h1>;
  const destination = backHref ?? header.detailBackHref;
  return createPortal(
    <div className="sds-dashboard-topbar-heading">
      {(onBack || destination) && <ErpWorkspaceBackButton backHref={destination} onBack={onBack} label={backLabel} disabled={backDisabled} />}
      <h1 id={id} className="sds-dashboard-topbar-page-title">{children}</h1>
    </div>,
    header.target,
  );
}

export function ErpPage({ eyebrow, title, description, actions = [], secondaryActions = [], headerDetails, metrics = [], children, backHref, onBack, backLabel, backDisabled, appearance }: WithChildren & {
  eyebrow?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  actions?: ErpAction[];
  secondaryActions?: ErpAction[];
  headerDetails?: React.ReactNode;
  metrics?: ErpMetric[];
  backHref?: string;
  onBack?: () => void;
  backLabel?: string;
  backDisabled?: boolean;
  appearance?: 'glass';
}) {
  const globalHeading = React.useContext(ErpPageHeadingContext);
  const PageRoot = React.useContext(InMain) ? 'section' : ErpMain;
  const titleId = React.useId();
  const hasActions = actions.length > 0 || secondaryActions.length > 0;
  const hasLocalContext = !globalHeading || Boolean(eyebrow || description);
  const heading = <ErpPageHeading id={titleId} backHref={backHref} onBack={onBack} backLabel={backLabel} backDisabled={backDisabled}
    className="mt-1 text-2xl font-bold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)] sm:text-3xl [overflow-wrap:anywhere]">{title}</ErpPageHeading>;

  return (
    <PageRoot aria-labelledby={titleId} className={cx('sds-workspace mx-auto w-full max-w-7xl space-y-5', appearance === 'glass' && 'sds-glass-workflow pb-5')}>
      {globalHeading && heading}
      {(hasLocalContext || hasActions || headerDetails) && <header data-erp-glass-field={appearance === 'glass' ? true : undefined} className={cx('flex flex-col gap-4 sm:items-start sm:justify-between',
        headerDetails ? 'sm:grid sm:grid-cols-[minmax(0,1fr)_auto]' : 'sm:flex-row')}>
        {hasLocalContext && <div className="flex min-w-0 items-start gap-3">
          {!globalHeading && (onBack || backHref) && (
            <ErpWorkspaceBackButton backHref={backHref} onBack={onBack} label={backLabel} disabled={backDisabled} />
          )}
          <div className="min-w-0">
            {eyebrow && <p className="text-xs font-semibold uppercase tracking-wide text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">{eyebrow}</p>}
            {!globalHeading && heading}
            {description && <p className="mt-2 max-w-3xl text-sm leading-6 text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{description}</p>}
          </div>
        </div>}
        {hasActions && (
          <div className={cx('flex flex-wrap gap-2 sm:justify-end', !hasLocalContext && (headerDetails ? 'sm:col-start-2' : 'sm:ms-auto'))}>
            {actions.map((action) => <ErpButton key={action.label} {...action} />)}
            {secondaryActions.length > 0 && <ErpActionMenu label="اقدامات بیشتر" actions={secondaryActions} portal />}
          </div>
        )}
        {headerDetails && <div className="min-w-0 sm:col-span-2">{headerDetails}</div>}
      </header>}
      <ErpMetricGrid items={metrics} />
      <ErpPageHeadingContext.Provider value={globalHeading === null ? null : false}>{children}</ErpPageHeadingContext.Provider>
    </PageRoot>
  );
}

export function ErpFilters({ filters, layout = 'default', showLabels = false }: {
  filters: ErpFilter[];
  layout?: 'default' | 'wide-search' | 'compact';
  showLabels?: boolean;
}) {
  const filterGroupId = React.useId();
  if (!filters.length) return null;
  const compact = layout === 'compact';
  const controls = (
      <div className={cx('grid grid-cols-1 gap-3', compact ? 'sds-compact-filters items-end' : layout === 'wide-search' ? 'items-end lg:grid-cols-[minmax(0,2.5fr)_minmax(0,1fr)_minmax(0,1fr)]' : 'md:grid-cols-2 xl:grid-cols-4')}>
        {filters.map((filter) => {
          const controlId = `${filterGroupId}-${filter.id}`;
          return filter.type === 'search' ? (
            <div key={filter.id} className={cx('block min-w-0', compact && 'sds-compact-filter-search')}>
              <label htmlFor={controlId} className={showLabels ? erpFieldLabelClassName : 'sr-only'}>{filter.label}</label>
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <FaSearch className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--sds-text-muted)]" />
                  <ErpInput
                    id={controlId}
                    type="search"
                    value={filter.value}
                    placeholder={filter.placeholder}
                    onChange={(event) => filter.onChange(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') filter.onSubmit?.();
                    }}
                    className="min-h-12 py-3 pl-4 pr-10"
                  />
                </div>
                {filter.onSubmit && <ErpButton label="جستجو" variant="outline" tone="neutral" onClick={filter.onSubmit} />}
              </div>
            </div>
          ) : (
            <label key={filter.id} className="block">
              <span className={showLabels ? erpFieldLabelClassName : 'sr-only'}>{filter.label}</span>
              <EnhancedDropdown
                value={filter.value}
                onChange={filter.onChange}
                placeholder={filter.label}
                options={(filter.clearable === false || filter.options.some((option) => option.value === '')
                  ? filter.options
                  : [{ value: '', label: `بدون فیلتر ${filter.label}` }, ...filter.options]).map((option) => ({
                  value: option.value,
                  label: `${option.label}${option.count != null ? ` (${option.count})` : ''}`,
                }))}
                searchable={compact ? undefined : true}
              />
            </label>
          );
        })}
      </div>
  );
  return compact ? controls : <ErpSection>{controls}</ErpSection>;
}

export function ErpEmptyState({ title, description, action, icon: Icon }: {
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: ErpAction;
  icon?: IconType;
}) {
  return (
    <div className="rounded-lg border border-dashed border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] p-8 text-center dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)]">
      {Icon && (
        <div className="mx-auto mb-4 flex h-12 w-12 items-center justify-center rounded-lg bg-[var(--sds-surface-subtle)] text-[var(--sds-text-secondary)] dark:bg-[var(--sds-surface-raised)] dark:text-[var(--sds-text-muted)]">
          <Icon className="h-5 w-5" />
        </div>
      )}
      <p className="text-base font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{title}</p>
      {description && <p className="mx-auto mt-2 max-w-xl text-sm leading-6 text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{description}</p>}
      {action && <div className="mt-5"><ErpButton {...action} /></div>}
    </div>
  );
}

export function ErpLoading() {
  const label = 'در حال بارگذاری';
  return (
    <div role="status" aria-label={label} className="flex items-center justify-center py-12">
      <div aria-hidden="true" className="h-12 w-12 animate-spin rounded-full border-b-2 border-[var(--sds-accent)] motion-reduce:hidden motion-reduce:animate-none dark:border-[var(--sds-border-strong)]" />
      <span className="sr-only motion-reduce:not-sr-only sds-text-secondary">{label}</span>
    </div>
  );
}

function ErpListRowActions({ actions, mode }: { actions: ErpAction[]; mode: 'icons' | 'menu' }) {
  if (mode === 'icons') return <>{actions.map((action) => <ErpIconButton key={action.label} {...action} />)}</>;
  const [primary, ...additional] = actions;
  return <>
    {primary && <ErpButton {...primary} size="compact" variant={primary.variant || 'outline'} />}
    {additional.length > 0 && <ErpActionMenu label="سایر عملیات" actions={additional} portal />}
  </>;
}

export function ErpListPage<T>({ rows, rowKey, columns, filters = [], filterLayout = 'default', showFilterLabels = false, sectionNavigation, rowActions, rowActionMode = 'icons', rowClassName, focusedRowKey, preserveFocusedRowPosition, suspendRowActions, emptyState, isLoading, footer, children, mobileLayout = 'cards', density, sortHeaderAppearance, ...pageProps }: {
  filters?: ErpFilter[];
  filterLayout?: React.ComponentProps<typeof ErpFilters>['layout'];
  showFilterLabels?: boolean;
  sectionNavigation?: React.ReactNode;
  preserveFocusedRowPosition?: boolean;
} & Parameters<typeof ErpListContent<T>>[0] & Omit<Parameters<typeof ErpPage>[0], 'children'> & { children?: React.ReactNode }) {
  const focusAvailable = Boolean(focusedRowKey && rows.some(row => rowKey(row) === focusedRowKey));
  const rowsForFocus = preserveFocusedRowPosition ? undefined : rows;
  React.useEffect(() => {
    if (!focusAvailable) return;
    const frame = window.requestAnimationFrame(() => {
      const target = Array.from(document.querySelectorAll<HTMLElement>('[data-erp-focused-row="true"]'))
        .find((element) => element.getClientRects().length > 0);
      if (!target) return;
      const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
      target.scrollIntoView({ behavior, block: 'center' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusAvailable, focusedRowKey, rowsForFocus]);

  return (
    <ErpPage {...pageProps}>
      {sectionNavigation}
      <ErpFilters filters={filters} layout={filterLayout} showLabels={showFilterLabels} />
      {children}
      <ErpListContent rows={rows} rowKey={rowKey} columns={columns} rowActions={rowActions}
        rowActionMode={rowActionMode} suspendRowActions={suspendRowActions} rowClassName={rowClassName} focusedRowKey={focusedRowKey}
        emptyState={emptyState} isLoading={isLoading} footer={footer} mobileLayout={mobileLayout} density={density} sortHeaderAppearance={sortHeaderAppearance} />
    </ErpPage>
  );
}

export function ErpListContent<T>({
  rows, rowKey, columns, rowActions, rowActionMode = 'icons', suspendRowActions = false, rowClassName,
  focusedRowKey, emptyState, isLoading, footer, mobileLayout = 'cards', density = 'default', sortHeaderAppearance,
}: {
  rows: T[];
  rowKey: (row: T) => string;
  columns: ErpColumn<T>[];
  rowActions?: (row: T) => ErpAction[];
  rowActionMode?: 'icons' | 'menu';
  suspendRowActions?: boolean;
  rowClassName?: (row: T) => string;
  focusedRowKey?: string;
  emptyState?: React.ReactNode;
  isLoading?: boolean;
  footer?: React.ReactNode;
  mobileLayout?: 'cards' | 'table';
  density?: 'default' | 'compact';
  sortHeaderAppearance?: 'plain';
}) {
  const actionsFor = (row: T) => (rowActions?.(row) ?? []).map(action =>
    suspendRowActions && !action.href ? { ...action, ariaDisabled: true } : action);

  const [sort, setSort] = React.useState<{ id: string; direction: 'ascending' | 'descending' }>();
  const sortValue = columns.find(column => column.id === sort?.id)?.sortValue;
  const orderedRows = sort && sortValue ? [...rows].sort((left, right) => {
    const a = sortValue(left);
    const b = sortValue(right);
    if (a == null || a === '') return b == null || b === '' ? 0 : 1;
    if (b == null || b === '') return -1;
    const compared = typeof a === 'number' && typeof b === 'number' ? a - b : listSortCollator.compare(String(a), String(b));
    return sort.direction === 'ascending' ? compared : -compared;
  }) : rows;
  const mobileColumns = columns.filter(column => column.priority !== 'hidden-mobile');
  const mobileHeader = mobileColumns.filter(column => column.mobilePlacement === 'header');
  const mobileBody = mobileColumns.filter(column => column.mobilePlacement !== 'header');
  const compact = density === 'compact';
  const content = (
    <div className={compact ? 'min-w-0' : undefined} data-erp-list-results tabIndex={-1}
      role="group" aria-label="نتایج" aria-busy={isLoading || undefined}>
      {isLoading ? (
        <ErpLoading />
      ) : rows.length === 0 ? (
        emptyState
      ) : (
        <>
          {mobileLayout === "cards" && <div role="list" aria-label="نتایج" className="space-y-3 lg:hidden">
            {orderedRows.map((row) => (
              <div role="listitem" key={rowKey(row)} data-erp-focused-row={focusedRowKey === rowKey(row) ? 'true' : undefined}>
              <ErpCard
                interactive
                className={cx('scroll-mt-24', compact ? 'p-3' : 'p-4', rowClassName?.(row), focusedRowKey === rowKey(row) && 'ring-2 ring-[var(--sds-focus-ring)]')}
              >
                <div className={compact ? 'space-y-2' : 'space-y-3'}>
                  {mobileHeader.length > 0 && <div className="flex flex-wrap items-start justify-between gap-2">
                    {mobileHeader.map(column => <div key={column.id} className="min-w-0 break-words">{column.cell(row)}</div>)}
                  </div>}
                  {mobileBody.map((column) => (
                    <div key={column.id} className={column.priority === 'primary' ? '' : 'flex items-start justify-between gap-3 text-sm'}>
                      {column.priority !== 'primary' && <span className="text-xs text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{column.mobileLabel || column.header}</span>}
                      <div className={cx('min-w-0 break-words', column.priority === 'primary' ? '' : 'text-left text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]')}>{column.cell(row)}</div>
                    </div>
                  ))}
                  {rowActions && (
                    <div className="flex flex-wrap gap-2 border-t border-[var(--sds-border-default)] pt-3 dark:border-[var(--sds-border-strong)]">
                      <ErpListRowActions actions={actionsFor(row)} mode={rowActionMode} />
                    </div>
                  )}
                </div>
              </ErpCard>
              </div>
            ))}
          </div>}
          <div className={cx("overflow-x-auto", mobileLayout === "cards" && "hidden lg:block")}>
            <table className={cx('w-full text-sm', compact && 'sds-compact-record-table')}>
              <thead>
                <tr className="border-b border-[var(--sds-border-default)] dark:border-[var(--sds-border-strong)]">
                  {columns.map((column) => {
                    const direction = sort?.id === column.id ? sort.direction : undefined;
                    const label = column.sortLabel ?? (typeof column.header === 'string' ? column.header : undefined);
                    const Icon = direction === 'ascending' ? FaSortUp : direction === 'descending' ? FaSortDown : FaSort;
                    return <th key={column.id} scope="col" aria-sort={direction} className={cx('px-3 py-3 text-right text-xs font-semibold text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]', column.align === 'end' && 'text-left', column.align === 'center' && 'text-center')}>
                      {column.sortValue && label ? <ErpPressable variant="ghost" tone="neutral"
                        className={cx("inline-flex min-h-11 min-w-11 items-center gap-1.5 px-1 text-start",
                          sortHeaderAppearance === 'plain' && 'sds-record-sort-plain')}
                        data-sort-active={direction ? 'true' : undefined}
                        aria-label={`مرتب‌سازی ${label} به‌صورت ${direction === 'ascending' ? 'نزولی' : 'صعودی'}`}
                        onClick={() => setSort({ id: column.id, direction: direction === 'ascending' ? 'descending' : 'ascending' })}>
                        {column.header}<Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                      </ErpPressable> : column.header}
                    </th>
                  })}
                  {rowActions && <th className="px-3 py-3 text-left text-xs font-semibold text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">عملیات</th>}
                </tr>
              </thead>
              <tbody>
                {orderedRows.map((row) => (
                  <tr key={rowKey(row)} data-erp-focused-row={focusedRowKey === rowKey(row) ? 'true' : undefined} className={cx('border-b border-[var(--sds-border-default)] transition hover:bg-[var(--sds-surface-subtle)] dark:border-[var(--sds-border-strong)] dark:hover:bg-[var(--sds-surface-raised)]', rowClassName?.(row), focusedRowKey === rowKey(row) && 'bg-[var(--sds-accent-soft)] ring-2 ring-inset ring-[var(--sds-focus-ring)]')}>
                    {columns.map((column) => (
                      <td key={column.id} className={cx('px-3 py-4 text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]', column.align === 'end' && 'text-left', column.align === 'center' && 'text-center')}>
                        {column.cell(row)}
                      </td>
                    ))}
                    {rowActions && (
                      <td className="px-3 py-4">
                        <div className="flex justify-end gap-1">
                          <ErpListRowActions actions={actionsFor(row)} mode={rowActionMode} />
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {footer && <div className={compact ? 'mt-3' : 'mt-4 border-t border-[var(--sds-border-default)] pt-4 dark:border-[var(--sds-border-strong)]'}>{footer}</div>}
        </>
      )}
    </div>
  );
  return compact ? content : <ErpSection>{content}</ErpSection>;
}

export function ErpFieldView({ label, value, hint, tone = 'neutral', appearance = 'card' }: {
  label: React.ReactNode;
  value: React.ReactNode;
  hint?: React.ReactNode;
  tone?: ErpTone;
  appearance?: 'card' | 'row';
}) {
  if (appearance === 'row') return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.35fr)] items-baseline gap-3 border-b border-[var(--sds-border-subtle)] py-2 last:border-b-0">
      <p className="sds-text-secondary break-words text-sm">{label}</p>
      <div className="min-w-0 text-sm font-semibold [overflow-wrap:anywhere] sds-text-primary">
        {value}
        {hint && <p className="sds-text-secondary mt-1 text-xs font-normal">{hint}</p>}
      </div>
    </div>
  );
  return (
    <div className={cx('rounded-lg border p-3', toneClasses[tone].metric)}>
      <p className="text-xs text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{label}</p>
      <div className="mt-1 text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{value}</div>
      {hint && <p className="mt-1 text-xs text-[var(--sds-text-secondary)] dark:text-[var(--sds-text-muted)]">{hint}</p>}
    </div>
  );
}

export function ErpTwoColumn({ main, aside }: { main: React.ReactNode; aside: React.ReactNode }) {
  if (!aside) return <div className="min-w-0 space-y-5">{main}</div>;
  return (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(300px,360px)]">
      <div className="space-y-5">{main}</div>
      <aside className="space-y-5 lg:sticky lg:top-4 lg:self-start">{aside}</aside>
    </div>
  );
}

export type ErpSemanticStatus = {
  label: string;
  tone?: ErpTone;
  icon?: IconType;
  emphasis?: 'compact' | 'strong';
};

export function ErpStatus({ label, tone = 'neutral', icon: Icon, emphasis = 'compact' }: ErpSemanticStatus) {
  return (
    <span
      className={cx(
        'inline-flex min-h-7 items-center gap-1.5 rounded-full border font-semibold',
        emphasis === 'strong' ? 'px-3 py-1.5 text-sm' : 'px-2.5 py-1 text-xs',
        toneClasses[tone].badge,
      )}
    >
      {Icon && <Icon className="h-3.5 w-3.5" aria-hidden="true" />}
      <span>{label}</span>
    </span>
  );
}

export function ErpWorkspacePage({
  title,
  context,
  primaryAction,
  secondaryActions = [],
  backHref,
  children,
  className,
}: WithChildren & {
  title: React.ReactNode;
  context?: React.ReactNode;
  primaryAction?: ErpAction;
  secondaryActions?: ErpAction[];
  backHref?: string;
}) {
  const reduceMotion = usePrefersReducedMotion();
  const globalHeading = React.useContext(ErpPageHeadingContext);
  const PageRoot = React.useContext(InMain) ? motion.section : motion.main;
  const titleId = React.useId();
  const hasActions = Boolean(primaryAction || secondaryActions.length > 0);
  const hasLocalContext = !globalHeading || Boolean(context);
  const heading = <ErpPageHeading id={titleId} backHref={backHref} className="sds-text-primary truncate text-2xl font-black tracking-tight">{title}</ErpPageHeading>;

  return (
    <PageRoot
      aria-labelledby={titleId}
      className={cx('sds-workspace mx-auto w-full max-w-7xl space-y-5', className)}
      initial={reduceMotion ? false : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
    >
      {globalHeading && heading}
      {(hasLocalContext || hasActions) && <header className="flex min-h-14 flex-wrap items-start justify-between gap-3">
        {hasLocalContext && <div className="flex min-w-0 items-start gap-2.5">
          {!globalHeading && backHref && <ErpWorkspaceBackButton backHref={backHref} />}
          <div className="min-w-0 py-0.5">
            {!globalHeading && heading}
            {context && <div className="sds-text-secondary mt-1 text-xs font-medium">{context}</div>}
          </div>
        </div>}
        {hasActions && (
          <div className={cx('flex min-w-0 flex-wrap items-center gap-2', !hasLocalContext && 'sm:ms-auto')}>
            {primaryAction && <ErpButton {...primaryAction} className={cx('min-h-11', primaryAction.className)} />}
            {secondaryActions.length > 0 && <ErpActionMenu label="اقدامات بیشتر" actions={secondaryActions} />}
          </div>
        )}
      </header>}
      <InMain.Provider value={true}>
        <ErpPageHeadingContext.Provider value={globalHeading === null ? null : false}>{children}</ErpPageHeadingContext.Provider>
      </InMain.Provider>
    </PageRoot>
  );
}

function useWorkspaceBack(backHref?: string) {
  const router = useRouter();
  return React.useCallback(() => {
    if (!backHref) return;
    const current = `${window.location.pathname}${window.location.search}`;
    const entry = window.history.state?.[WORKSPACE_HISTORY_KEY];
    const destination = workspaceBackDestination(current, entry, backHref);
    if (destination.useHistory && window.history.length > 1) router.back();
    else router.push(destination.href);
  }, [backHref, router]);
}

function ErpWorkspaceBackButton({ backHref, onBack, label = 'بازگشت', disabled }: {
  backHref?: string;
  onBack?: () => void;
  label?: string;
  disabled?: boolean;
}) {
  const handleBack = useWorkspaceBack(backHref);
  return <ErpIconButton label={label} onClick={onBack ?? handleBack} icon={FaArrowRight} tone="neutral" disabled={disabled} />;
}

export type ErpNeumorphicWorkflowStep = {
  id: number;
  label: string;
  icon: IconType;
  disabled?: boolean;
  disabledReason?: string;
};

export function ErpNeumorphicWorkflowLayout({
  title,
  context,
  backHref,
  children,
  className,
  appearance = 'default',
}: WithChildren & {
  title: React.ReactNode;
  context?: React.ReactNode;
  backHref?: string;
  className?: string;
  appearance?: 'default' | 'glass';
}) {
  return (
    <ErpWorkspacePage
      title={title}
      context={context}
      backHref={backHref}
      className={cx(
        'relative z-0',
        appearance === 'glass' ? 'sds-glass-workflow pb-5' : 'sds-neumorphic-workflow-scope py-4 sm:py-8',
        className,
      )}
    >
      {children}
    </ErpWorkspacePage>
  );
}

export function ErpGlassWorkflowProgress({ currentStep, steps, ariaLabel, onStepClick, disabled }: {
  currentStep: number;
  steps: ErpNeumorphicWorkflowStep[];
  ariaLabel: string;
  onStepClick: (step: number) => void;
  disabled?: boolean;
}) {
  if (!steps.length) return null;
  const activeIndex = Math.max(0, steps.findIndex(step => step.id === currentStep));
  const active = steps[activeIndex];
  const counter = `مرحلهٔ ${(activeIndex + 1).toLocaleString('fa-IR')} از ${steps.length.toLocaleString('fa-IR')}`;

  return <nav aria-label={ariaLabel} className="mb-4 sm:mb-5">
    <EnhancedDropdown
      className="sds-workflow-stage-picker"
      options={steps.map(step => ({ value: String(step.id), label: step.label, disabled: step.disabled, icon: step.icon }))}
      value={String(active.id)}
      onChange={value => onStepClick(Number(value))}
      aria-label={`انتخاب مرحله، ${counter}، ${active.label}`}
      triggerContext={counter}
      maxHeight={steps.length * 46 + 12}
      disabled={disabled}
    />
    <ol className="sds-workflow-step-rail">
      {steps.map(step => {
        const Icon = step.icon;
        const selected = step.id === active.id;
        return <li key={step.id}>
          <ErpPressable
            type="button"
            className="sds-workflow-step"
            aria-current={selected ? 'step' : undefined}
            disabled={disabled || step.disabled}
            title={step.disabledReason}
            onClick={() => onStepClick(step.id)}
          >
            <span className="sds-workflow-step-icon"><Icon className="size-4" /></span>
            <span>{step.label}</span>
          </ErpPressable>
        </li>;
      })}
    </ol>
  </nav>;
}

/** A mounted disclosure keeps draft values and opens when a hidden field becomes invalid. */
export function ErpDisclosure({
  title, children, expanded = false, open: controlledOpen, onOpenChange, indicator = 'text',
  className, hoverEffect = 'default', density = 'default', focusOnOpen = false,
}: React.PropsWithChildren<{
  title: React.ReactNode;
  expanded?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  indicator?: 'text' | 'chevron';
  className?: string;
  hoverEffect?: 'default' | 'shadow';
  density?: 'default' | 'compact';
  focusOnOpen?: boolean;
}>) {
  const [localOpen, setLocalOpen] = React.useState(expanded);
  const open = controlledOpen ?? localOpen;
  const changeOpen = (next: boolean) => {
    if (controlledOpen === undefined) setLocalOpen(next);
    onOpenChange?.(next);
  };
  const panelId = React.useId();
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const focusRequested = React.useRef(false);
  React.useEffect(() => { if (expanded) setLocalOpen(true); }, [expanded]);
  React.useEffect(() => {
    if (!open || !focusRequested.current) return;
    focusRequested.current = false;
    panel.current?.focus({ preventScroll: true });
    const behavior = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth';
    trigger.current?.scrollIntoView({ behavior, block: 'start', inline: 'nearest' });
  }, [open]);
  const titleId = focusOnOpen ? `${panelId}-title` : undefined;
  return <ErpCard className={cx('sds-disclosure', density === 'compact' ? 'p-1' : 'p-4 sm:p-5', hoverEffect === 'shadow' && 'sds-disclosure-shadow sds-neumorphic-interactive', className)}>
    <ErpPressable ref={trigger} type="button" variant="ghost" className={cx('sds-disclosure-trigger flex w-full items-center justify-between gap-4 px-4 py-3 text-right sm:px-5', focusOnOpen && 'scroll-mt-4')}
      aria-expanded={open} aria-controls={panelId} onClick={event => {
        focusRequested.current = focusOnOpen && !open;
        if (focusOnOpen && open) event.currentTarget.focus({ preventScroll: true });
        changeOpen(!open);
      }}>
      <span id={titleId} className="min-w-0 flex-1 break-words font-semibold">{title}</span>
      {indicator === 'chevron'
        ? <FaChevronDown aria-hidden="true" className={cx('shrink-0 text-sm sds-text-secondary', open && 'rotate-180')} />
        : <span className="shrink-0 text-xs text-[var(--sds-accent)]">{open ? 'بستن جزئیات' : 'نمایش جزئیات'}</span>}
    </ErpPressable>
    <div ref={panel} id={panelId} hidden={!open}
      role={focusOnOpen ? 'region' : undefined} aria-labelledby={titleId} tabIndex={focusOnOpen ? -1 : undefined}
      className={cx(density === 'compact' ? 'px-3 pb-3 pt-2' : 'pt-5', focusOnOpen && 'sds-disclosure-panel')}
      onInvalidCapture={() => { if (!open) changeOpen(true); }}>{children}</div>
  </ErpCard>;
}

export function ErpNeumorphicWorkflowProgress({
  currentStep,
  steps,
  ariaLabel,
  onStepClick,
  clickable = false,
}: {
  currentStep: number;
  steps: ErpNeumorphicWorkflowStep[];
  ariaLabel: string;
  onStepClick?: (step: number) => void;
  clickable?: boolean;
}) {
  const [mobilePickerOpen, setMobilePickerOpen] = React.useState(false);

  if (!steps.length) return null;

  const currentIndex = Math.max(0, steps.findIndex((step) => step.id === currentStep));
  const active = steps[currentIndex] ?? steps[0];
  const ActiveIcon = active.icon;
  const progress = ((currentIndex + 1) / steps.length) * 100;
  const mobileSummary = (
    <>
      <div className="flex items-center gap-3">
        <span className="sds-neumorphic-icon inline-flex h-11 w-11 shrink-0 items-center justify-center text-[var(--sds-accent)]">
          <ActiveIcon className="h-5 w-5 shrink-0" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs text-[var(--sds-text-secondary)]">
            مرحله {(currentIndex + 1).toLocaleString('fa-IR')} از {steps.length.toLocaleString('fa-IR')}
          </p>
          <h2 className="mt-1 truncate text-base font-bold text-[var(--sds-text-primary)]">
            {active.label}
          </h2>
        </div>
        {clickable && (
          <span className="shrink-0 text-xs font-semibold text-[var(--sds-accent)]">
            تغییر مرحله
          </span>
        )}
      </div>
      <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-[var(--sds-border-subtle)]">
        <div
          className="h-full rounded-full bg-[var(--sds-accent)] transition-[width] duration-[var(--sds-motion-standard)] motion-reduce:transition-none"
          style={{ width: `${progress}%` }}
        />
      </div>
    </>
  );

  const selectMobileStep = (step: number) => {
    setMobilePickerOpen(false);
    onStepClick?.(step);
  };

  return (
    <nav aria-label={ariaLabel} className="mb-4 sm:mb-6">
      {clickable ? (
        <ErpPressable
          type="button"
          aria-haspopup="dialog"
          aria-expanded={mobilePickerOpen}
          aria-label={`انتخاب مرحله ویرایش؛ مرحله فعلی ${active.label}`}
          onClick={() => setMobilePickerOpen(true)}
          variant="ghost"
          className="sds-neumorphic-card block min-h-11 w-full p-4 text-right sm:hidden"
        >
          {mobileSummary}
        </ErpPressable>
      ) : (
        <div className="sds-neumorphic-card p-4 sm:hidden">
          {mobileSummary}
        </div>
      )}

      <ol className="relative isolate hidden items-start sm:flex">
        {steps.map((step, index) => {
          const Icon = step.icon;
          const isActive = index === currentIndex;
          const completed = index < currentIndex;
          return (
            <li key={step.id} className="relative flex min-w-0 flex-1 flex-col items-center">
              {index > 0 && (
                <span
                  aria-hidden="true"
                  className={cx(
                    'absolute left-1/2 right-[-50%] top-[1.375rem] z-0 h-0.5 -translate-y-1/2',
                    completed || isActive
                      ? 'bg-[var(--sds-accent)]'
                      : 'bg-[var(--sds-border-default)]',
                  )}
                />
              )}
              <span className="relative z-20 h-11 w-11 shrink-0 rounded-full bg-[var(--sds-surface-panel)]">
                <ErpPressable
                  type="button"
                  aria-current={isActive ? 'step' : undefined}
                  disabled={!clickable || step.disabled}
                  title={step.disabledReason}
                  onClick={() => onStepClick?.(step.id)}
                  tone={isActive || completed ? 'primary' : 'neutral'}
                  variant={isActive ? 'solid' : completed ? 'soft' : 'outline'}
                  className="relative h-11 w-11 !rounded-full p-0 disabled:cursor-default disabled:opacity-100"
                >
                  {completed ? (
                    <FaCheck className="absolute left-1/2 top-1/2 h-4 w-4 shrink-0 -translate-x-1/2 -translate-y-1/2" />
                  ) : (
                    <Icon className="absolute left-1/2 top-1/2 h-4 w-4 shrink-0 -translate-x-1/2 -translate-y-1/2" />
                  )}
                  <span className="sr-only">{step.label}</span>
                </ErpPressable>
              </span>
              <span
                className={cx(
                  'mt-2 max-w-24 text-center text-xs',
                  isActive ? 'font-bold text-[var(--sds-accent)]' : 'text-[var(--sds-text-secondary)]',
                )}
              >
                {step.label}
              </span>
            </li>
          );
        })}
      </ol>

      <ErpSheet
        open={clickable && mobilePickerOpen}
        onClose={() => setMobilePickerOpen(false)}
        title="انتخاب مرحله ویرایش"
      >
        <div className="grid gap-2" dir="rtl">
          {steps.map((step, index) => {
            const Icon = step.icon;
            const isActive = step.id === active.id;
            return (
              <ErpPressable
                key={step.id}
                type="button"
                aria-current={isActive ? 'step' : undefined}
                disabled={step.disabled}
                title={step.disabledReason}
                onClick={() => selectMobileStep(step.id)}
                tone={isActive ? 'primary' : 'neutral'}
                variant={isActive ? 'soft' : 'outline'}
                className={cx(
                  'sds-neumorphic-interactive flex min-h-14 w-full items-center gap-3 px-4 py-3 text-right',
                  isActive
                    ? 'shadow-[var(--sds-neu-shadow-inset)]'
                    : 'shadow-[var(--sds-neu-shadow-small)]',
                )}
              >
                <span className="sds-neumorphic-icon inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-[var(--sds-border-subtle)]">
                  <Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-xs font-medium opacity-75">
                    مرحله {(index + 1).toLocaleString('fa-IR')}
                  </span>
                  <span className="mt-0.5 block truncate text-sm font-bold">{step.label}</span>
                </span>
                {isActive && <FaCheck className="h-4 w-4 shrink-0" aria-hidden="true" />}
              </ErpPressable>
            );
          })}
        </div>
      </ErpSheet>
    </nav>
  );
}

export function ErpNeumorphicWorkflowNavigation({
  primaryLabel,
  previousLabel,
  counterLabel,
  primaryIcon: PrimaryIcon,
  previousIcon: PreviousIcon,
  onPrimary,
  onPrevious,
  primaryDisabled = false,
  previousDisabled = false,
  pending = false,
  inline = false,
}: {
  primaryLabel: React.ReactNode;
  previousLabel: React.ReactNode;
  counterLabel: React.ReactNode;
  primaryIcon?: IconType;
  previousIcon: IconType;
  onPrimary: () => void;
  onPrevious: () => void;
  primaryDisabled?: boolean;
  previousDisabled?: boolean;
  pending?: boolean;
  inline?: boolean;
}) {
  return (
    <div className={cx('relative z-0 flex flex-wrap items-center justify-between gap-3',
      inline ? 'border-t border-[var(--sds-border-subtle)] px-4 py-2' : 'sds-neumorphic-card p-3')}>
      <ErpPressable
        type="button"
        dir="ltr"
        onClick={onPrimary}
        disabled={pending || primaryDisabled}
        aria-busy={pending}
        tone="primary"
        variant="solid"
        className={cx('inline-flex flex-nowrap items-center justify-center gap-2',
          inline ? 'min-w-0 max-w-full px-3 text-wrap' : 'min-w-32 whitespace-nowrap px-5')}
      >
        {(pending || PrimaryIcon) && <span className="relative inline-flex h-5 w-5 shrink-0 items-center justify-center">
          {pending ? <span className="absolute h-4 w-4 animate-spin rounded-full border-b-2 border-[var(--sds-text-inverse)] motion-reduce:animate-none" />
            : PrimaryIcon && <PrimaryIcon className="h-4 w-4 shrink-0" />}
        </span>}
        <span dir="rtl">{primaryLabel}</span>
      </ErpPressable>

      {!inline && <span className="order-3 w-full text-center text-xs text-[var(--sds-text-secondary)] sm:order-none sm:w-auto">
        {counterLabel}
      </span>}

      <ErpPressable
        type="button"
        dir="ltr"
        onClick={onPrevious}
        disabled={previousDisabled || (inline && pending)}
        variant="ghost"
        className={cx('inline-flex flex-nowrap items-center justify-center gap-2 whitespace-nowrap',
          inline ? 'px-2' : 'min-w-28 px-4')}
      >
        <span dir="rtl">{previousLabel}</span>
        <PreviousIcon className="h-4 w-4 shrink-0" />
      </ErpPressable>
    </div>
  );
}

export function ErpMotionSection({ children, className, delay = 0 }: WithChildren & { delay?: number }) {
  const reduceMotion = usePrefersReducedMotion();
  return (
    <motion.section
      className={className}
      initial={reduceMotion ? false : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: reduceMotion ? 0 : 0.24, delay: reduceMotion ? 0 : Math.min(delay, 0.16), ease: [0.22, 1, 0.36, 1] }}
    >
      {children}
    </motion.section>
  );
}

export function ErpSkeletonBlock({ className }: { className?: string }) {
  return <span aria-hidden="true" className={cx('sds-skeleton block rounded-xl', className)} />;
}

export function ErpSkeleton({ lines = 3, className, label = 'در حال بارگذاری', children }: {
  lines?: number;
  className?: string;
  label?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={cx('sds-card animate-pulse space-y-3 p-4 motion-reduce:animate-none', className)} role="status" aria-label={label}>
      <span className="sr-only">{label}</span>
      {children || (
        <>
          <ErpSkeletonBlock className="h-4 w-28 rounded-full" />
          {Array.from({ length: lines }).map((_, index) => (
            <ErpSkeletonBlock key={index} className={cx('h-11', index === lines - 1 && 'w-4/5')} />
          ))}
        </>
      )}
    </div>
  );
}

export function ErpInlineState({
  guidance, destination,
  kind,
  title,
  action,
  actions = [],
  className,
  appearance,
}: {
  guidance?: string | false;
  destination?: { id: string; label: string };
  kind: 'empty' | 'success' | 'error' | 'stale' | 'permission';
  title: React.ReactNode;
  action?: ErpAction;
  actions?: ErpAction[];
  className?: string;
  appearance?: 'complement';
}) {
  const notice = React.useRef<HTMLDivElement>(null);
  const [field, setField] = React.useState(false);
  const [help, setHelp] = React.useState(false);
  const [dashboard, setDashboard] = React.useState(false);
  const direct = action || actions[0];
  const text = typeof title === 'string' ? title : '';
  const guide = guidance !== false && (text || guidance || kind === 'error')
    ? issueGuidance(kind, text, direct?.label) : undefined;
  const auto = !direct && !destination && !!guide;
  React.useEffect(() => {
    if (!auto || !notice.current) return;
    setField(kind === 'error' && !!visibleInvalidField(notice.current));
    setDashboard(location.pathname.startsWith('/dashboard/') && !location.pathname.startsWith('/dashboard/support/'));
  });
  React.useEffect(() => { setHelp(false); }, [kind,text]);
  const hint = guidance || (auto && field ? 'مقدار مشخص‌شده را اصلاح کنید و دوباره بررسی کنید.' : guide?.hint);
  const jump = destination || (auto && field);
  const assistance: ErpAction | undefined = jump ? {
    label: destination?.label || 'رفتن به اولین خطا',
    onClick: () => {
      const target = destination ? document.getElementById(destination.id) : notice.current && visibleInvalidField(notice.current);
      if (target && !target.closest('[hidden],[inert]') && target.getClientRects().length) focusIssue(target);
      else setHelp(true);
    },
  } : auto ? {label:help ? 'بستن راهنما' : 'راهنمای پیگیری', onClick:()=>setHelp(value=>!value)} : undefined;
  const config = {
    empty: { Icon: FaInfoCircle, classes: 'sds-tone-neutral' },
    success: { Icon: FaCheck, classes: 'sds-tone-success' },
    error: { Icon: FaExclamationTriangle, classes: 'sds-tone-danger' },
    stale: { Icon: FaRedo, classes: 'sds-tone-warning' },
    permission: { Icon: FaInfoCircle, classes: 'sds-tone-neutral' },
  }[kind];
  const Icon = config.Icon;
  return (
    <div ref={notice} className={cx('sds-tone-surface flex min-h-12 flex-wrap items-center justify-between gap-3 border-y px-3 py-3 text-sm', config.classes,
      appearance === 'complement' && 'sds-complement-notice', className)} role={kind === 'error' ? 'alert' : 'status'}>
      <span className="inline-flex min-w-0 flex-[1_1_16rem] items-center gap-2 break-words font-semibold"><Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />{hint && hint !== text ? <span>{title}<span className="block text-xs font-normal leading-6">{hint}</span></span> : title}</span>
      {(assistance || action || actions.length > 0) && (
        <div className="flex min-w-0 max-w-full flex-wrap items-center justify-end gap-2">
          {assistance && <ErpButton {...assistance} size="compact" variant="ghost" />}
          {action && <ErpButton {...action} variant={action.variant || 'ghost'} className={cx('min-h-11 max-w-full', action.className)} />}
          {actions.map(item => (
            <ErpButton
              {...item}
              key={item.label}
              variant={item.variant || 'ghost'}
              className={cx('min-h-11 max-w-full', item.className)}
            />
          ))}
        </div>
      )}
      {help && assistance && <div className="basis-full space-y-2 border-t border-[var(--sds-border-subtle)] pt-2">
        <p>{guide?.steps || 'مورد پیدا نشد. وضعیت فعلی را از مسئول این بخش پیگیری کنید.'}</p>
        {dashboard && <ErpButton label="باز کردن پشتیبانی در برگهٔ جدید" size="compact" variant="outline"
          onClick={()=>{ window.open('/dashboard/support/new','_blank','noopener,noreferrer'); }} />}
        {jump && <ErpButton label="بستن راهنما" size="compact" variant="ghost" onClick={()=>setHelp(false)} />}
      </div>}
    </div>
  );
}

export function ErpActionMenu({ label, actions, portal = false, anchor }: {
  label: string;
  actions: ErpAction[];
  portal?: boolean;
  anchor?: ErpAnchoredActionTrigger;
}) {
  return portal || anchor ? <ErpFloatingActionMenu label={label} actions={actions} anchor={anchor} />
    : <ErpInlineActionMenu label={label} actions={actions} />;
}

function ErpInlineActionMenu({ label, actions }: { label: string; actions: ErpAction[] }) {
  const [open, setOpen] = React.useState(false);
  const glass = useErpGlassDropdowns();
  const reduceMotion = usePrefersReducedMotion();
  const rootRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div ref={rootRef} className="relative">
      <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} aria-label={label} className="sds-action sds-action-outline relative inline-flex h-11 w-11 items-center justify-center p-0">
        <FaEllipsisV aria-hidden="true" className="absolute left-1/2 top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2" />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div initial={reduceMotion ? false : { opacity: 0, scale: 0.97, y: -4 }}
            animate={{ opacity: 1, scale: 1, y: 0 }} exit={{ opacity: 0, scale: 0.97, y: -4 }}
            transition={{ duration: reduceMotion ? 0 : 0.16 }}
            data-erp-dropdown-material={glass ? 'glass' : undefined}
            className={cx('absolute left-0 z-40 mt-2 min-w-48 overflow-hidden rounded-xl border p-1.5',
              !glass && 'border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] shadow-xl dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)]')}>
            {glass && <ErpDropdownOptics />}
            {actions.map((action) => (
              <ErpButton
                {...action}
                key={action.label}
                onClick={() => {
                  setOpen(false);
                  action.onClick?.();
                }}
                variant="ghost"
                className="w-full justify-start border-0"
              />
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const ErpOverlayPortalContext = React.createContext<React.RefObject<HTMLElement | null> | null>(null);

export function ErpOverlayPortalProvider({ container, children }: React.PropsWithChildren<{
  container: React.RefObject<HTMLElement | null>;
}>) {
  return <ErpOverlayPortalContext.Provider value={container}>{children}</ErpOverlayPortalContext.Provider>;
}

export function useErpOverlayPortalContainer() {
  return React.useContext(ErpOverlayPortalContext);
}

export function ErpSheet({ open, onClose, title, children, footer, presentation = 'sheet', size = 'default', scope, dismissible = true, pending = false, returnFocusElement = null, appearance }: WithChildren & { open: boolean; onClose: () => void; title: React.ReactNode; footer?: React.ReactNode; presentation?: 'sheet' | 'modal' | 'bottom'; size?: 'default' | 'wide'; scope?: 'default' | 'workspace'; dismissible?: boolean; pending?: boolean; returnFocusElement?: HTMLElement | null; appearance?: 'form' | 'preview' }) {
  const [viewport, setViewport] = React.useState({ height: '100dvh', width: '100vw', top: '0px', left: '0px' });
  React.useEffect(() => {
    if (!open) return;
    const update = () => {
      // CSS zoom does not reduce dvh. Bound the scrollable dialog to the actual
      // visible viewport, including browser zoom and an on-screen keyboard.
      const zoom = readOverlayZoom();
      const visible = window.visualViewport;
      setViewport({ height: `${Math.min(window.innerHeight, visible?.height || window.innerHeight) / zoom}px`,
        width: `${Math.min(window.innerWidth, visible?.width || window.innerWidth) / zoom}px`,
        top: `${(visible?.offsetTop || 0) / zoom}px`, left: `${(visible?.offsetLeft || 0) / zoom}px` });
    };
    update();
    window.addEventListener('resize', update);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
    observer.observe(document.body, { attributes: true, attributeFilter: ['style', 'class'] });
    return () => {
      window.removeEventListener('resize', update); window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update); observer.disconnect();
    };
  }, [open]);
  const inheritedScope = useErpPresentationScope();
  const complementWarnings = useErpComplementWarnings();
  const glassMaterial = useErpGlassMaterial();
  const presentationScope = scope ?? inheritedScope;
  const childPresentationScope = inheritedScope === 'workspace' ? presentationScope : 'default';
  const [mounted, setMounted] = React.useState(false);
  const closeButtonRef = React.useRef<HTMLButtonElement>(null);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const overlayRootRef = React.useRef<HTMLDivElement>(null);
  const restoreFocusRef = React.useRef<HTMLElement | null>(null);
  const onCloseRef = React.useRef(onClose);
  const dismissibleRef = React.useRef(dismissible && !pending);
  const returnFocusElementRef = React.useRef(returnFocusElement);
  const titleId = React.useId();
  const reduceMotion = usePrefersReducedMotion();
  const isModal = presentation === 'modal';
  const isBottom = presentation === 'bottom';
  const effectiveDismissible = dismissible && !pending;
  React.useEffect(() => setMounted(true), []);
  React.useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  dismissibleRef.current = effectiveDismissible;
  returnFocusElementRef.current = returnFocusElement;
  React.useEffect(() => {
    if (!open || !mounted) return;
    restoreFocusRef.current = returnFocusElementRef.current || document.activeElement as HTMLElement;
    const restoreWorkflowForm = restoreFocusRef.current?.closest('form') ?? null;
    const closingOverlay = overlayRootRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const initialFocusTimer = window.setTimeout(() => {
      const firstFocusable = dialogRef.current?.querySelector<HTMLElement>('button:not([disabled]):not([tabindex="-1"]),a[href]:not([tabindex="-1"]),input:not([disabled]):not([tabindex="-1"]),select:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]):not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])');
      firstFocusable?.focus();
    }, 0);
    const onKeyDown = (event: KeyboardEvent) => {
      const overlayRoots = document.querySelectorAll<HTMLElement>('[data-erp-overlay-root]');
      if (event.key === 'Escape') {
        if (!event.defaultPrevented && overlayRoots.item(overlayRoots.length - 1) === overlayRootRef.current && dismissibleRef.current) onCloseRef.current();
        return;
      }
      const sheetRoots = document.querySelectorAll<HTMLElement>('[data-erp-sheet-root]');
      if (sheetRoots.item(sheetRoots.length - 1) !== overlayRootRef.current) return;
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = Array.from(dialogRef.current.querySelectorAll<HTMLElement>('button:not([disabled]):not([tabindex="-1"]),a[href]:not([tabindex="-1"]),input:not([disabled]):not([tabindex="-1"]),select:not([disabled]):not([tabindex="-1"]),textarea:not([disabled]):not([tabindex="-1"]),[tabindex]:not([tabindex="-1"])'));
      if (!focusable.length) return;
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(initialFocusTimer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', onKeyDown);
      restoreErpSheetWorkflowFocus(restoreFocusRef.current, restoreWorkflowForm, closingOverlay);
    };
  }, [open, mounted]);
  const sheet = (
    <ErpPresentationProvider scope={childPresentationScope}>
    <AnimatePresence>
      {open && (
        <div ref={overlayRootRef} data-erp-overlay-root data-erp-sheet-root data-erp-presentation={childPresentationScope}
          data-erp-material={glassMaterial || appearance === 'preview' ? 'glass' : undefined}
          data-erp-warning-palette={complementWarnings ? 'complement' : undefined}
          style={{ ...viewport, right: 'auto', bottom: 'auto', '--erp-overlay-viewport-height': viewport.height } as React.CSSProperties}
          className={`${presentationScope === 'workspace' ? 'sds-neumorphic-scope ' : ''}${presentationScope === 'workspace' && inheritedScope === 'workspace' ? 'sds-neumorphic-workflow-scope ' : ''}${isModal ? "fixed inset-0 z-[80] !m-0 flex items-center justify-center p-3 sm:p-4" : isBottom ? "fixed inset-0 z-[80] !m-0 flex items-end justify-center sm:p-4" : "fixed inset-0 z-[80] !m-0 flex items-end justify-center sm:items-stretch sm:justify-start"}`} role="presentation">
          <motion.button type="button" aria-label="بستن" tabIndex={isBottom ? -1 : undefined} disabled={!effectiveDismissible} onClick={onClose}
            className="absolute inset-0 bg-[var(--sds-surface-overlay)] backdrop-blur-sm disabled:cursor-wait"
            initial={reduceMotion ? false : { opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}
            transition={reduceMotion ? { duration: 0 } : undefined} />
          <motion.div
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-busy={pending || undefined}
            style={isModal ? { maxHeight: 'calc(var(--erp-overlay-viewport-height, 100dvh) - 1.5rem)' } : undefined}
            initial={reduceMotion ? false : isModal ? { opacity: 0, scale: 0.96, y: 12 } : { opacity: 0, y: 32 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={isModal ? { opacity: 0, scale: 0.97, y: 8 } : { opacity: 0, y: 24 }}
            transition={{ duration: reduceMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
            data-erp-sheet-appearance={appearance}
            className={isModal
              ? `relative z-10 flex max-h-full w-full flex-col overflow-hidden rounded-2xl border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] shadow-2xl dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)] ${size === 'wide' ? (appearance === 'preview' ? 'max-w-3xl' : 'max-w-6xl') : 'max-w-xl'}`
              : isBottom
                ? `relative z-10 flex max-h-[calc(var(--erp-overlay-viewport-height,100dvh)*0.85)] w-full flex-col overflow-hidden rounded-t-2xl border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] shadow-2xl dark:border-[var(--sds-border-strong)] sm:rounded-2xl ${size === 'wide' ? 'max-w-5xl' : 'max-w-xl'}`
                : "relative flex max-h-[calc(var(--erp-overlay-viewport-height,100dvh)*0.92)] w-full flex-col rounded-t-3xl border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] shadow-2xl dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)] sm:mr-auto sm:h-full sm:max-h-[var(--erp-overlay-viewport-height,100dvh)] sm:max-w-lg sm:rounded-none sm:rounded-r-3xl"}
          >
            <ErpOverlayPortalContext.Provider value={dialogRef}>
            <div className="flex min-h-16 shrink-0 items-center justify-between gap-2 border-b border-[var(--sds-border-default)] px-2 py-2 sm:px-4 dark:border-[var(--sds-border-strong)]">
              <h2 id={titleId} className="min-w-0 [overflow-wrap:anywhere] text-base font-bold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">{title}</h2>
              <button ref={closeButtonRef} type="button" disabled={!effectiveDismissible} onClick={onClose} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-[var(--sds-text-secondary)] outline-none transition hover:bg-[var(--sds-surface-subtle)] focus-visible:ring-2 focus-visible:ring-[var(--sds-accent)] disabled:cursor-wait disabled:opacity-50 dark:hover:bg-[var(--sds-surface-raised)]" aria-label="بستن"><FaTimes /></button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-4">
              <ErpPageHeadingContext.Provider value={false}>{children}</ErpPageHeadingContext.Provider>
            </div>
            {footer && <footer className="shrink-0 border-t border-[var(--sds-border-default)] p-4 dark:border-[var(--sds-border-strong)]">{footer}</footer>}
            </ErpOverlayPortalContext.Provider>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
    </ErpPresentationProvider>
  );
  return mounted ? createPortal(sheet, document.body) : null;
}

export * from './DashboardPrimitives';
export * from './NeumorphicPrimitives';
export * from './ErpWorkspaceLanding';
export { ErpDropdownOptics };
