'use client';

import nextDynamic from 'next/dynamic';
import { ErpLoading, ErpInlineState } from '@/components/erp';
import { PartnerCreationRuntime } from '@/features/contract-creation/partner/PartnerCreationRuntime';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { crmAPI, salesAPI, type FirstSaleCustomer } from '@/lib/api';
import { buildReplacementWizardData } from '@/features/contract-creation/services/contractReplacement';
import type { ContractWizardData } from '@/features/contract-creation/types/contract.types';
import { assertSuccessfulSalesResponse, getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';

export const dynamic = 'force-dynamic';

const CreateContractWizardClient = nextDynamic(
  () => import('@/features/contract-creation/CreateContractWizardClient'),
  {
    ssr: false,
    loading: () => <ErpLoading />
  }
);

export default function CreateContractPage() {
  const params = useSearchParams();
  const sourceId = params.get('copyFrom');
  const firstSaleCustomerId = sourceId ? null : params.get('customerId');
  const [replacement, setReplacement] = useState<{ sourceId: string; data?: ContractWizardData; error?: string } | null>(null);
  const [firstSale, setFirstSale] = useState<{ id: string; customer?: FirstSaleCustomer; error?: string }>();
  useEffect(() => {
    if (!firstSaleCustomerId) return;
    const controller = new AbortController();
    void crmAPI.getFirstSaleCustomer(firstSaleCustomerId, controller.signal).then(response => {
      assertSuccessfulSalesResponse(response);
      if (!controller.signal.aborted) setFirstSale({ id: firstSaleCustomerId, customer: response.data.data });
    }).catch(failure => {
      if (!controller.signal.aborted) setFirstSale({ id: firstSaleCustomerId, error: getSalesOperationalErrorMessage(failure,
        { failedAction: 'دریافت اطلاعات مخاطب', nextStep: 'دسترسی به مخاطب را بررسی و دوباره تلاش کنید.' }) });
    });
    return () => controller.abort();
  }, [firstSaleCustomerId]);
  useEffect(() => {
    if (!sourceId) return;
    let current = true;
    void salesAPI.getContract(sourceId).then(response => {
      assertSuccessfulSalesResponse(response);
      const contract = response.data.data;
      if (!contract.reactivationActions?.canCreateReplacement || !contract.contractData || !contract.customer) {
        throw new Error('ساخت قرارداد جایگزین مجاز نیست؛ وضعیت قرارداد و اطلاعات مشتری را بررسی کنید.');
      }
      const data = buildReplacementWizardData(contract);
      if (current) setReplacement({ sourceId, data });
    }).catch(failure => {
      if (current) setReplacement({ sourceId, error: getSalesOperationalErrorMessage(failure,
        { failedAction: 'آماده‌سازی قرارداد جدید', nextStep: 'به قرارداد قبلی برگردید و دوباره تلاش کنید.' }) });
    });
    return () => { current = false; };
  }, [sourceId]);
  if (sourceId && replacement?.sourceId !== sourceId) return <ErpLoading />;
  if (sourceId && replacement?.error) return <ErpInlineState kind="error" title={replacement.error} />;
  if (firstSaleCustomerId && firstSale?.id !== firstSaleCustomerId) return <ErpLoading />;
  if (firstSaleCustomerId && firstSale?.error) return <ErpInlineState kind="error" title={firstSale.error} />;
  return <PartnerCreationRuntime ordinary={<CreateContractWizardClient key={sourceId || firstSaleCustomerId || 'ordinary'}
    replacementWizardData={sourceId ? replacement?.data : undefined}
    firstSaleCustomer={firstSaleCustomerId ? firstSale?.customer : undefined} />} />;
}
