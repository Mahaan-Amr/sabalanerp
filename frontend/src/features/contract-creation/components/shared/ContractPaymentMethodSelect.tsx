import React from 'react';
import { ErpAdaptiveSelect } from '@/components/erp';
import type { PaymentEntryMethod } from '../../types/contract.types';

export const contractPaymentMethodOptions: ReadonlyArray<{ value: PaymentEntryMethod; label: string }> = [
  { value: 'CASH_CARD', label: 'نقدی (کارت‌خوان)' },
  { value: 'CASH_SHIBA', label: 'نقدی (شبا)' },
  { value: 'CHECK', label: 'چک' },
  { value: 'SELLER_CREDIT', label: 'استفاده از اعتبار فروشنده' },
  { value: 'SPECIAL_CUSTOMER_CREDIT', label: 'اعتباری مشتری خاص' },
];

const legacyCustomerBalanceOption = { value: 'CUSTOMER_BALANCE' as const, label: 'استفاده از باقی مانده مشتری' };

export function ContractPaymentMethodSelect({ value, onChange, className, disabled, allowCustomerBalance = false,
  allowSellerCredit = false, sellerCreditLabel, allowSpecialCustomerCredit = false,
  id, 'aria-describedby': describedBy, 'aria-invalid': invalid }: {
  value: PaymentEntryMethod | undefined;
  onChange: (value: PaymentEntryMethod) => void;
  className?: string;
  disabled?: boolean;
  existingContract?: boolean;
  allowCustomerBalance?: boolean;
  allowSellerCredit?: boolean;
  sellerCreditLabel?: string;
  allowSpecialCustomerCredit?: boolean;
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}) {
  const isLegacyCustomerBalance = !allowCustomerBalance && value === 'CUSTOMER_BALANCE';
  return <ErpAdaptiveSelect label="نوع پرداخت" value={value ?? ''} disabled={disabled}
    id={id} aria-describedby={describedBy} aria-invalid={invalid}
    onValueChange={next => {
      const option = contractPaymentMethodOptions.find(option => option.value === next);
      if (option) onChange(option.value);
      else if (allowCustomerBalance && next === legacyCustomerBalanceOption.value) onChange(next);
    }} className={className}>
    {value === undefined && <option value="" disabled>انتخاب روش پرداخت</option>}
    {isLegacyCustomerBalance && <option value="CUSTOMER_BALANCE" disabled>استفاده از باقی مانده مشتری (غیرفعال)</option>}
    {contractPaymentMethodOptions.filter(option => (option.value !== 'SELLER_CREDIT' || allowSellerCredit || value === 'SELLER_CREDIT')
      && (option.value !== 'SPECIAL_CUSTOMER_CREDIT' || allowSpecialCustomerCredit || value === 'SPECIAL_CUSTOMER_CREDIT'))
      .map(option => <option key={option.value} value={option.value} disabled={(option.value === 'SELLER_CREDIT' && !allowSellerCredit) || (option.value === 'SPECIAL_CUSTOMER_CREDIT' && !allowSpecialCustomerCredit)}>
        {option.value === 'SELLER_CREDIT' && sellerCreditLabel ? `${option.label} — ${sellerCreditLabel}` : option.label}</option>)}
    {allowCustomerBalance && <option value={legacyCustomerBalanceOption.value}>{legacyCustomerBalanceOption.label}</option>}
  </ErpAdaptiveSelect>;
}
