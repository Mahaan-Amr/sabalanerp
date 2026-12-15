'use client';

import React from 'react';
import { ErpButton, ErpField, ErpGlassDropdowns, ErpInlineState, ErpInput, ErpPressable, ErpSearchableSelect, ErpSection, ErpSheet, ErpTextarea } from '@/components/erp';
import { FaSave } from 'react-icons/fa';
import { PROJECT_TYPE_OPTIONS } from '@/lib/projectTypes';

export type CustomerProjectFormValue = {
  projectName: string;
  projectAddress: string;
  projectCity: string;
  projectType: string;
  projectManagerName: string;
  projectManagerNumber: string;
  marketerFirstName: string;
  marketerLastName: string;
  marketerPhoneNumber: string;
};

export const emptyCustomerProjectFormValue: CustomerProjectFormValue = {
  projectName: '', projectAddress: '', projectCity: '', projectType: '',
  projectManagerName: '', projectManagerNumber: '', marketerFirstName: '',
  marketerLastName: '', marketerPhoneNumber: '',
};

export function CustomerProjectFormFields({ value, onChange, errors = {} }: {
  value: CustomerProjectFormValue;
  onChange: <K extends keyof CustomerProjectFormValue>(field: K, next: CustomerProjectFormValue[K]) => void;
  errors?: Partial<Record<keyof CustomerProjectFormValue, string>>;
}) {
  const supplementary = <>
    <ErpSection title="اطلاعات مدیر پروژه">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ErpField label="نام مدیر پروژه">
          <ErpInput value={value.projectManagerName} maxLength={500}
            onChange={event => onChange('projectManagerName', event.target.value)} placeholder="نام مدیر پروژه" />
        </ErpField>
        <ErpField label="شماره مدیر پروژه" error={errors.projectManagerNumber}>
          <ErpInput value={value.projectManagerNumber} maxLength={30}
            onChange={event => onChange('projectManagerNumber', event.target.value)} placeholder="شماره تماس مدیر پروژه" />
        </ErpField>
      </div>
    </ErpSection>
    <ErpSection title="اطلاعات بازاریاب">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <ErpField label="نام بازاریاب">
          <ErpInput value={value.marketerFirstName} maxLength={500}
            onChange={event => onChange('marketerFirstName', event.target.value)} placeholder="نام بازاریاب" />
        </ErpField>
        <ErpField label="نام خانوادگی بازاریاب">
          <ErpInput value={value.marketerLastName} maxLength={500}
            onChange={event => onChange('marketerLastName', event.target.value)} placeholder="نام خانوادگی بازاریاب" />
        </ErpField>
        <ErpField label="شماره تماس بازاریاب" error={errors.marketerPhoneNumber} className="sm:col-span-2">
          <ErpInput value={value.marketerPhoneNumber} maxLength={30}
            onChange={event => onChange('marketerPhoneNumber', event.target.value)} placeholder="شماره تماس بازاریاب" />
        </ErpField>
      </div>
    </ErpSection>
  </>;
  return <div className="space-y-4">
    <ErpSection title="مشخصات پروژه">
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
      <ErpField label="نام پروژه" error={errors.projectName} required>
        <ErpInput value={value.projectName} maxLength={300}
          onChange={event => onChange('projectName', event.target.value)} placeholder="نام پروژه" required />
      </ErpField>
      <ErpField label="نوع پروژه">
        <ErpSearchableSelect aria-label="نوع پروژه" value={value.projectType}
          onChange={event => onChange('projectType', event.target.value)} placeholder="انتخاب نوع پروژه">
          <option value="">بدون نوع پروژه</option>
          {PROJECT_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </ErpSearchableSelect>
      </ErpField>
      <ErpField label="شهر" className="sm:col-span-2">
        <ErpInput value={value.projectCity} maxLength={500}
          onChange={event => onChange('projectCity', event.target.value)} placeholder="شهر" />
      </ErpField>
      <ErpField label="آدرس" error={errors.projectAddress} required className="sm:col-span-2">
        <ErpTextarea value={value.projectAddress} maxLength={1000} rows={2}
          onChange={event => onChange('projectAddress', event.target.value)} placeholder="آدرس پروژه" required />
      </ErpField>
    </div>
    </ErpSection>
    {supplementary}
  </div>;
}

export function CustomerProjectEditor({ open, onClose, onSubmit, pending, editing, returnToContract, error, ...fields }: React.ComponentProps<typeof CustomerProjectFormFields> & {
  open: boolean;
  onClose: () => void;
  onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  pending: boolean;
  editing: boolean;
  returnToContract?: boolean;
  error?: string | null;
}) {
  const formId = React.useId();
  return <ErpGlassDropdowns>
    <ErpSheet open={open} onClose={onClose} pending={pending} presentation="modal" appearance="form"
      title={editing ? 'ویرایش آدرس پروژه' : 'افزودن آدرس پروژه'}
      footer={<div className="flex flex-wrap items-center justify-between gap-2">
        <ErpPressable type="submit" form={formId} tone="primary" variant="solid" disabled={pending}
          className="inline-flex items-center gap-2 px-4">
          <FaSave aria-hidden="true" className="size-4" />
          {pending ? 'در حال ذخیره…' : editing ? 'ذخیره تغییرات' : returnToContract ? 'ذخیره و بازگشت به قرارداد' : 'افزودن'}
        </ErpPressable>
        <ErpButton label="انصراف" variant="ghost" onClick={onClose} disabled={pending} />
      </div>}>
      <form id={formId} onSubmit={onSubmit} className="space-y-4">
        {error && <ErpInlineState kind="error" title={error} />}
        <CustomerProjectFormFields {...fields} />
      </form>
    </ErpSheet>
  </ErpGlassDropdowns>;
}
