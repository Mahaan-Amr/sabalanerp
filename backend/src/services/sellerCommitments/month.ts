import { CommitmentError, type CommitmentMonth } from './types';

const calendar = new Intl.DateTimeFormat('en-US-u-ca-persian-nu-latn', {
  timeZone: 'Asia/Tehran', year: 'numeric', month: '2-digit',
});

export function persianMonthKey(date: Date) {
  const parts = calendar.formatToParts(date);
  return parts.find(part => part.type === 'year')!.value + '-' + parts.find(part => part.type === 'month')!.value;
}

// Find the first instant of the Persian month in Tehran, including historic offset changes.
function boundary(year: number, month: number) {
  const key = String(year) + '-' + String(month).padStart(2, '0');
  let low = Date.UTC(year + 621, month, 1);
  let high = Date.UTC(year + 621, month + 3, 1);
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (persianMonthKey(new Date(mid)) < key) low = mid + 1;
    else high = mid;
  }
  return new Date(low);
}

export function commitmentMonth(input: unknown, now = new Date()): CommitmentMonth {
  const key = input === undefined ? persianMonthKey(now) : input;
  if (typeof key !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(key) || key >= '9999-12')
    throw new CommitmentError(400, 'ماه شمسی معتبر انتخاب کنید.');
  const [year, month] = key.split('-').map(Number);
  return {key, start: boundary(year, month), end: month === 12 ? boundary(year + 1, 1) : boundary(year, month + 1)};
}
