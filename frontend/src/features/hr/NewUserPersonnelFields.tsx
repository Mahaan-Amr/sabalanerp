'use client';

import { useEffect, useState } from 'react';
import { ErpCheckbox, ErpField, ErpInlineState, ErpInput, ErpSearchableSelect, ErpSegmentedControl, ErpTextarea } from '@/components/erp';
import { hrAPI, type NewUserPersonnel } from '@/lib/api';
import { normalizeIdentifierDigits } from '@/lib/numberFormat';
import HrPersianCalendar from './HrPersianCalendar';

type Position = { id: string; title: string; isActive: boolean; availableCapacity: number };

export default function NewUserPersonnelFields({ value, onChange, duplicate }: {
  value: NewUserPersonnel;
  onChange: (changes: Partial<NewUserPersonnel>) => void;
  duplicate: string | null;
}) {
  const [positions, setPositions] = useState<Position[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    if (state !== 'loading') return;
    let active = true;
    hrAPI.getOperationalReference('personnel').then(({ data }) => {
      if (!active) return;
      setPositions(data.data.positions.filter((item: Position) => item.isActive && item.availableCapacity > 0));
      setState('ready');
    }).catch(() => { if (active) setState('error'); });
    return () => { active = false; };
  }, [state]);

  return (
    <div className="mt-4 space-y-4">
      <fieldset className="min-w-0">
        <legend className="mb-2 text-sm font-semibold">نوع ثبت پرسنل</legend>
        <ErpSegmentedControl<NewUserPersonnel['kind']> mobileColumns={2} value={value.kind}
          onChange={kind => onChange({ kind })} options={[
            { value: 'DIRECT_HIRE', label: 'استخدام مستقیم نیروی جدید' },
            { value: 'EXCEPTIONAL', label: 'ثبت استثنایی' },
          ]} />
      </fieldset>
      <p className="text-sm leading-6 sds-text-secondary">
        {value.kind === 'DIRECT_HIRE'
          ? 'پرونده بدون طی مراحل جذب و مصاحبه ایجاد می‌شود. نام، نام خانوادگی و دپارتمان از اطلاعات کاربر گرفته می‌شود.'
          : 'ثبت استثنایی برای مهاجرت داده، اصلاح سابقه یا انتقال سازمانی است.'}
      </p>
      {state === 'error' && <ErpInlineState kind="error" title="دریافت جایگاه‌ها انجام نشد." action={{ label: 'تلاش دوباره', onClick: () => setState('loading') }} />}
      {state === 'ready' && !positions.length && <ErpInlineState kind="empty" title="جایگاه فعال با ظرفیت خالی وجود ندارد." />}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <ErpField label="جایگاه اصلی" required className={value.kind === 'DIRECT_HIRE' ? 'xl:col-span-2' : undefined}>
          <ErpSearchableSelect aria-label="جایگاه اصلی" value={value.positionId} disabled={!positions.length}
            onChange={e => onChange({ positionId: e.target.value })}>
            <option value="">{state === 'loading' ? 'در حال دریافت جایگاه‌ها…' : 'انتخاب جایگاه'}</option>
            {positions.map(item => <option key={item.id} value={item.id}>{item.title} · {item.availableCapacity.toLocaleString('fa-IR')} جای خالی</option>)}
          </ErpSearchableSelect>
        </ErpField>
        <ErpField label="تاریخ شروع" required>
          <HrPersianCalendar value={value.effectiveFrom} onChange={effectiveFrom => onChange({ effectiveFrom })} />
        </ErpField>
        <ErpField label="وضعیت شروع" required>
          <ErpSearchableSelect aria-label="وضعیت شروع" searchable={false} value={value.status}
            onChange={e => onChange({ status: e.target.value === 'PLANNED' ? 'PLANNED' : 'ACTIVE' })}>
            <option value="ACTIVE">فعال</option>
            <option value="PLANNED">برنامه‌ریزی‌شده</option>
          </ErpSearchableSelect>
        </ErpField>
        <ErpField label="کد ملی">
          <ErpInput inputMode="numeric" maxLength={10} value={value.nationalCode} onChange={e => onChange({ nationalCode: normalizeIdentifierDigits(e.target.value) })} />
        </ErpField>
        <ErpField label="شماره پرسنلی">
          <ErpInput value={value.employeeNumber} onChange={e => onChange({ employeeNumber: normalizeIdentifierDigits(e.target.value) })} />
        </ErpField>
        {value.kind === 'EXCEPTIONAL' && <ErpField label="منبع ثبت استثنایی" required>
          <ErpSearchableSelect aria-label="منبع ثبت استثنایی" searchable={false} value={value.sourceCategory}
            onChange={e => onChange({ sourceCategory: e.target.value })}>
            <option value="">انتخاب منبع</option>
            <option value="DATA_MIGRATION">مهاجرت داده</option>
            <option value="HISTORICAL_CORRECTION">اصلاح سابقه</option>
            <option value="ORGANIZATIONAL_TRANSFER">انتقال سازمانی</option>
          </ErpSearchableSelect>
        </ErpField>}
      </div>
      {value.kind === 'EXCEPTIONAL' && <ErpField label="دلیل ثبت استثنایی" required hint="حداقل ۱۰ نویسه بنویسید. این توضیح در سابقه ممیزی ذخیره می‌شود.">
        <ErpTextarea value={value.reason} onChange={e => onChange({ reason: e.target.value })} />
      </ErpField>}
      {duplicate && <ErpCheckbox label={`پرونده «${duplicate}» را بررسی کردم و این شخص فرد دیگری است.`}
        checked={value.confirmDuplicate} onChange={e => onChange({ confirmDuplicate: e.target.checked })} />}
    </div>
  );
}
