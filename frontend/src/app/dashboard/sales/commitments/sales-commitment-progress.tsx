'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { FaChevronLeft } from 'react-icons/fa';
import { ErpCard, ErpPressable } from '@/components/erp';
import api from '@/lib/api';
import { money, moneyValue, months } from './presentation';
import styles from './sales-commitment-progress.module.css';

type PersonalProgress = {
  metric: string;
  label: string;
  percentage: number;
  actualToman: string;
  remainingToman: string;
};
type ProgressView = { month: string; commitments: PersonalProgress[] };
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

function ProgressAmount({value}: {value: string}) {
  const amount = Number(value);
  const exact = money(value);
  const formatted = moneyValue(value);
  return (
    <dd title={exact}>
      <span className="sr-only">{exact}</span>
      <span className={styles.fullText} aria-hidden="true">{formatted}</span>
      <span className={styles.compactText} aria-hidden="true">
        {Math.abs(amount) >= 10_000 ? compactAmountFormat.format(amount) : formatted}
      </span>
    </dd>
  );
}

export default function SalesCommitmentProgress() {
  const [view, setView] = useState<ProgressView>();
  const [disclosure, setDisclosure] = useState<Disclosure>('closed');
  const [selectedMetric, setSelectedMetric] = useState<string>();
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const primary = view?.commitments.find(row => row.metric === 'FINALIZED_CONTRACT') ?? view?.commitments[0];
  const open = disclosure !== 'closed' && Boolean(primary);

  useEffect(() => {
    let request: AbortController | undefined;
    let interval: number | undefined;
    const refresh = async () => {
      if (request) return;
      const current = new AbortController();
      request = current;
      try {
        const { data } = await api.get<{ data: ProgressView }>('/sales/commitments/personal', { signal: current.signal });
        if (!current.signal.aborted) {
          setView(data.data);
          if (!data.data.commitments.length) setDisclosure('closed');
        }
      } catch (error) {
        const status = (error as { response?: { status?: number } }).response?.status;
        if (!current.signal.aborted && (status === 401 || status === 403)) {
          setView(undefined);
          setDisclosure('closed');
        }
      } finally {
        if (request === current) request = undefined;
      }
    };
    const schedule = () => {
      window.clearInterval(interval);
      if (document.visibilityState !== 'visible') {
        request?.abort();
        request = undefined;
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
    return () => {
      document.removeEventListener('visibilitychange', schedule);
      window.clearInterval(interval);
      request?.abort();
    };
  }, []);

  useEffect(() => {
    if (disclosure !== 'preview') return;
    const timer = window.setTimeout(() => {
      setDisclosure(current => current === 'preview' ? 'closed' : current);
    }, previewDuration);
    return () => window.clearTimeout(timer);
  }, [disclosure]);

  if (!view || !primary) return null;
  const [year, month] = view.month.split('-').map(Number);
  const heading = `اهداف فروش · ${months[month - 1]} ${year.toLocaleString('fa-IR', { useGrouping: false })}`;
  const rows = view.commitments;
  const row = rows.find(item => item.metric === selectedMetric) ?? primary;
  const ringMetric = open ? row : primary;
  const nextRow = rows[(rows.indexOf(row) + 1) % rows.length];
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
        aria-label={`پیشرفت اهداف فروش · ${ringMetric.label} · ${percent(ringMetric.percentage)}`}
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
        <span className={`${styles.ring} rounded-full`} style={{ backgroundImage: `conic-gradient(var(--sds-accent) ${fill(ringMetric.percentage)}%, var(--sds-border-strong) 0)` }} aria-hidden="true">
          <span className="rounded-full">{ringFormat.format(ringMetric.percentage)}٪</span>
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
        <div className={styles.content} data-multiple={rows.length > 1}>
          <div className={styles.caption}>
            <h2 className={styles.metricName} title={row.label} key={row.metric}>
              <span className="sr-only">{row.label}</span>
              <span className={styles.fullText} aria-hidden="true">{row.label}</span>
              <span className={styles.compactText} aria-hidden="true">{shortMetricLabels[row.metric] ?? row.label}</span>
            </h2>
            <span className={styles.unit} aria-hidden="true">تومان</span>
          </div>
          <div
            className={`${styles.track} rounded-full`}
            role="progressbar"
            aria-label={row.label}
            aria-valuenow={fill(row.percentage)}
            aria-valuetext={percent(row.percentage)}
          >
            <div className={`${styles.fill} rounded-full`} style={{ width: `${fill(row.percentage)}%` }} />
          </div>
          <dl className={styles.values} key={row.metric}>
            <div>
              <dt>
                <span className="sr-only">تحقق‌یافته {percent(row.percentage)}</span>
                <span className={styles.fullText} aria-hidden="true">تحقق‌یافته <strong>{percent(row.percentage)}</strong></span>
                <span className={styles.compactText} aria-hidden="true">انجام</span>
              </dt>
              <ProgressAmount value={row.actualToman} />
            </div>
            <div>
              <dt>
                <span className="sr-only">باقی‌مانده {percent(Math.max(0, 100 - row.percentage))}</span>
                <span className={styles.fullText} aria-hidden="true">باقی‌مانده <strong>{percent(Math.max(0, 100 - row.percentage))}</strong></span>
                <span className={styles.compactText} aria-hidden="true">مانده</span>
              </dt>
              <ProgressAmount value={row.remainingToman} />
            </div>
          </dl>
          {rows.length > 1 && (
            <ErpPressable
              type="button"
              className={styles.next}
              aria-label={`شاخص بعدی · ${nextRow.label}`}
              onClick={() => {
                setSelectedMetric(nextRow.metric);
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
