'use client';

import { ErpInput, ErpPressable, useErpOverlayPortalContainer, useErpPresentationScope } from '@/components/erp';
import React, { useState, useRef, useEffect, useMemo, useId } from 'react';
import { createPortal } from 'react-dom';
import { FaChevronDown, FaSearch, FaCheck } from 'react-icons/fa';
import { useErpComplementWarnings, useErpGlassDropdowns } from '@/components/erp/ErpPresentation';
import { ErpDropdownOptics } from '@/components/erp/ErpDropdownOptics';
import { dropdownSearchThreshold, normalizeDropdownSearch } from '@/components/erp/dropdownSearch';

export interface DropdownOption {
  value: string;
  label: string;
  disabled?: boolean;
  group?: string;
  icon?: React.ComponentType<{ className?: string }>;
}

interface EnhancedDropdownProps {
  id?: string;
  'aria-describedby'?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  options: DropdownOption[];
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  disabled?: boolean;
  searchable?: boolean;
  error?: string;
  label?: string;
  required?: boolean;
  maxHeight?: number;
  noOptionsText?: string;
  loading?: boolean;
  onSearchChange?: (query: string) => void;
  filterLocally?: boolean;
  triggerContext?: React.ReactNode;
  triggerClassName?: string;
  calendarOwned?: boolean;
}

export default function EnhancedDropdown({
  id,
  'aria-describedby': ariaDescribedBy,
  'aria-label': ariaLabel,
  'aria-invalid': ariaInvalid,
  options,
  value,
  onChange,
  placeholder = 'انتخاب کنید',
  className = '',
  disabled = false,
  searchable: searchOverride,
  error,
  label,
  required = false,
  maxHeight = 260,
  noOptionsText = 'گزینه‌ای پیدا نشد',
  loading = false,
  onSearchChange,
  filterLocally = true,
  triggerContext,
  triggerClassName = '',
  calendarOwned,
}: EnhancedDropdownProps) {
  const overlayPortalContainer = useErpOverlayPortalContainer();
  const presentationScope = useErpPresentationScope();
  const glass = useErpGlassDropdowns();
  const searchable = searchOverride ?? (!!onSearchChange || options.filter(option => option.value !== '').length >= dropdownSearchThreshold);
  const complementWarnings = useErpComplementWarnings();
  const [isOpen, setIsOpen] = useState(false);
  const listboxId = useId();
  const [searchTerm, setSearchTerm] = useState('');
  useEffect(() => { onSearchChange?.(searchTerm); }, [searchTerm, onSearchChange]);
  const [highlightedValue, setHighlightedValue] = useState<string | null>(null);
  const [portalPosition, setPortalPosition] = useState({
    anchor: 0,
    openAbove: false,
    left: 0,
    width: 0,
    maxHeight: 0,
    optionsMaxHeight: 0
  });

  const dropdownRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const close = React.useCallback(() => {
    setIsOpen(false);
    setSearchTerm('');
    setHighlightedValue(null);
  }, []);

  useEffect(() => {
    if (disabled) close();
  }, [disabled, close]);

  const filteredOptions = useMemo(() => {
    if (loading || disabled) return [];
    if (!filterLocally || !searchable || !searchTerm.trim()) {
      return options;
    }

    const q = normalizeDropdownSearch(searchTerm);
    return options.filter(
      (option) => normalizeDropdownSearch(option.label).includes(q) || normalizeDropdownSearch(option.value).includes(q)
    );
  }, [disabled, filterLocally, loading, options, searchTerm, searchable]);

  const groupedOptions = useMemo(() => {
    const groups: Record<string, DropdownOption[]> = Object.create(null);
    const ungrouped: DropdownOption[] = [];

    filteredOptions.forEach((option) => {
      if (option.group) {
        if (!groups[option.group]) {
          groups[option.group] = [];
        }
        groups[option.group].push(option);
      } else {
        ungrouped.push(option);
      }
    });

    return { groups, ungrouped };
  }, [filteredOptions]);

  const orderedOptions = useMemo(() => [
    ...groupedOptions.ungrouped, ...Object.values(groupedOptions.groups).flat(),
  ], [groupedOptions]);

  // Keep the identity, not a row number that a new response could reuse.
  const enabledOptions = orderedOptions.filter(option => !option.disabled);
  const activeIndex = orderedOptions.findIndex(option => option.value === highlightedValue && !option.disabled);
  const activeOption = orderedOptions[activeIndex];
  const activeId = activeOption ? `${listboxId}-option-${activeIndex}` : undefined;
  const name = ariaLabel || label || placeholder;

  useEffect(() => {
    if (!activeOption && highlightedValue !== null) setHighlightedValue(null);
  }, [activeOption, highlightedValue]);

  const selectedOption = options.find((option) => option.value === value);
  const displayValue = selectedOption ? selectedOption.label : '';

  const updatePortalPosition = React.useCallback(() => {
    if (!dropdownRef.current) {
      return;
    }

    const rect = dropdownRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      close();
      return;
    }
    // Bounding rectangles use viewport pixels while the fixed portal inherits CSS zoom.
    const zoom = [document.documentElement, document.body].reduce((scale, element) => {
      const value = Number.parseFloat(getComputedStyle(element).zoom);
      return scale * (Number.isFinite(value) && value > 0 ? value : 1);
    }, 1);
    const viewport = window.visualViewport;
    const viewportTop = (viewport?.offsetTop ?? 0) / zoom;
    const viewportBottom = viewportTop + (viewport?.height ?? window.innerHeight) / zoom;
    const viewportLeft = (viewport?.offsetLeft ?? 0) / zoom;
    const viewportWidth = (viewport?.width ?? window.innerWidth) / zoom;
    // Give narrow glass fields room for readable options without resizing the form.
    const preferredWidth = glass ? Math.max(rect.width / zoom, searchable ? 320 : 224) : rect.width / zoom;
    const dropdownWidth = Math.min(preferredWidth, Math.max(0, viewportWidth - 16));
    const searchHeight = searchable ? 68 : 0;
    const minOptionsHeight = 120;
    const requiredHeight = Math.min(maxHeight, searchHeight + minOptionsHeight);

    const spaceBelow = viewportBottom - rect.bottom / zoom - 16;
    const spaceAbove = rect.top / zoom - viewportTop - 16;
    const openAbove = spaceBelow < requiredHeight && spaceAbove > spaceBelow;

    // Anchor the near edge even when a short list shrinks further during a search.
    const anchor = openAbove
      ? Math.min(rect.top / zoom, viewportBottom) - 8
      : Math.max(rect.bottom / zoom, viewportTop) + 8;
    const anchorLeft = getComputedStyle(dropdownRef.current).direction === 'rtl'
      ? rect.right / zoom - dropdownWidth
      : rect.left / zoom;
    const left = Math.max(viewportLeft + 8, Math.min(anchorLeft, viewportLeft + viewportWidth - dropdownWidth - 8));

    // Keep the scrollport on the same CSS pixel grid as clientHeight and offsetTop.
    // A fractional last pixel can clip the highlighted row at double zoom in WebKit.
    const availableHeight = Math.max(0, Math.floor(Math.min(maxHeight, openAbove ? spaceAbove : spaceBelow)));
    const optionsMaxHeight = Math.max(0, availableHeight - searchHeight);

    setPortalPosition({
      anchor,
      openAbove,
      left,
      width: dropdownWidth,
      maxHeight: availableHeight,
      optionsMaxHeight
    });
  }, [close, glass, maxHeight, searchable]);

  React.useLayoutEffect(() => {
    if (!isOpen) {
      return;
    }

    // A glass dialog establishes a containing block for fixed descendants.
    // Keep the listbox inside the dialog for focus while positioning it in the top layer.
    if (portalRef.current?.popover === 'manual') portalRef.current.showPopover();
    updatePortalPosition();

    const handleOutside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !dropdownRef.current?.contains(target) && !portalRef.current?.contains(target)) {
        close();
      }
    };

    const handleResize = () => updatePortalPosition();
    const handleScroll = (event: Event) => {
      if (event.target instanceof Node && portalRef.current?.contains(event.target)) return;
      updatePortalPosition();
    };

    document.addEventListener('pointerdown', handleOutside, true);
    document.addEventListener('focusin', handleOutside, true);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    const viewport = searchable ? window.visualViewport : undefined;
    viewport?.addEventListener('resize', handleResize);
    viewport?.addEventListener('scroll', handleScroll);

    return () => {
      document.removeEventListener('pointerdown', handleOutside, true);
      document.removeEventListener('focusin', handleOutside, true);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
      viewport?.removeEventListener('resize', handleResize);
      viewport?.removeEventListener('scroll', handleScroll);
    };
  }, [close, isOpen, searchable, updatePortalPosition]);

  React.useLayoutEffect(() => {
    if (isOpen && searchable) searchRef.current?.focus({ preventScroll: true });
  }, [isOpen, searchable]);

  const restoreFocus = () => dropdownRef.current?.focus({ preventScroll: true });

  const handleOptionSelect = (option: DropdownOption) => {
    if (!isOpen || loading || disabled || option.disabled) return;
    restoreFocus();
    close();
    onChange(option.value);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (disabled || e.nativeEvent.isComposing) return;
    if (!isOpen) {
      if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
      case 'ArrowUp': {
        e.preventDefault();
        const count = enabledOptions.length;
        if (!count) return;
        const index = enabledOptions.indexOf(activeOption);
        const next = e.key === 'ArrowDown' ? (index + 1) % count : (index <= 0 ? count - 1 : index - 1);
        setHighlightedValue(enabledOptions[next].value);
        break;
      }
      case 'Enter':
        e.preventDefault();
        if (activeOption) handleOptionSelect(activeOption);
        break;
      case 'Tab':
        // Native Tab must resume from the field, not from the portal at the end of the document.
        restoreFocus();
        close();
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        restoreFocus();
        close();
        break;
    }
  };

  const renderOptionLabel = ({ icon: Icon, label }: DropdownOption) => Icon ? (
    <span className="flex min-w-0 items-center gap-2 text-start">
      <span aria-hidden="true"><Icon className="size-4 shrink-0" /></span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </span>
  ) : <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>;

  const renderOption = (option: DropdownOption, index: number) => (
    <ErpPressable
      key={option.value}
      id={`${listboxId}-option-${index}`}
      onMouseDown={event => event.preventDefault()}
      onClick={() => handleOptionSelect(option)}
      disabled={option.disabled}
      tabIndex={-1}
      role="option"
      aria-selected={value === option.value}
      data-highlighted={activeIndex === index || undefined}
      className={`flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 text-start rounded-lg px-3 py-2 text-sm transition-colors ${
        option.disabled
          ? 'cursor-not-allowed sds-text-muted opacity-60'
          : activeIndex === index
          ? 'bg-[var(--sds-accent-soft)] text-[var(--sds-accent)]'
          : 'sds-text-primary hover:bg-[var(--sds-surface-subtle)]'
      }`}
    >
      {renderOptionLabel(option)}
      {value === option.value && <FaCheck className="shrink-0 text-[var(--sds-accent)] text-sm" />}
    </ErpPressable>
  );

  const renderOptions = () => {
    let offset = groupedOptions.ungrouped.length;
    return (
      <>
        {groupedOptions.ungrouped.map(renderOption)}
        {Object.entries(groupedOptions.groups).map(([groupName, groupOptions]) => {
          const start = offset;
          offset += groupOptions.length;
          return (
            <div key={groupName} role="group" aria-label={groupName}>
              <div aria-hidden="true" className="px-3 py-2 text-xs font-semibold sds-text-muted">{groupName}</div>
              {groupOptions.map((option, index) => renderOption(option, start + index))}
            </div>
          );
        })}
      </>
    );
  };

  React.useLayoutEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[data-highlighted]');
    if (!list || !row || !activeId) return;
    // Scroll only the option pane. Moving the document would also move the anchor.
    const reveal = (behavior: ScrollBehavior) => {
      const top = row.offsetTop - list.scrollTop;
      const bottom = top + row.offsetHeight - list.clientHeight;
      const delta = top < 0 ? top : Math.max(0, bottom);
      // An instant scroll to the current position cancels any animation still in flight.
      list.scrollTo({ top: list.scrollTop + delta, behavior: delta ? behavior : 'instant' });
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      reveal('instant');
      return;
    }
    // When keys change direction within one frame, only scroll to the last target.
    const frame = requestAnimationFrame(() => reveal('smooth'));
    return () => cancelAnimationFrame(frame);
  }, [activeId, portalPosition.optionsMaxHeight]);

  return (
    <div className={`relative ${className}`}>
      {label && (
        <label className="mb-1 block text-xs font-semibold sds-text-secondary ">
          {label}
          {required && <span className="text-[var(--sds-danger)] mr-1">*</span>}
        </label>
      )}

      <div className="relative">
        <ErpPressable
          id={id}
          ref={dropdownRef}
          data-erp-dropdown-trigger={glass ? 'glass' : undefined}
          className={`sds-field flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-3 pl-10 ${
            disabled
              ? 'cursor-not-allowed opacity-55'
              : 'hover:border-[var(--sds-accent)]'
          } ${error ? 'border-[var(--sds-danger)]' : ''} ${
            isOpen ? 'border-[var(--sds-accent)] ring-2 ring-[var(--sds-focus-ring)]' : ''
          } ${triggerClassName}`}
          onClick={event => {
            // WebKit can leave focus outside a button activated by touch.
            if (isOpen) return close();
            event.currentTarget.focus({ preventScroll: true });
            setIsOpen(true);
          }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          tabIndex={disabled ? -1 : 0}
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={isOpen && !searchable ? activeId : undefined}
          aria-haspopup="listbox"
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-required={required || undefined}
          aria-label={name}
        >
          <div className={`flex min-w-0 flex-1 items-center ${triggerContext ? 'gap-2 text-start' : ''}`}>
            {triggerContext && <span className="sds-text-secondary shrink-0 whitespace-nowrap text-xs">{triggerContext}</span>}
            <span className={`truncate ${displayValue ? 'sds-text-primary ' : 'sds-text-muted '}`}>
              {displayValue || placeholder}
            </span>
          </div>

          <div className="absolute left-3 top-1/2 flex -translate-y-1/2 items-center">
            <FaChevronDown className={`text-xs sds-text-muted motion-safe:transition-transform motion-safe:duration-200 ${isOpen ? 'rotate-180' : ''}`} />
          </div>
        </ErpPressable>

      </div>

      {error && <p className="mt-1 text-xs text-[var(--sds-danger)]">{error}</p>}

      {isOpen &&
        typeof window !== 'undefined' &&
        createPortal(
          <div
            ref={portalRef}
            popover={overlayPortalContainer ? 'manual' : undefined}
            data-erp-overlay-root
            data-erp-presentation={presentationScope}
            data-erp-dropdown-material={glass ? 'glass' : undefined}
            data-erp-warning-palette={complementWarnings ? 'complement' : undefined}
            data-persian-calendar-owned-overlay={calendarOwned ? 'true' : undefined}
            onKeyDown={handleKeyDown}
            data-erp-select-overlay
            className={`enhanced-dropdown-portal fixed z-[99999] overflow-hidden rounded-[var(--sds-radius-dialog)] border p-1 ${glass ? '' : 'border-[var(--sds-border-default)] bg-[var(--sds-dropdown-surface)] shadow-[var(--sds-shadow-raised)]'} ${presentationScope === 'workspace' ? 'sds-neumorphic-scope sds-neumorphic-workflow-scope' : ''}`}
            style={{
              margin: 0,
              right: 'auto',
              bottom: portalPosition.openAbove ? `calc(100% - ${portalPosition.anchor}px)` : 'auto',
              top: portalPosition.openAbove ? 'auto' : portalPosition.anchor,
              left: `${portalPosition.left}px`,
              width: `${portalPosition.width}px`,
              maxHeight: `${portalPosition.maxHeight}px`,
              transform: 'none'
            }}
          >
            {glass && <ErpDropdownOptics />}
            {searchable && (
              <div className="sds-dropdown-search border-b p-2">
                <div className="relative">
                  <FaSearch className="absolute right-3 top-1/2 -translate-y-1/2 text-sm sds-text-muted" />
                  <ErpInput
                    ref={searchRef}
                    type="text"
                    value={searchTerm}
                    onChange={(e) => { setSearchTerm(e.target.value); setHighlightedValue(null); }}
                    placeholder="جستجو..."
                    aria-label="جستجوی گزینه‌ها"
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeId}
                    className="pr-10"
                  />
                </div>
              </div>
            )}

            <div
              ref={listRef}
              id={listboxId}
              role="listbox"
              aria-label={name}
              aria-busy={loading || undefined}
              data-erp-dropdown-material={glass ? 'glass' : undefined}
              className="sds-dropdown-options relative min-h-0 space-y-0.5 overflow-x-hidden overflow-y-auto overscroll-contain"
              style={{ maxHeight: `${portalPosition.optionsMaxHeight}px` }}
              onWheelCapture={(e) => e.stopPropagation()}
            >
              {renderOptions()}
            </div>
            {(loading || !filteredOptions.length) && (
              <div role="status" className="overflow-y-auto p-4 text-center text-sm sds-text-muted">
                {loading && <div aria-hidden="true" className="mx-auto mb-2 h-6 w-6 rounded-full border-2 border-[var(--sds-accent)] border-t-transparent motion-safe:animate-spin motion-reduce:hidden" />}
                {loading ? 'در حال دریافت…' : noOptionsText}
              </div>
            )}
          </div>,
          overlayPortalContainer?.current || document.body
        )}
    </div>
  );
}
