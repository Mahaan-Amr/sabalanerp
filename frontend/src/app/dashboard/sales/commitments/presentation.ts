import { formatNumericInputText } from '@/lib/numberFormat';

export type Commitment = {sellerId: string; metric: string; actualToman: string; targetToman: string; revision: number; percentage: number};
export type MonthView = {
  month: string; sellerId: string; locked: boolean; canManage: boolean;
  sellers: Array<{id: string; firstName: string; lastName: string; username: string}>;
  metrics: Array<{key: string; label: string}>; commitments: Commitment[];
};
export type Details = {
  evidence: Array<{id: string; occurredAt: string; amountToman: string; reference: string; note?: string}>;
  history: Array<{revision: number; targetToman: string; createdAt: string; actorName: string}>;
};

export const months = ['فروردین','اردیبهشت','خرداد','تیر','مرداد','شهریور','مهر','آبان','آذر','دی','بهمن','اسفند'];
export const money = (value: string) => formatNumericInputText(value).displayText.replace(/\d/g, digit => '۰۱۲۳۴۵۶۷۸۹'[+digit])
  .replace(/,/g, '٬').replace('.', '٫') + ' تومان';
export const date = new Intl.DateTimeFormat('fa-IR', {timeZone: 'Asia/Tehran', dateStyle: 'medium'});
export const errorText = (error: unknown) => (error as {response?: {data?: {error?: string}}})?.response?.data?.error || 'ارتباط با فروش برقرار نشد. دوباره تلاش کنید.';
export const sellerName = (row: MonthView['sellers'][number]) => (row.firstName + ' ' + row.lastName).trim() || row.username;
