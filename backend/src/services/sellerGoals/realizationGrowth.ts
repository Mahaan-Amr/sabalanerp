import { CommitmentDecimal } from '../sellerCommitments/money';
import { tehranCivilDateKey } from '../tehranBusinessCalendar';
import { evidenceRange } from './inputs';

type DateWindow = {start: Date; end: Date};
const millisecondsPerDay = 86_400_000;

export async function realizationCountGrowth(window: DateWindow, readCount: (period: DateWindow) => Promise<string | null>) {
  const firstDay = new Date(`${tehranCivilDateKey(window.start)}T00:00:00Z`).getTime();
  const dayAfterLast = new Date(`${tehranCivilDateKey(window.end)}T00:00:00Z`).getTime();
  const previousPeriod = evidenceRange(
    new Date(firstDay - (dayAfterLast - firstDay)),
    new Date(firstDay - millisecondsPerDay),
  );

  const [current, previous] = await Promise.all([
    readCount(window),
    readCount(previousPeriod),
  ]);
  if (current === null || previous === null) return {actual: null, evidence: []};

  const baseline = new CommitmentDecimal(previous);
  if (baseline.lte(0)) return {actual: null, evidence: []};

  const currentPercent = new CommitmentDecimal(current).times(100).div(baseline).toDecimalPlaces(2);
  return {
    actual: currentPercent.minus(100).toFixed(),
    evidence: [
      {id: 'current-period', occurredAt: window.start, reference: 'تعداد تحقق فروش در بازهٔ هدف', value: currentPercent.toFixed(), note: current},
      {id: 'previous-period', occurredAt: previousPeriod.start, reference: 'تعداد تحقق فروش در بازهٔ مبنا', value: '-100', note: previous},
    ],
  };
}
