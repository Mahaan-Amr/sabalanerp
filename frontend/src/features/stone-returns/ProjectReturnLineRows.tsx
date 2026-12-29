import { displayExactDecimal } from './stoneReturnApi';
import { resolveProjectReturnArea, resolveProjectReturnLines, type ProjectReturnLinearCalculation } from './projectReturnQuantity';

export function ProjectReturnLineRows({ label, calculation, width, requestedWidth, legacyWidth }: {
  label: string;
  calculation?: ProjectReturnLinearCalculation | null;
  width?: string | null;
  requestedWidth?: string | null;
  legacyWidth?: boolean;
}) {
  if (!calculation || !('rows' in calculation) || !calculation.rows.length) return null;
  const decimal = (value?: string | null) => value ? displayExactDecimal(value) : '—';
  return <div className="min-w-0 overflow-x-auto">
    <table className="w-full min-w-[32rem] text-start text-sm tabular-nums">
      <caption className="py-2 text-start font-semibold sds-text-primary">{label}</caption>
      <thead className="bg-[var(--sds-surface-subtle)] text-xs sds-text-secondary">
        <tr>
          {['ردیف', 'طول قطعه (متر)', legacyWidth ? 'عرض مبنای رسید (متر)' : 'عرض مادر (متر)', 'عرض محصول سفارشی (متر)', 'تعداد قطعات', 'مساحت (مترمربع)'].map(heading =>
            <th key={heading} scope="col" className="p-2 text-start">{heading}</th>)}
        </tr>
      </thead>
      <tbody className="divide-y divide-[var(--sds-border-subtle)] sds-text-primary">
        {calculation.rows.map((row, index) => {
          const length = resolveProjectReturnLines([row]);
          const area = length && resolveProjectReturnArea(length.lengthMeters, 'meter', width ?? null);
          return <tr key={index}>
            <th scope="row" className="p-2 text-start font-medium">{displayExactDecimal(String(index + 1))}</th>
            <td className="p-2">{decimal(row.length)}</td>
            <td className="p-2">{decimal(width)}</td>
            <td className="p-2 font-semibold">{decimal(requestedWidth)}</td>
            <td className="p-2">{decimal(row.pieceCount)}</td>
            <td className="p-2">{decimal(area)}</td>
          </tr>;
        })}
      </tbody>
    </table>
  </div>;
}
