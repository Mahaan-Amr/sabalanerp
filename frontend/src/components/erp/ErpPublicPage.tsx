'use client';

import React from 'react';
import { ThemeToggle } from '@/components/ThemeToggle';
import { ErpPresentationProvider } from './ErpPresentation';
import { ErpWorkspaceLanding } from './ErpWorkspaceLanding';

export function ErpPublicPage({ title, children, actions, compact = false }: React.PropsWithChildren<{
  title: string;
  actions?: React.ReactNode;
  compact?: boolean;
}>) {
  return (
    <ErpPresentationProvider scope="workspace" glassMaterial glassDropdowns complementWarnings>
      <main dir="rtl" lang="fa" data-erp-material="glass" data-erp-warning-palette="complement"
        className="sds-workspace sds-text-primary flex min-h-screen flex-col">
        <ErpWorkspaceLanding fill>
          <header className="sds-landing-header" data-erp-glass-field>
            <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-4 py-2">
              <div className="flex min-w-0 items-center gap-3">
                <img src="/brand/logo-project.png" alt="" width="48" height="48" className="rounded-xl" />
                <div className="min-w-0">
                  <p className="sds-text-secondary text-sm">سبلان</p>
                  <h1 className="sds-landing-title break-words">{title}</h1>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">{actions}<ThemeToggle /></div>
            </div>
          </header>
          <div className={`mx-auto w-full space-y-4 px-3 py-5 sm:px-6 sm:py-8 ${compact ? 'max-w-xl' : 'max-w-5xl'}`}>
            {children}
          </div>
        </ErpWorkspaceLanding>
      </main>
    </ErpPresentationProvider>
  );
}
