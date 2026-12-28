'use client';

import { useId } from 'react';
import { ErpButton, ErpField, ErpFieldView, ErpInput, ErpSegmentedControl } from '@/components/erp';
import { displayStoneReturnQuantity, stoneReturnUnitLabels } from './stoneReturnApi';
import {
  resolveProjectReturnArea, resolveProjectReturnLines, resolveProjectReturnQuantity, resolveProjectReturnWidth, type ProjectReturnQuantityDraft,
} from './projectReturnQuantity';

export function ProjectReturnWidth({ recorded, requested, manual, onChange, validate, requiresWidth }: {
  recorded?: string | null;
  requested?: string | null;
  requiresWidth: boolean;
  manual: string;
  onChange: (width: string) => void;
  validate: boolean;
}) {
  if (!requiresWidth && !recorded && !requested) return null;
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    {recorded
      ? <ErpFieldView label="عرض مادر" value={displayStoneReturnQuantity(recorded, 'متر')} />
      : requiresWidth && <ErpField label="عرض مادر (متر)"
          error={validate && !resolveProjectReturnWidth(manual) ? 'عرض بزرگ‌تر از صفر وارد کنید.' : undefined}>
        <ErpInput inputMode="decimal" maxLength={100} value={manual} onChange={event => onChange(event.target.value)} />
      </ErpField>}
    {requested && <ErpFieldView label="عرض محصول سفارشی" value={displayStoneReturnQuantity(requested, 'متر')} />}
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
  const resolved = resolveProjectReturnQuantity(draft, unit, widthMeters);
  const lines = draft.mode === 'linear' ? resolveProjectReturnLines(draft.linear) : null;
  const area = resolved ? resolveProjectReturnArea(resolved.value, unit, widthMeters) : null;
  const invalidLines = validate && draft.mode === 'linear' && !lines;
  const invalidArea = validate && lines && (unit === 'meter' || unit === 'squareMeter') && widthMeters && area === null;
  const changeLinear = (index: number, key: 'length' | 'pieceCount', value: string) =>
    onChange({ ...draft, linear: draft.linear.map((row, i) => i === index ? { ...row, [key]: value } : row) });

  return <div role="group" aria-label={`${label} ${productName}`} aria-describedby={invalidLines || invalidArea ? errorId : undefined} className="min-w-0 space-y-2">
    <p className="text-sm font-semibold">{label}</p>
    <ErpSegmentedControl<ProjectReturnQuantityDraft['mode']> label={`روش ثبت ${label}`} value={draft.mode} onChange={mode => onChange({ ...draft, mode })} options={[
      { value: 'direct', label: 'مقدار مستقیم' },
      { value: 'linear', label: 'خط راس' },
    ]} />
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
      {lines && <p className="text-sm font-semibold sds-text-primary">
        {displayStoneReturnQuantity(lines.lengthMeters, 'meter')} · {displayStoneReturnQuantity(lines.pieceCount, 'count')}
      </p>}
      {(invalidLines || invalidArea) && <p id={errorId} className="text-sm sds-text-danger">
        {invalidLines ? 'طول و تعداد همهٔ ردیف‌ها را بررسی کنید.' : 'مساحت بازگشت خارج از محدودهٔ قابل ثبت است.'}
      </p>}
      {unit === 'ton' && <ErpField label={`وزن کل ${label} (تن)`} required
        error={validate && lines && !resolved ? 'وزن واقعی را به تن وارد کنید.' : undefined}>
        <ErpInput inputMode="decimal" maxLength={100} value={draft.direct}
          onChange={event => onChange({ ...draft, direct: event.target.value })} />
      </ErpField>}
    </> : <ErpField label={`${label} (${stoneReturnUnitLabels[unit]})`}
      error={validate && !resolved ? unit === 'count' ? 'مقدار را به عدد صحیح وارد کنید.' : 'مقدار را بررسی کنید.' : undefined}>
      <ErpInput inputMode={unit === 'count' ? 'numeric' : 'decimal'} maxLength={100} value={draft.direct} placeholder="۰"
        onChange={event => onChange({ ...draft, direct: event.target.value })} />
    </ErpField>}
    {(unit === 'meter' || unit === 'squareMeter') && <ErpFieldView label={areaLabel}
      value={area === null ? '—' : displayStoneReturnQuantity(area, 'squareMeter')} />}
  </div>;
}
