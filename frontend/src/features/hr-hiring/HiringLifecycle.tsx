import { ErpBadge, ErpGlassWorkflowProgress, ErpSection, type ErpTone } from '@/components/erp';
import type { IconType } from "react-icons";
import {
  FaBan,
  FaCheck,
  FaCircle,
  FaClock,
  FaExclamation,
  FaLock,
} from "react-icons/fa";
import {
  hiringLifecycleStatusLabel,
  selectedHiringPhase,
  type HiringLifecycleProjection,
  type HiringLifecycleStatus,
} from "./hiringLifecycleViewModel";

const statusTone: Record<HiringLifecycleStatus, ErpTone> = {
  COMPLETED: 'success', ACTION_REQUIRED: 'primary', WAITING: 'warning',
  BLOCKED: 'danger', PAUSED: 'info', UPCOMING: 'neutral', ENDED: 'neutral',
};

const statusIcon: Record<HiringLifecycleStatus, IconType> = {
  COMPLETED: FaCheck,
  ACTION_REQUIRED: FaExclamation,
  WAITING: FaClock,
  BLOCKED: FaLock,
  PAUSED: FaBan,
  UPCOMING: FaCircle,
  ENDED: FaBan,
};

export function HiringLifecycle({
  projection,
  selectedPhaseId,
  onSelect,
}: {
  projection: HiringLifecycleProjection;
  selectedPhaseId: string;
  onSelect: (phaseId: string) => void;
}) {
  const focused = selectedHiringPhase(projection, selectedPhaseId);
  return (
    <ErpSection title="مسیر جذب و شروع همکاری">
      <p className="sds-text-secondary mb-4 text-sm">
        مرحلهٔ جاری پرونده {projection.currentPhaseNumber.toLocaleString("fa-IR")} از {projection.totalPhases.toLocaleString("fa-IR")}
        {" · "}{projection.phases.find(phase => phase.id === projection.currentPhaseId)?.title}
      </p>
      <ErpGlassWorkflowProgress
        ariaLabel="مراحل جذب"
        currentStep={focused.number}
        steps={projection.phases.map(phase => ({
          id: phase.number,
          label: `${phase.number.toLocaleString('fa-IR')}. ${phase.title} · ${hiringLifecycleStatusLabel[phase.status]}`,
          icon: statusIcon[phase.status],
        }))}
        onStepClick={number => {
          const phase = projection.phases.find(item => item.number === number);
          if (phase) onSelect(phase.id);
        }}
      />

      <div
        className="mt-4 border-t border-[var(--sds-border-default)] pt-4 dark:border-[var(--sds-border-strong)]"
        aria-live="polite"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-black text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
            {focused.title}
          </h2>
          <ErpBadge tone={statusTone[focused.status]}>{hiringLifecycleStatusLabel[focused.status]}</ErpBadge>
          <span className="text-xs font-bold text-[var(--sds-text-secondary)]">
            {focused.requiredComplete.toLocaleString("fa-IR")} از{" "}
            {focused.requiredTotal.toLocaleString("fa-IR")} مورد الزامی
          </span>
        </div>
        <p className="mt-2 text-sm text-[var(--sds-text-secondary)]">
          {focused.guidance}
        </p>
        {focused.responsibleFunction && (
          <p className="mt-2 text-xs font-bold text-[var(--sds-text-secondary)]">
            مسئول ادامه: {focused.responsibleFunction}
          </p>
        )}
        {focused.primaryAction && (
          <p className="mt-3 rounded-xl border border-[var(--sds-border-strong)] bg-[var(--sds-accent-surface)] px-3 py-2 text-sm font-bold text-[var(--sds-accent-on-soft)] dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-accent-surface)] dark:text-[var(--sds-accent-on-soft)]">
            گام بعدی: {focused.primaryAction.label}
          </p>
        )}
        {focused.blockers.map((item) => (
          <p
            key={item.code}
            className="mt-2 rounded-xl border border-[var(--sds-danger-border)] bg-[var(--sds-danger-surface)] px-3 py-2 text-sm text-[var(--sds-danger)] dark:border-[var(--sds-danger-border)] dark:bg-[var(--sds-danger-surface)] dark:text-[var(--sds-danger)]"
          >
            {item.label}
          </p>
        ))}
        {focused.secondaryActions.length > 0 && (
          <div
            className="mt-3 flex flex-wrap gap-2"
            aria-label="اقدام‌های مجاز دیگر"
          >
            {focused.secondaryActions.map((item) => (
              <span
                key={item.id}
                className="rounded-lg border border-[var(--sds-border-default)] bg-[var(--sds-surface-raised)] px-3 py-2 text-xs font-bold text-[var(--sds-text-primary)] dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-surface-raised)] dark:text-[var(--sds-text-primary)]"
              >
                {item.label}
              </span>
            ))}
          </div>
        )}
      </div>
    </ErpSection>
  );
}
