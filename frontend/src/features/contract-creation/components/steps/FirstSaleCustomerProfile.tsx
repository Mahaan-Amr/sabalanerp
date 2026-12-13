import { useState } from 'react';
import { ErpButton, ErpCard, ErpField, ErpFieldView, ErpInlineState, ErpInput, ErpAdaptiveSelect } from '@/components/erp';
import { CustomerActivityCategoryEditor, type CustomerActivityCategory } from '@/features/crm/customer-workflow/CustomerActivityCategory';
import { crmAPI, type FirstSaleCustomer, type FirstSaleCustomerProfile as Profile } from '@/lib/api';
import { assertSuccessfulSalesResponse, getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';

export function FirstSaleCustomerProfile({ customer, onCompleted, onCancel }: {
  customer: FirstSaleCustomer;
  onCompleted: (id: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [firstName, setFirstName] = useState(customer.firstName);
  const [lastName, setLastName] = useState(customer.lastName);
  const [customerType, setCustomerType] = useState<Profile['customerType']>(
    customer.customerType === 'Company' || customer.customerType === 'Government' ? customer.customerType : 'Individual',
  );
  const [activityCategory, setActivityCategory] = useState<CustomerActivityCategory | ''>(customer.activityCategory ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();

  return <ErpCard>
    <form className="space-y-4" onSubmit={async event => {
      event.preventDefault();
      if (pending || !firstName.trim() || !lastName.trim() || !activityCategory) return;
      setPending(true);
      setError(undefined);
      try {
        const response = await crmAPI.completeFirstSaleCustomer(customer.id, { firstName, lastName, customerType, activityCategory });
        assertSuccessfulSalesResponse(response);
        await onCompleted(customer.id);
      } catch (failure) {
        setError(getSalesOperationalErrorMessage(failure, { failedAction: 'تکمیل اطلاعات مشتری', nextStep: 'اطلاعات را بررسی و دوباره تلاش کنید.' }));
      } finally { setPending(false); }
    }}>
      <h3 className="text-lg font-semibold">تکمیل اطلاعات مشتری</h3>
      <ErpFieldView appearance="row" label="مخاطب" value={customer.name} />
      {customer.phone && <ErpFieldView appearance="row" label="شماره موبایل ثبت‌شده" value={<bdi>{customer.phone}</bdi>} />}
      <div className="grid gap-4 sm:grid-cols-2">
        <ErpField label="نام" required>
          <ErpInput value={firstName} required onChange={event => setFirstName(event.target.value)} />
        </ErpField>
        <ErpField label="نام خانوادگی" required>
          <ErpInput value={lastName} required onChange={event => setLastName(event.target.value)} />
        </ErpField>
        <ErpField label="نوع مشتری" required>
          <ErpAdaptiveSelect label="نوع مشتری" value={customerType} onValueChange={value => {
            if (value === 'Individual' || value === 'Company' || value === 'Government') setCustomerType(value);
          }}>
            <option value="Individual">شخص حقیقی</option>
            <option value="Company">شرکت</option>
            <option value="Government">سازمان دولتی</option>
          </ErpAdaptiveSelect>
        </ErpField>
        <CustomerActivityCategoryEditor value={activityCategory} onChange={setActivityCategory} />
      </div>
      {error && <ErpInlineState kind="error" title={error} />}
      <div className="flex flex-wrap gap-2">
        <ErpButton type="submit" tone="primary" disabled={pending || !firstName.trim() || !lastName.trim() || !activityCategory}
          label={pending ? 'در حال ذخیره…' : 'ذخیره و انتخاب مشتری'} />
        <ErpButton type="button" variant="outline" disabled={pending} onClick={onCancel} label="انتخاب مشتری دیگر" />
      </div>
    </form>
  </ErpCard>;
}
