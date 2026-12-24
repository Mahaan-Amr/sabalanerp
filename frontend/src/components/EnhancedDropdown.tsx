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
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [portalPosition, setPortalPosition] = useState({
    top: 0,
    left: 0,
    width: 0,
    maxHeight: 0,
    optionsMaxHeight: 0
  });

  const dropdownRef = useRef<HTMLButtonElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const filteredOptions = useMemo(() => {
    if (!filterLocally || !searchable || !searchTerm.trim()) {
      return options;
    }

    const q = normalizeDropdownSearch(searchTerm);
    return options.filter(
      (option) => normalizeDropdownSearch(option.label).includes(q) || normalizeDropdownSearch(option.value).includes(q)
    );
  }, [filterLocally, options, searchTerm, searchable]);

  const groupedOptions = useMemo(() => {
    const groups: Record<string, DropdownOption[]> = {};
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

  const keyboardOptions = useMemo(() => [
    ...groupedOptions.ungrouped, ...Object.values(groupedOptions.groups).flat(),
  ], [groupedOptions]);

  const selectedOption = options.find((option) => option.value === value);
  const displayValue = selectedOption ? selectedOption.label : '';

  const updatePortalPosition = React.useCallback(() => {
    if (!dropdownRef.current) {
      return;
    }

    const rect = dropdownRef.current.getBoundingClientRect();
    if (!rect.width || !rect.height) {
      setIsOpen(false);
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

    let top = openAbove ? rect.top / zoom - Math.min(maxHeight, spaceAbove) - 8 : rect.bottom / zoom + 8;
    const anchorLeft = getComputedStyle(dropdownRef.current).direction === 'rtl'
      ? rect.right / zoom - dropdownWidth
      : rect.left / zoom;
    const left = Math.max(viewportLeft + 8, Math.min(anchorLeft, viewportLeft + viewportWidth - dropdownWidth - 8));

    const availableHeight = Math.max(0, Math.min(maxHeight, openAbove ? spaceAbove : spaceBelow));
    const optionsMaxHeight = Math.max(0, availableHeight - searchHeight);

    top = Math.max(top, viewportTop + 8);

    setPortalPosition({
      top,
      left,
      width: dropdownWidth,
      maxHeight: availableHeight,
      optionsMaxHeight
    });
  }, [glass, maxHeight, searchable]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }

    // A glass dialog establishes a containing block for fixed descendants.
    // Keep the listbox inside the dialog for focus while positioning it in the top layer.
    if (portalRef.current?.popover === 'manual') portalRef.current.showPopover();
    updatePortalPosition();

    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        dropdownRef.current &&
        !dropdownRef.current.contains(target) &&
        portalRef.current &&
        !portalRef.current.contains(target)
      ) {
        setIsOpen(false);
        setSearchTerm('');
        setHighlightedIndex(-1);
      }
    };

    const handleResize = () => updatePortalPosition();
    const handleScroll = () => updatePortalPosition();

    document.addEventListener('mousedown', handleClickOutside);
    window.addEventListener('resize', handleResize);
    window.addEventListener('scroll', handleScroll, true);
    const viewport = searchable ? window.visualViewport : undefined;
    viewport?.addEventListener('resize', handleResize);
    viewport?.addEventListener('scroll', handleScroll);

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('scroll', handleScroll, true);
      viewport?.removeEventListener('resize', handleResize);
      viewport?.removeEventListener('scroll', handleScroll);
    };
  }, [isOpen, searchable, updatePortalPosition]);

  useEffect(() => {
    if (!isOpen || !searchable) return;
    const timer = window.setTimeout(() => searchRef.current?.focus({ preventScroll: true }), 50);
    return () => window.clearTimeout(timer);
  }, [isOpen, searchable]);

  const handleOptionSelect = (optionValue: string) => {
    if (glass) dropdownRef.current?.focus({ preventScroll: true });
    onChange(optionValue);
    setIsOpen(false);
    setSearchTerm('');
    setHighlightedIndex(-1);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowDown') {
        e.preventDefault();
        setIsOpen(true);
      }
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        setHighlightedIndex((prev) => (prev < keyboardOptions.length - 1 ? prev + 1 : 0));
        break;
      case 'ArrowUp':
        e.preventDefault();
        setHighlightedIndex((prev) => (prev > 0 ? prev - 1 : keyboardOptions.length - 1));
        break;
      case 'Enter':
        e.preventDefault();
        if (highlightedIndex >= 0 && keyboardOptions[highlightedIndex] && !keyboardOptions[highlightedIndex].disabled) {
          handleOptionSelect(keyboardOptions[highlightedIndex].value);
        }
        break;
      case 'Escape':
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
        setSearchTerm('');
        setHighlightedIndex(-1);
        window.requestAnimationFrame(() => dropdownRef.current?.focus());
        break;
      default:
        break;
    }
  };

  const renderOptionLabel = ({ icon: Icon, label }: DropdownOption) => Icon ? (
    <span className="flex min-w-0 items-center gap-2 text-start">
      <span aria-hidden="true"><Icon className="size-4 shrink-0" /></span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
    </span>
  ) : <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>;

  const renderOptions = () => {
    if (loading) {
      return (
        <div className="p-4 text-center text-sm sds-text-muted ">
          <div className="animate-spin w-6 h-6 border-2 border-[var(--sds-accent)] border-t-transparent rounded-full mx-auto mb-2" />
          در حال دریافت…
        </div>
      );
    }

    if (filteredOptions.length === 0) {
      return <div className="p-4 text-center text-sm sds-text-muted ">{noOptionsText}</div>;
    }

    return (
      <div>
        {groupedOptions.ungrouped.map((option, index) => (
          <ErpPressable
              key={option.value}
              id={`${listboxId}-option-${index}`}
            ref={(el) => {
              optionRefs.current[index] = el;
            }}
            onClick={() => !option.disabled && handleOptionSelect(option.value)}
            disabled={option.disabled}
            tabIndex={-1}
            role="option"
            aria-selected={value === option.value}
            data-highlighted={highlightedIndex === index || undefined}
            className={`flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 text-start rounded-lg px-3 py-2 text-sm transition-colors ${
              option.disabled
                ? 'cursor-not-allowed sds-text-muted opacity-60 '
                : highlightedIndex === index
                ? 'bg-[var(--sds-accent-soft)] text-[var(--sds-accent)] dark:bg-[var(--sds-accent-soft)] '
                : 'sds-text-primary hover:bg-[var(--sds-surface-subtle)]'
            }`}
          >
            {renderOptionLabel(option)}
            {value === option.value && <FaCheck className="shrink-0 text-[var(--sds-accent)] text-sm" />}
          </ErpPressable>
        ))}

        {Object.entries(groupedOptions.groups).map(([groupName, groupOptions]) => (
          <div key={groupName}>
            <div className="px-3 py-2 text-xs font-semibold sds-text-muted ">{groupName}</div>
            {groupOptions.map((option, index) => {
              const globalIndex =
                groupedOptions.ungrouped.length +
                Object.entries(groupedOptions.groups)
                  .slice(0, Object.keys(groupedOptions.groups).indexOf(groupName))
                  .reduce((acc, [, opts]) => acc + opts.length, 0) +
                index;

              return (
                <ErpPressable
                  key={option.value}
                  id={`${listboxId}-option-${globalIndex}`}
                  ref={(el) => {
                    optionRefs.current[globalIndex] = el;
                  }}
                  onClick={() => !option.disabled && handleOptionSelect(option.value)}
                  disabled={option.disabled}
                  tabIndex={-1}
                  role="option"
                  aria-selected={value === option.value}
                  data-highlighted={highlightedIndex === globalIndex || undefined}
                  className={`flex min-h-10 w-full cursor-pointer items-center justify-between gap-2 text-start rounded-lg px-3 py-2 text-sm transition-colors ${
                    option.disabled
                      ? 'cursor-not-allowed sds-text-muted opacity-60 '
                      : highlightedIndex === globalIndex
                      ? 'bg-[var(--sds-accent-soft)] text-[var(--sds-accent)] dark:bg-[var(--sds-accent-soft)] '
                      : 'sds-text-primary hover:bg-[var(--sds-surface-subtle)]'
                  }`}
                >
                  {renderOptionLabel(option)}
                  {value === option.value && <FaCheck className="shrink-0 text-[var(--sds-accent)] text-sm" />}
                </ErpPressable>
              );
            })}
          </div>
        ))}
      </div>
    );
  };

  useEffect(() => {
    if (highlightedIndex >= 0 && optionRefs.current[highlightedIndex]) {
      optionRefs.current[highlightedIndex]?.scrollIntoView({
        block: 'nearest',
        behavior: 'smooth'
      });
    }
  }, [highlightedIndex]);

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
            if (glass && !isOpen) event.currentTarget.focus({ preventScroll: true });
            if (isOpen) { setSearchTerm(''); setHighlightedIndex(-1); }
            setIsOpen(!isOpen);
          }}
          onKeyDown={handleKeyDown}
          disabled={disabled}
          role="combobox"
          aria-expanded={isOpen}
          aria-controls={listboxId}
          aria-activedescendant={isOpen && highlightedIndex >= 0 ? `${listboxId}-option-${highlightedIndex}` : undefined}
          aria-haspopup="listbox"
          aria-describedby={ariaDescribedBy}
          aria-invalid={ariaInvalid}
          aria-required={required || undefined}
          aria-label={ariaLabel || label || placeholder}
        >
          <div className={`flex min-w-0 flex-1 items-center ${triggerContext ? 'gap-2 text-start' : ''}`}>
            {triggerContext && <span className="sds-text-secondary shrink-0 whitespace-nowrap text-xs">{triggerContext}</span>}
            <span className={`truncate ${displayValue ? 'sds-text-primary ' : 'sds-text-muted '}`}>
              {displayValue || placeholder}
            </span>
          </div>

          <div className="absolute left-3 top-1/2 flex -translate-y-1/2 items-center">
            <FaChevronDown className={`text-xs sds-text-muted transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`} />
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
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel || label || placeholder}
            className={`enhanced-dropdown-portal fixed z-[99999] overflow-hidden rounded-[var(--sds-radius-dialog)] border p-1 ${glass ? '' : 'border-[var(--sds-border-default)] bg-[var(--sds-dropdown-surface)] shadow-[var(--sds-shadow-raised)]'} ${presentationScope === 'workspace' ? 'sds-neumorphic-scope sds-neumorphic-workflow-scope' : ''}`}
            style={{
              margin: 0,
              right: 'auto',
              bottom: 'auto',
              top: `${portalPosition.top}px`,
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
                    onChange={(e) => { setSearchTerm(e.target.value); setHighlightedIndex(-1); }}
                    placeholder="جستجو..."
                    aria-label="جستجوی گزینه‌ها"
                    className="pr-10"
                  />
                </div>
              </div>
            )}

            <div
              className="min-h-0 space-y-0.5 overflow-x-hidden overflow-y-auto overscroll-contain"
              style={{ maxHeight: `${portalPosition.optionsMaxHeight}px` }}
              onWheelCapture={(e) => e.stopPropagation()}
            >
              {renderOptions()}
            </div>
          </div>,
          overlayPortalContainer?.current || document.body
        )}
    </div>
  );
}
