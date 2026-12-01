'use client';

import { useId } from 'react';
import { ErpButton, ErpField, ErpFieldView, ErpInput, ErpSegmentedControl } from '@/components/erp';
import { displayStoneReturnQuantity, stoneReturnUnitLabels } from './stoneReturnApi';
import {
  resolveProjectReturnArea, resolveProjectReturnQuantity, resolveProjectReturnWidth, type ProjectReturnQuantityDraft,
} from './projectReturnQuantity';

export function ProjectReturnWidth({ recorded, manual, onChange, validate }: {
  recorded?: string | null;
  manual: string;
  onChange: (width: string) => void;
  validate: boolean;
}) {
  return <div className="max-w-xs">
    {recorded
      ? <ErpFieldView label="عرض مادر" value={displayStoneReturnQuantity(recorded, 'متر')} />
      : <ErpField label="عرض مادر (متر)"
          error={validate && !resolveProjectReturnWidth(manual) ? 'عرض بزرگ‌تر از صفر وارد کنید.' : undefined}>
        <ErpInput inputMode="decimal" maxLength={100} value={manual} onChange={event => onChange(event.target.value)} />
      </ErpField>}
  </div>;
}

export function ProjectReturnMeasurement({ label, productName, unit, draft, widthMeters, areaLabel, onChange, validate }: {
  label: string;
  productName: string;
  unit: string;
  draft: ProjectReturnQuantityDraft;
  widthMeters: string | null;
  areaLabel: string;
  onChange: (draft: ProjectReturnQuantityDraft) => void;
  validate: boolean;
}) {
  const errorId = useId();
  const resolved = resolveProjectReturnQuantity(draft, unit);
  const area = resolved ? resolveProjectReturnArea(resolved.value, unit, widthMeters) : null;
  const invalid = validate && !resolved;
  const changeLinear = (index: number, key: 'length' | 'pieceCount', value: string) =>
    onChange({ ...draft, linear: draft.linear.map((row, i) => i === index ? { ...row, [key]: value } : row) });

  return <div role="group" aria-label={`${label} ${productName}`} aria-describedby={invalid && draft.mode === 'linear' ? errorId : undefined} className="min-w-0 space-y-2">
    {unit === 'meter' && <>
      <p className="text-sm font-semibold">{label} ({stoneReturnUnitLabels[unit]})</p>
      <ErpSegmentedControl<ProjectReturnQuantityDraft['mode']> value={draft.mode} onChange={mode => onChange({ ...draft, mode })} options={[
        { value: 'direct', label: 'مقدار مستقیم' },
        { value: 'linear', label: 'خط راس' },
      ]} />
    </>}
    {draft.mode === 'linear' ? <>
      <div className="space-y-2">
        {draft.linear.map((row, index) => <div key={index} className="grid min-w-0 grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
          <ErpField label={`طول قطعه (متر) · ردیف ${index + 1}`}>
            <ErpInput inputMode="decimal" maxLength={100} value={row.length} onChange={event => changeLinear(index, 'length', event.target.value)} />
          </ErpField>
          <ErpField label={`تعداد · ردیف ${index + 1}`}>
            <ErpInput inputMode="numeric" maxLength={100} value={row.pieceCount} onChange={event => changeLinear(index, 'pieceCount', event.target.value)} />
          </ErpField>
          {draft.linear.length > 1 && <ErpButton label={`حذف ردیف ${index + 1}`} variant="ghost" tone="danger"
            onClick={() => onChange({ ...draft, linear: draft.linear.filter((_, i) => i !== index) })} />}
        </div>)}
        <ErpButton label="افزودن ردیف خط رأس" variant="outline"
          onClick={() => onChange({ ...draft, linear: [...draft.linear, { length: '', pieceCount: '' }] })} />
      </div>
      {invalid
        ? <p id={errorId} className="text-sm sds-text-danger">طول و تعداد همهٔ ردیف‌ها را بررسی کنید.</p>
        : resolved && <p className="text-sm sds-text-secondary">
          {displayStoneReturnQuantity(resolved.value, unit)} · {displayStoneReturnQuantity(resolved.calculation?.pieceCount ?? '0', 'count')}
        </p>}
    </> : <ErpField label={`${label} (${stoneReturnUnitLabels[unit]})`}
      error={invalid ? unit === 'count' ? 'مقدار را به عدد صحیح وارد کنید.' : 'مقدار را بررسی کنید.' : undefined}>
      <ErpInput inputMode={unit === 'count' ? 'numeric' : 'decimal'} maxLength={100} value={draft.direct} placeholder="۰"
        onChange={event => onChange({ ...draft, direct: event.target.value })} />
    </ErpField>}
    {(unit === 'meter' || unit === 'squareMeter') && <ErpFieldView label={areaLabel}
      value={area === null ? '—' : displayStoneReturnQuantity(area, 'squareMeter')} />}
  </div>;
}
