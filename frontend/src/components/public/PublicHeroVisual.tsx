'use client';
import { useInView } from 'framer-motion';
import { useRef } from 'react';
import { FaCheck, FaFileContract, FaGem, FaTruck, FaUsers } from 'react-icons/fa';

const workflow = [
  { label: 'CRM', icon: FaUsers, text: 'پرونده مشتری' },
  { label: 'Contract', icon: FaFileContract, text: 'قرارداد فروش' },
  { label: 'Stone', icon: FaGem, text: 'کاتالوگ سنگ' },
  { label: 'Delivery', icon: FaTruck, text: 'تحویل و پرداخت' },
];

export function PublicHeroVisual() {
  const ref = useRef<HTMLDivElement>(null);
  const visible = useInView(ref);

  return (
    <div ref={ref} className="public-hero-visual" data-visible={visible}>
      <div className="public-visual-topbar">
        <span />
        <span />
        <span />
      </div>

      <div className="public-visual-layout grid grid-cols-1 gap-4">
        <div className="public-visual-panel">
          <div className="mb-5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold text-[var(--sds-accent)]">جریان قرارداد</p>
              <h2 className="mt-1 text-xl font-extrabold text-[var(--sds-text-primary)]">از مشتری تا تحویل</h2>
            </div>
            <span className="shrink-0 rounded-full bg-[var(--sds-success-surface)] px-3 py-1 text-xs font-bold text-[var(--sds-success)]">فعال</span>
          </div>

          <div className="relative space-y-3">
            <div className="public-workflow-line absolute right-5 top-6 h-[calc(100%-48px)] w-px bg-[var(--sds-surface-subtle)]" />
            {workflow.map((item, index) => {
              const Icon = item.icon;
              return (
                <div
                  key={item.label}
                  className="public-workflow-step relative flex items-center gap-3 rounded-lg border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] p-3 shadow-sm"
                  style={{ animationDelay: `${index * 0.1}s` }}
                >
                  <span className="z-10 flex h-10 w-10 items-center justify-center rounded-lg bg-[var(--sds-surface-raised)] text-[var(--sds-text-primary)]">
                    <Icon className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-bold text-[var(--sds-text-primary)]">{item.text}</p>
                    <p className="text-xs text-[var(--sds-text-secondary)]">مرحله {index + 1} از عملیات فروش</p>
                  </div>
                  <FaCheck className="h-4 w-4 text-[var(--sds-accent)]" />
                </div>
              );
            })}
          </div>
        </div>

        <div className="space-y-4">
          <div className="public-visual-panel">
            <p className="text-xs font-semibold text-[var(--sds-text-secondary)]">نمای سنگ و برش</p>
            <div className="mt-4 grid grid-cols-4 gap-2">
              {Array.from({ length: 12 }).map((_, index) => (
                <span
                  key={index}
                  className="public-stone-sample h-12 rounded-md border border-[var(--sds-border-default)] bg-[linear-gradient(135deg,#fafaf9,#d6d3d1_45%,#f5f5f4)]"
                  style={{ animationDelay: `${index * 0.04}s` }}
                />
              ))}
            </div>
          </div>

          <div className="public-visual-panel">
            <div className="flex flex-wrap items-center justify-between gap-1 text-sm">
              <span className="font-bold text-[var(--sds-text-primary)]">وضعیت عملیاتی</span>
              <span className="font-bold text-[var(--sds-accent)]">قابل پیگیری</span>
            </div>
            <div className="mt-4 h-2 overflow-hidden rounded-full bg-[var(--sds-surface-subtle)]">
              <div className="public-visual-progress h-full w-[58%] origin-right rounded-full bg-[var(--sds-accent)]" />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
