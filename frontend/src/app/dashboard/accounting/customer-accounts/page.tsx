import CustomerAccountsList from '@/features/accounting/CustomerAccountsList';
import { CustomerBalances } from '@/features/accounting/CustomerBalances';
import { ErpPage } from '@/components/erp';

export default async function CustomerAccountsPage({searchParams}:{searchParams:Promise<{view?:string}>}) {
  if ((await searchParams).view === 'balances') return (
    <ErpPage appearance="glass" title="گزارش مانده‌ها" eyebrow="حساب‌های مالی مشتریان" backHref="/dashboard/accounting/customer-accounts">
      <CustomerBalances />
    </ErpPage>
  );
  return <CustomerAccountsList />;
}
