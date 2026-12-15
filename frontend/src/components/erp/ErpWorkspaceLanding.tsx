'use client';

import { useContext, useId, type ReactNode } from 'react';
import Link from 'next/link';
import { FaChevronLeft } from 'react-icons/fa';
import { ErpButton, ErpInlineState, ErpPageHeading, ErpPageHeadingContext, type ErpAction } from './index';

export function ErpWorkspaceLanding({ children, fill = false }: { children: ReactNode; fill?: boolean }) {
  return (
    <section className={`sds-workspace sds-landing w-full ${fill ? 'sds-landing-fill' : 'mx-auto max-w-7xl'}`}>
      {children}
    </section>
  );
}

export function ErpWorkspaceLandingHeader({
  title,
  backAction,
  primaryAction,
  secondaryActions = [],
}: {
  title?: string;
  backAction?: ErpAction;
  primaryAction: ErpAction;
  secondaryActions?: ErpAction[];
}) {
  const globalHeading = useContext(ErpPageHeadingContext);
  return (
    <header className="sds-landing-header" data-actions-only={(!title || !!globalHeading) && !backAction || undefined} data-erp-glass-field>
      {backAction && (
        <div className="sds-landing-toolbar">
          <ErpButton variant="outline" tone="neutral" {...backAction} />
        </div>
      )}
      {title && <ErpPageHeading className="sds-landing-title">{title}</ErpPageHeading>}
      <div className="sds-landing-actions">
        <ErpButton variant="glass" {...primaryAction} />
        {secondaryActions.map(action => <ErpButton key={action.href ?? action.label} variant="ghost" tone="neutral" {...action} />)}
      </div>
    </header>
  );
}

export function ErpWorkspaceLandingGroups({ children }: { children: ReactNode }) {
  return <div className="sds-landing-groups">{children}</div>;
}

export type ErpShortcut = {
  label: string;
  icon?: ErpAction['icon'];
  detail?: ReactNode;
  onClick?: () => void;
} & ({ href: string; disabled?: boolean } | { disabled: true; href?: never });

export function ErpShortcutLink({ href, label, icon: Icon, detail, disabled, onClick }: ErpShortcut) {
  const content = (
    <>
      {Icon && <Icon aria-hidden="true" className="sds-shortcut-icon" />}
      <span className="sds-shortcut-label">{label}</span>
      {detail != null && <span className="sds-shortcut-detail">{detail}</span>}
      {!disabled && <FaChevronLeft aria-hidden="true" className="sds-shortcut-chevron" />}
    </>
  );
  return disabled
    ? <span className="sds-shortcut-link" aria-disabled="true">{content}</span>
    : <Link href={href} onClick={onClick} className="sds-shortcut-link">{content}</Link>;
}

export function ErpShortcutGroup({
  title,
  items,
  error,
}: {
  title: string;
  items: readonly ErpShortcut[];
  error?: ReactNode;
}) {
  const titleId = useId();
  return (
    <section className="sds-shortcut-group" aria-labelledby={titleId}>
      <h2 id={titleId}>{title}</h2>
      <ul className="sds-shortcut-list">
        {error && <li><ErpInlineState kind="error" title={error} className="sds-shortcut-error" /></li>}
        {items.map(item => <li key={item.href ?? item.label}><ErpShortcutLink {...item} /></li>)}
      </ul>
    </section>
  );
}
