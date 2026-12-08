'use client';

import { ErpAdaptiveSelect, ErpBadge, ErpField } from '@/components/erp';

export type CustomerActivityCategory = 'BUILDER' | 'ARCHITECT' | 'NONE';

export function CustomerActivityCategoryEditor({ value, onChange, error }: {
  value: CustomerActivityCategory | ''; onChange: (value: CustomerActivityCategory | '') => void; error?: string;
}) {
  return <ErpField label="دسته‌بندی فعالیت مشتری" required error={error}>
    <ErpAdaptiveSelect label="دسته‌بندی فعالیت مشتری" required value={value} onValueChange={next => {
      if (next === 'BUILDER' || next === 'ARCHITECT' || next === 'NONE' || next === '') onChange(next);
    }}>
      <option value="" disabled>انتخاب کنید</option>
      <option value="BUILDER">سازنده معتبر</option>
      <option value="ARCHITECT">معمار</option>
      <option value="NONE">هیچ کدام</option>
    </ErpAdaptiveSelect>
  </ErpField>;
}

export function CustomerActivityCategoryBadge({ value }: { value?: string | null }) {
  if (value === 'NONE') return null;
  const label = value === 'BUILDER' ? 'سازنده' : value === 'ARCHITECT' ? 'معمار' : 'تعیین‌نشده';
  return <ErpBadge tone={value === 'BUILDER' ? 'info' : value === 'ARCHITECT' ? 'purple' : 'neutral'}>{label}</ErpBadge>;
}
