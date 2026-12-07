import PersianCalendar from '@/components/PersianCalendar';
import { ErpField, ErpInput } from '@/components/erp';
import { goalUnits, type GoalRange, type GoalUnit } from './configurable-goals-data';

export function GoalRangeFields({ value, onChange, disabled, clearable, earliestEnd }: {
  value: GoalRange; onChange: (range: GoalRange) => void; disabled?: boolean; clearable?: boolean; earliestEnd?: string;
}) {
  const rangeError = value.endsOn && value.startsOn && value.endsOn < value.startsOn
    ? 'پایان بازه باید هم‌زمان با شروع یا پس از آن باشد.'
    : earliestEnd && value.endsOn && value.endsOn < earliestEnd ? 'بازه پایان یافته است.' : undefined;
  return <div className="grid gap-3 sm:grid-cols-2">
    <ErpField label="شروع بازه"><PersianCalendar valueFormat="gregorian" value={value.startsOn} onChange={startsOn => onChange({...value, startsOn})}
      disabled={disabled} clearable={clearable} enableYearSelection/></ErpField>
    <ErpField label="پایان بازه" error={rangeError}><PersianCalendar valueFormat="gregorian" value={value.endsOn} onChange={endsOn => onChange({...value, endsOn})}
      disabled={disabled} clearable={clearable} enableYearSelection/></ErpField>
  </div>;
}

export function GoalTargetEntry({ label, unit, value, invalid, disabled, onChange }: {
  label: string; unit: GoalUnit; value: string; invalid: boolean; disabled?: boolean; onChange: (value: string) => void;
}) {
  return <ErpField label={label} required hint={goalUnits[unit]} error={invalid ? 'مقدار هدف را متناسب با واحد شاخص وارد کنید.' : undefined}>
    <ErpInput inputMode={unit === 'COUNT' || unit === 'PIECE' ? 'numeric' : 'decimal'} numberFormat={unit === 'TOMAN' ? 'money' : undefined}
      value={value} onChange={event => onChange(event.target.value)} disabled={disabled}/>
  </ErpField>;
}
