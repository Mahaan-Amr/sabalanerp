'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { FaBars, FaTimes } from 'react-icons/fa';
import { ErpPressable } from '@/components/erp';
import { publicNavigation } from './publicNavigation';

const subtitle = 'سامانه عملیات دیجیتال سنگ سبلان';

export function PublicHeader() {
  const [open, setOpen] = useState(false);
  const navigation = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open || !trigger.current) return;
    const dismissOutside = (event: Event) => {
      if (!navigation.current?.contains(event.target as Node)) setOpen(false);
    };
    // A container resize can switch to desktop navigation without a window resize.
    const observer = new ResizeObserver(([entry]) => {
      if (!entry.contentRect.width) setOpen(false);
    });
    observer.observe(trigger.current);
    document.addEventListener('pointerdown', dismissOutside);
    document.addEventListener('focusin', dismissOutside);
    return () => {
      observer.disconnect();
      document.removeEventListener('pointerdown', dismissOutside);
      document.removeEventListener('focusin', dismissOutside);
    };
  }, [open]);

  return (
    <header className="public-header">
      <div className="public-container public-header-row">
        <Link href="/" className="flex min-w-0 items-center gap-3" aria-label="سبلان ERP">
          <span className="h-11 w-11 shrink-0 overflow-hidden rounded-full border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] shadow-sm">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/brand/logo-project.png" alt="" className="h-full w-full object-cover" />
          </span>
          <span className="public-brand-copy min-w-0">
            <span className="block text-base font-extrabold text-[var(--sds-text-primary)]">سبلان ERP</span>
            <span className="public-brand-subtitle text-xs font-medium text-[var(--sds-text-secondary)]">{subtitle}</span>
          </span>
        </Link>

        <div ref={navigation} className="public-navigation" onKeyDown={event => {
          if (open && event.key === 'Escape') {
            event.preventDefault();
            setOpen(false);
            trigger.current?.focus();
          }
        }}>
          <ErpPressable
            ref={trigger}
            className="public-menu-toggle"
            aria-label={open ? 'بستن منوی اصلی' : 'باز کردن منوی اصلی'}
            aria-expanded={open}
            aria-controls="public-navigation"
            onClick={event => {
              event.currentTarget.focus({ preventScroll: true });
              setOpen(value => !value);
            }}
          >
            {open ? <FaTimes aria-hidden /> : <FaBars aria-hidden />}
          </ErpPressable>
          <nav id="public-navigation" className="public-nav" aria-label="ناوبری اصلی">
            <p className="public-menu-subtitle text-xs text-[var(--sds-text-secondary)]">{subtitle}</p>
            {publicNavigation.map(item => (
              <Link key={item.href} href={item.href} className="public-nav-link" onClick={() => setOpen(false)}>
                {item.label}
              </Link>
            ))}
          </nav>
        </div>

        <Link href="/login" aria-label="ورود به سامانه" className="public-button public-button-primary">
          ورود<span className="public-login-extra">&nbsp;به سامانه</span>
        </Link>
      </div>
    </header>
  );
}
