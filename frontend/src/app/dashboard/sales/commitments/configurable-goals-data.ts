import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { errorText, moneyValue, type MonthView } from './presentation';

export const configurableGoalsPath = '/sales/commitments/configurable';
export const configurableGoalsChanged = 'configurable-sales-goals-changed';
export const unavailable = 'داده در دسترس نیست';
export const goalUnits = { TOMAN: 'تومان', COUNT: 'مورد', PERCENT: 'درصد', DAY: 'روز', M2: 'مترمربع', M: 'متر', PIECE: 'عدد' };
export type GoalUnit = keyof typeof goalUnits;
type GoalDirection = 'AT_LEAST' | 'AT_MOST';
export type GoalRange = { startsOn: string; endsOn: string };
export type GoalTemplate = {
  key: string; category: string; label: string; unit: GoalUnit; direction: GoalDirection; filters: string[];
};
export type GoalIndicator = {
  id: string; departmentId: string | null; label: string; templateKey: string; filters: Record<string, string>; version: number;
  archived: boolean; editable: boolean; unit: GoalUnit; direction: GoalDirection;
};
export type Goal = GoalRange & {
  id: string; sellerId: string; sellerName: string; indicatorId: string; indicatorVersion: number; label: string; templateKey: string;
  unit: GoalUnit; direction: GoalDirection; target: string; actual: string | null; percentage: number | null;
  remaining: string | null; archived: boolean; editable: boolean; version: number;
};
export type GoalCatalog = { canManage: boolean; templates: GoalTemplate[]; indicators: GoalIndicator[]; sellers: (MonthView['sellers'][number] & {departmentId: string | null})[] };
export type GoalList = { goals: Goal[]; page?: number; pages?: number };
export type GoalEvidence = { id: string; occurredAt: string; reference: string; value: string; note?: string };
export type GoalDetails = {
  goal: Goal; evidence: GoalEvidence[];
  history: { version: number; target: string; actorName: string; createdAt: string; archived?: boolean }[];
};

const tehranDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran', calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' });
const rangeDate = new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit', day: '2-digit' });
export const today = () => tehranDay.format(new Date());
export const validRange = ({ startsOn, endsOn }: GoalRange) => Boolean(startsOn && endsOn && startsOn <= endsOn);
export const goalDate = (iso: string) => rangeDate.format(new Date(`${iso}T12:00:00Z`));
export const rangeLabel = ({ startsOn, endsOn }: GoalRange) => `${goalDate(startsOn)} تا ${goalDate(endsOn)}`;
export const formatGoalValue = (value: string | null, unit: GoalUnit) => {
  if (value === null) return unavailable;
  if (unit === 'PERCENT') return `${moneyValue(value)}٪`;
  return `${moneyValue(value)} ${goalUnits[unit]}`;
};
export const goalDirection = (direction: GoalDirection) => direction === 'AT_LEAST' ? 'حداقل' : 'حداکثر';
export const validGoalTarget = (value: string, unit: GoalUnit, direction: GoalDirection, templateKey: string) => {
  if (!/^\d{1,16}(?:\.\d{1,12})?$/.test(value)) return false;
  const [, fraction = ''] = value.split('.');
  const significantFraction = fraction.replace(/0+$/, '');
  const scale = unit === 'COUNT' || unit === 'PIECE' ? 0 : unit === 'PERCENT' ? 2 : 12;
  if (significantFraction.length > scale) return false;
  const cappedRate = unit === 'PERCENT' && templateKey !== 'SALES_REALIZATION_COUNT_GROWTH';
  return (!cappedRate || Number(value) <= 100) && (direction === 'AT_MOST' || /[1-9]/.test(value));
};
export const saleKinds = { ORDINARY: 'عادی', PARTNER: 'همکار' };

export function useGoalResource<T>(suffix: string, query: Record<string, unknown> = {}) {
  return useSalesGoalResource<T>(configurableGoalsPath + suffix, query);
}

export function useSalesGoalResource<T>(path: string, query: Record<string, unknown> = {}) {
  const [attempt, setAttempt] = useState(0);
  const key = JSON.stringify([path, query, attempt]);
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>();
  useEffect(() => {
    const [path, params]: [string, Record<string, unknown>] = JSON.parse(key);
    const controller = new AbortController();
    void api.get<{ data: T }>(path, { params, signal: controller.signal })
      .then(reply => { if (!controller.signal.aborted) setResult({ key, data: reply.data.data }); })
      .catch(cause => { if (!controller.signal.aborted) setResult({ key, error: errorText(cause) }); });
    return () => controller.abort();
  }, [key]);
  return { data: result?.key === key ? result.data : undefined, error: result?.key === key ? result.error : undefined,
    refresh: () => setAttempt(value => value + 1) };
}
