import { useEffect, useId, useRef, useState } from 'react';
import { FaChevronLeft } from 'react-icons/fa';
import { ErpCard, ErpPressable } from '@/components/erp';
import api from '@/lib/api';
import { configurableGoalsChanged, configurableGoalsPath, formatGoalValue, goalUnits, rangeLabel, unavailable,
  type Goal, type GoalList, type GoalUnit } from './configurable-goals-data';
import { moneyValue, months } from './presentation';
import { teamGoalsPath, type TeamGoal, type TeamGoalList } from './team-goals-data';
import styles from './sales-commitment-progress.module.css';

type MonthlyProgress = {
  metric: string;
  label: string;
  percentage: number;
  actualToman: string;
  remainingToman: string;
};
type ProgressView = { month: string; commitments: MonthlyProgress[] };
type Progress = {
  id: string; label: string; shortLabel: string; period: string; unit: GoalUnit; percentage: number | null;
  actual: string | null; remaining: string | null; ranged: boolean;
};
type Disclosure = 'closed' | 'preview' | 'manual';

const previewInterval = 60_000;
const previewDuration = 5_000;
const percentFormat = new Intl.NumberFormat('fa-IR', { style: 'percent', maximumFractionDigits: 2 });
const ringFormat = new Intl.NumberFormat('fa-IR', { notation: 'compact', maximumFractionDigits: 0 });
const compactAmountFormat = new Intl.NumberFormat('fa-IR', { notation: 'compact', maximumFractionDigits: 1 });
const shortMetricLabels: Record<string, string> = {
  FINALIZED_CONTRACT: 'قرارداد قطعی',
  CASH_RECEIPTS: 'وصول نقدی',
  CHEQUES_RECEIVED: 'چک دریافتی',
  ISSUED_INVOICES: 'فاکتور صادره',
  OUTBOUND_CARGO: 'بار خروجی',
};
const percent = (value: number) => percentFormat.format(value / 100);
const fill = (value: number) => Math.min(100, Math.max(0, value));
const permissionDenied = (error: unknown) => {
  const status = (error as { response?: { status?: number } }).response?.status;
  return status === 401 || status === 403;
};

function monthlyRows(view?: ProgressView): Progress[] {
  if (!view) return [];
  const [year, month] = view.month.split('-').map(Number);
  const period = `${months[month - 1]} ${year.toLocaleString('fa-IR', { useGrouping: false })}`;
  const primary = view.commitments.find(row => row.metric === 'FINALIZED_CONTRACT');
  const rows = primary ? [primary, ...view.commitments.filter(row => row !== primary)] : view.commitments;
  return rows.map(row => ({id: row.metric, label: row.label, shortLabel: shortMetricLabels[row.metric] ?? row.label,
    actual: row.actualToman, remaining: row.remainingToman, percentage: row.percentage, unit: 'TOMAN', period, ranged: false}));
}

function activeGoalRow(goal: Goal): Progress {
  return {id: goal.id, label: goal.label, shortLabel: goal.label, actual: goal.actual, remaining: goal.remaining,
    percentage: goal.percentage, unit: goal.unit, period: rangeLabel(goal), ranged: true};
}

function activeTeamGoalRow(goal: TeamGoal): Progress {
  const label = `هدف تیمی · ${goal.name}`;
  return {id: goal.id, label, shortLabel: goal.name, actual: goal.actual, remaining: goal.remaining,
    percentage: goal.percentage, unit: goal.unit, period: rangeLabel(goal), ranged: true};
}

async function getActiveTeamGoals(signal: AbortSignal): Promise<TeamGoal[]> {
  const readPage = async (page: number) => {
    const reply = await api.get<{data: TeamGoalList}>(teamGoalsPath, {params: {personal: true, active: true, page}, signal});
    return reply.data.data;
  };
  const first = await readPage(1);
  const pages = await Promise.all(Array.from({length: first.pages - 1}, (_, index) => readPage(index + 2)));
  return [...first.goals, ...pages.flatMap(page => page.goals)];
}

async function getActiveGoals(signal: AbortSignal): Promise<Goal[]> {
  const readPage = async (page: number) => {
    const reply = await api.get<{ data: GoalList }>(`${configurableGoalsPath}/goals`, {
      params: { personal: true, active: true, page, pageSize: 100 }, signal,
    });
    return reply.data.data;
  };
  const first = await readPage(1);
  const pages = await Promise.all(Array.from({ length: Math.max(0, (first.pages ?? 1) - 1) }, (_, index) => readPage(index + 2)));
  return [...first.goals, ...pages.flatMap(page => page.goals)];
}

function ProgressAmount({value, unit}: {value: string | null; unit: GoalUnit}) {
  const amount = Number(value);
  const exact = formatGoalValue(value, unit);
  const formatted = value === null ? unavailable : moneyValue(value);
  const compact = Math.abs(amount) >= 10_000 ? compactAmountFormat.format(amount) : formatted;
  return (
    <dd title={exact}>
      <span className="sr-only">{exact}</span>
      <span className={styles.fullText} aria-hidden="true">{formatted}</span>
      <span className={styles.compactText} aria-hidden="true">{compact}</span>
    </dd>
  );
}

export default function SalesCommitmentProgress() {
  const [view, setView] = useState<ProgressView>();
  const [goals, setGoals] = useState<Goal[]>([]);
  const [teamGoals, setTeamGoals] = useState<TeamGoal[]>([]);
  const [disclosure, setDisclosure] = useState<Disclosure>('closed');
  const [selectedMetric, setSelectedMetric] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const rows = [...monthlyRows(view), ...teamGoals.filter(goal => goal.month).map(activeTeamGoalRow),
    ...goals.map(activeGoalRow), ...teamGoals.filter(goal => !goal.month).map(activeTeamGoalRow)];
  const primary = rows[0];
  const open = disclosure !== 'closed' && Boolean(primary);

  useEffect(() => {
    let request: AbortController | undefined;
    let interval: number | undefined;
    const refresh = async () => {
      if (request) return;
      const current = new AbortController();
      request = current;
      const monthly = api.get<{ data: ProgressView }>('/sales/commitments/personal', { signal: current.signal })
        .then(reply => { if (!current.signal.aborted) setView(reply.data.data); })
        .catch(error => { if (!current.signal.aborted && permissionDenied(error)) setView(undefined); });
      const ranged = getActiveGoals(current.signal)
        .then(data => { if (!current.signal.aborted) setGoals(data); })
        .catch(error => { if (!current.signal.aborted && permissionDenied(error)) setGoals([]); });
      const team = getActiveTeamGoals(current.signal)
        .then(data => { if (!current.signal.aborted) setTeamGoals(data); })
        .catch(error => { if (!current.signal.aborted && permissionDenied(error)) setTeamGoals([]); });
      await Promise.all([monthly, ranged, team]);
      if (request === current) request = undefined;
    };
    const clearRequest = () => { request?.abort(); request = undefined; };
    const onGoalChange = () => { clearRequest(); void refresh(); };
    const schedule = () => {
      window.clearInterval(interval);
      if (document.visibilityState !== 'visible') {
        clearRequest();
        setDisclosure(current => current === 'preview' ? 'closed' : current);
        return;
      }
      void refresh();
      interval = window.setInterval(() => {
        void refresh();
        setDisclosure(current => current === 'closed' ? 'preview' : current);
      }, previewInterval);
    };
    schedule();
    document.addEventListener('visibilitychange', schedule);
    window.addEventListener(configurableGoalsChanged, onGoalChange);
    return () => {
      document.removeEventListener('visibilitychange', schedule);
      window.removeEventListener(configurableGoalsChanged, onGoalChange);
      window.clearInterval(interval);
      clearRequest();
    };
  }, []);

  useEffect(() => {
    if (disclosure !== 'preview') return;
    const timer = window.setTimeout(() => {
      setDisclosure(current => current === 'preview' ? 'closed' : current);
    }, previewDuration);
    return () => window.clearTimeout(timer);
  }, [disclosure]);

  if (!primary) return null;
  const row = rows.find(item => item.id === selectedMetric) ?? primary;
  const heading = `اهداف فروش · ${row.period}`;
  const ringMetric = open ? row : primary;
  const ringPercentage = ringMetric.percentage;
  const nextRow = rows[(rows.indexOf(row) + 1) % rows.length];
  const achievement = row.percentage === null ? '' : percent(row.percentage);
  const remaining = row.ranged || row.percentage === null ? '' : percent(Math.max(0, 100 - row.percentage));
  const close = () => {
    setDisclosure('closed');
    setSelectedMetric(undefined);
  };

  return (
    <ErpCard className={`${styles.island} !rounded-3xl`}>
      <ErpPressable
        ref={trigger}
        type="button"
        className={`${styles.trigger} rounded-full`}
        aria-label={`پیشرفت اهداف فروش · ${ringMetric.label} · ${ringPercentage === null ? unavailable : percent(ringPercentage)}`}
        aria-controls={panelId}
        aria-expanded={open}
        onClick={() => open ? close() : setDisclosure('manual')}
        onKeyDown={event => {
          if (open && event.key === 'Escape') {
            event.stopPropagation();
            close();
          }
        }}
      >
        <span className={`${styles.ring} rounded-full`} style={{ backgroundImage: ringPercentage === null ? undefined : `conic-gradient(var(--sds-accent) ${fill(ringPercentage)}%, var(--sds-border-strong) 0)` }} aria-hidden="true">
          <span className="rounded-full">{ringPercentage === null ? '—' : `${ringFormat.format(ringPercentage)}٪`}</span>
        </span>
      </ErpPressable>
      <section
        id={panelId}
        className={styles.panel}
        data-open={open}
        dir="rtl"
        aria-label={heading}
        inert={!open}
        tabIndex={disclosure === 'manual' ? 0 : -1}
        onFocus={() => {
          if (disclosure === 'preview') setDisclosure('manual');
        }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            close();
            trigger.current?.focus();
          }
        }}
      >
        <div className={styles.content} data-multiple={rows.length > 1} data-ranged={row.ranged}>
          <div className={styles.caption}>
            <h2 className={styles.metricName} title={row.label} key={row.id}>
              <span className="sr-only">{row.label}</span>
              <span className={styles.fullText} aria-hidden="true">{row.label}</span>
              <span className={styles.compactText} aria-hidden="true">{row.shortLabel}</span>
            </h2>
            <span className={styles.unit} aria-hidden="true">{goalUnits[row.unit]}</span>
          </div>
          {row.ranged && <p className={styles.period}>{row.period}</p>}
          {row.percentage !== null && <div
            className={`${styles.track} rounded-full`}
            role="progressbar"
            aria-label={row.label}
            aria-valuenow={fill(row.percentage)}
            aria-valuetext={achievement}
          >
            <div className={`${styles.fill} rounded-full`} style={{ width: `${fill(row.percentage)}%` }} />
          </div>}
          <dl className={styles.values} key={row.id}>
            <div>
              <dt>
                <span className="sr-only">تحقق‌یافته {achievement}</span>
                <span className={styles.fullText} aria-hidden="true">تحقق‌یافته <strong>{achievement}</strong></span>
                <span className={styles.compactText} aria-hidden="true">انجام</span>
              </dt>
              <ProgressAmount value={row.actual} unit={row.unit} />
            </div>
            <div>
              <dt>
                <span className="sr-only">باقی‌مانده {remaining}</span>
                <span className={styles.fullText} aria-hidden="true">باقی‌مانده <strong>{remaining}</strong></span>
                <span className={styles.compactText} aria-hidden="true">مانده</span>
              </dt>
              <ProgressAmount value={row.remaining} unit={row.unit} />
            </div>
          </dl>
          {rows.length > 1 && (
            <ErpPressable
              type="button"
              className={styles.next}
              aria-label={`شاخص بعدی · ${nextRow.label}${nextRow.ranged ? ` · ${nextRow.period}` : ''}`}
              onClick={() => {
                setSelectedMetric(nextRow.id);
                setDisclosure('manual');
              }}
            >
              <FaChevronLeft aria-hidden="true" />
            </ErpPressable>
          )}
        </div>
      </section>
      <span className={`${styles.embers} rounded-3xl`} aria-hidden="true" />
    </ErpCard>
  );
}
