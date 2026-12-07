import { CommitmentDecimal } from '../sellerCommitments/money';
import { CommitmentError } from '../sellerCommitments/types';
import { tehranCivilDateKey } from '../tehranBusinessCalendar';

const invalidInput = () => new CommitmentError(400, 'اطلاعات تعهد فروش را بررسی کنید.');
const invalidDates = () => new CommitmentError(400, 'بازهٔ تاریخ تعهد فروش را بررسی کنید.');

export function record(value: unknown, keys?: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalidInput();
  if (keys && Object.keys(value).some(key => !keys.includes(key))) throw invalidInput();
  return value as Record<string, unknown>;
}

export function idInput(value: unknown): string {
  if (typeof value !== 'string' || value.length > 200 || !value.trim() || value.includes('\0')) throw invalidInput();
  return value;
}

export function revisionInput(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value >= 2147483647) throw invalidInput();
  return value;
}

export function queryInt(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw invalidInput();
  return revisionInput(Number(value));
}

export function queryFlag(value: unknown): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw invalidInput();
}

export const isoDay = (date: Date) => date.toISOString().slice(0, 10);

function civilDate(value: unknown): Date {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) || value === '9999-12-31') throw invalidDates();
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || isoDay(date) !== value) throw invalidDates();
  return date;
}

export function goalDates(start: unknown, end: unknown) {
  const startsOn = civilDate(start);
  const endsOn = civilDate(end);
  if (startsOn > endsOn) throw invalidDates();
  return { startsOn, endsOn };
}

// Search for the first instant of the local civil day. Historic Tehran offset
// changes can skip midnight, but the first instant still belongs to that day.
function tehranBoundary(date: Date) {
  const key = isoDay(date);
  const day = 86_400_000;
  let low = date.getTime() - day;
  let high = date.getTime() + day;
  while (low < high) {
    const midpoint = Math.floor((low + high) / 2);
    if (tehranCivilDateKey(new Date(midpoint)) < key) low = midpoint + 1;
    else high = midpoint;
  }
  return new Date(low);
}

export function evidenceRange(startsOn: Date, endsOn: Date) {
  const nextDay = new Date(endsOn);
  nextDay.setUTCDate(nextDay.getUTCDate() + 1);
  return { start: tehranBoundary(startsOn), end: tehranBoundary(nextDay) };
}

export const tehranToday = () => new Date(tehranCivilDateKey(new Date()) + 'T00:00:00.000Z');

export function requireOpenPeriod(endsOn: Date) {
  if (endsOn < tehranToday()) throw new CommitmentError(409, 'بازهٔ این تعهد فروش پایان یافته است.');
}

export function goalTarget(input: unknown, unit: string, direction: string, templateKey: string) {
  const error = new CommitmentError(400, 'مقدار هدف را متناسب با واحد شاخص وارد کنید.');
  if (typeof input !== 'string' || !/^\d{1,16}(?:\.\d{1,12})?$/.test(input)) throw error;
  const target = new CommitmentDecimal(input);
  const scale = unit === 'COUNT' || unit === 'PIECE' ? 0 : unit === 'PERCENT' ? 2 : 12;
  const isRate = unit === 'PERCENT' && templateKey !== 'SALES_REALIZATION_COUNT_GROWTH';
  if (target.decimalPlaces() > scale || (isRate && target.gt(100))
    || (direction === 'AT_LEAST' && target.isZero())) throw error;
  return target.toFixed();
}
