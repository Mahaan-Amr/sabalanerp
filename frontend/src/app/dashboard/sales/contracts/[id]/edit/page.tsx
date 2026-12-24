'use client';

import { isCurrentContractFlow, type ContractLifecyclePresentation } from '@/features/sales/contractLifecyclePresentation';
import dynamic from 'next/dynamic';
import { useEffect, useState } from 'react';
import PersianCalendar from '@/lib/persian-calendar';
import { useParams, useRouter } from 'next/navigation';
import { ErpCard, ErpInlineState, ErpLoading } from '@/components/erp';
import { dashboardAPI, salesAPI } from '@/lib/api';
import { getContractPermissions, type User } from '@/lib/permissions';
import type { ContractWizardData } from '@/features/contract-creation/types/contract.types';
import {
  contractCorrectionBannerTitle,
  contractCorrectionCategoryLabel,
} from '@/features/contract-creation/services/contractCorrectionPresentation';
import { readPartnerCaseEditorEntry } from '@/features/partner-sales/cases/partnerCaseHttpPort';
import { resolvePartnerContractRoute } from '@/features/partner-sales/cases/partnerContractRouting';
import { assertSuccessfulSalesResponse, getSalesOperationalErrorKind, getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';

const CreateContractWizardClient = dynamic(
  () => import('@/features/contract-creation/CreateContractWizardClient'),
  {
    ssr: false,
    loading: () => <ErpLoading />
  }
);

interface ContractForEdit extends ContractLifecyclePresentation {
  id: string;
  status: string;
  updatedAt: string;
  customerCreditCustomerId?: string | null;
  customerCreditAmountRials?: string | number;
  customerCreditPromisedDate?: string | null;
  isInactive?: boolean;
  accountingEditLocked?: boolean;
  canOpenCorrectionEdit?: boolean;
  activeCorrectionRequest?: {
    id: string;
    category: string;
    priority?: string;
    accountantNote: string;
    resolutionNote?: string | null;
    dueAt?: string;
  } | null;
  contractData?: ContractWizardData | null;
  payments?: Array<{ paymentMethod: string; paymentDate?: string | null }>;
  productGraphProjection?: { revision: number } | null;
  customerId?: string;
  contractNumber: string;
  createdByUser?: {
    id: string;
  };
  partnerKind?: string | null;
  partnerCaseId?: string | null;
  partnerRevision?: number | null;
  partnerIntegrityHash?: string | null;
}

export default function SalesContractEditPage() {
  const params = useParams();
  const router = useRouter();
  const contractId = params.id as string;
  const [contract, setContract] = useState<ContractForEdit | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'error' | 'permission' | 'stale'>('error');
  const [retryLoad, setRetryLoad] = useState(false);
  const [retrySequence, setRetrySequence] = useState(0);

  useEffect(() => {
    let mounted = true;

    const load = async () => {
      try {
        setLoading(true);
        const [contractResponse, profileResponse] = await Promise.all([
          salesAPI.getContract(contractId),
          dashboardAPI.getProfile()
        ]);

        if (!mounted) return;
        if (!contractResponse.data.success || !contractResponse.data.data) {
          setRetryLoad(false);
          setError('قرارداد پیدا نشد. به فهرست قراردادها برگردید و قرارداد دیگری را انتخاب کنید.');
          setErrorKind('stale');
          return;
        }

        const nextContract = contractResponse.data.data as ContractForEdit;
        assertSuccessfulSalesResponse(profileResponse);
        setRetryLoad(false);
        const user = profileResponse.data?.data as User | undefined;
        const permissions = user ? getContractPermissions(user) : null;

        const partner = resolvePartnerContractRoute(nextContract);
        if (partner.kind !== 'ordinary') {
          if (partner.kind === 'partner') {
            const row = await readPartnerCaseEditorEntry(partner.caseId);
            if (row.canContinue && row.editRecovery) {
              router.replace(`/dashboard/sales/contracts/create?caseId=${encodeURIComponent(partner.caseId)}&draftId=${encodeURIComponent(row.editRecovery.recoveryId)}&baseRevision=${row.editRecovery.baseRevision}`);
            } else router.replace(`/dashboard/sales/contracts/${contractId}`);
          }
          setContract(nextContract);
          setError(null);
          return;
        }

        if (!permissions?.canEdit && nextContract.createdByUser?.id !== user?.id) {
          setError('ویرایش این قرارداد برای شما مجاز نیست. به صفحه مشاهده قرارداد برگردید.');
          setErrorKind('permission');
          return;
        }

        if (nextContract.status === 'CANCELLED') {
          setError('قرارداد لغو شده است؛ فعال‌سازی را از صفحه مشاهده قرارداد انجام دهید.');
          setErrorKind('stale');
          return;
        }
        if (nextContract.isInactive) {
          setError('این قرارداد غیرفعال و فقط‌خواندنی است. به صفحه مشاهده قرارداد برگردید.');
          setErrorKind('stale');
          return;
        }

        if (isCurrentContractFlow(nextContract) && nextContract.commercialActions?.canEdit !== true) {
          setError(nextContract.status === 'EXPIRED' ? 'مهلت قرارداد منقضی شده است؛ تمدید آن به مدیر یا ادمین فروش نیاز دارد.' : 'ویرایش قرارداد مجاز نیست؛ مسیر اصلاح را در پرونده حسابداری بررسی کنید.');
          setErrorKind('stale');
          return;
        }
        if (nextContract.accountingEditLocked && !nextContract.canOpenCorrectionEdit) {
          setError('این قرارداد پس از تأیید مالی قابل‌ویرایش نیست. از صفحه قرارداد، مسیر درخواست اصلاح را بررسی کنید.');
          setErrorKind('stale');
          return;
        }

        if (!nextContract.contractData) {
          setError('نسخهٔ قابل‌ویرایش این قرارداد موجود نیست. به صفحه مشاهده قرارداد برگردید.');
          setErrorKind('stale');
          return;
        }

        setContract(nextContract);
        setRetryLoad(false);
        setError(null);
        setErrorKind('error');
      } catch (err: any) {
        if (!mounted) return;
        setError(getSalesOperationalErrorMessage(err, {
          failedAction: 'دریافت اطلاعات ویرایش قرارداد',
          nextStep: 'به صفحه مشاهده قرارداد برگردید یا دوباره تلاش کنید.'
        }));
        setErrorKind(getSalesOperationalErrorKind(err));
        setRetryLoad(true);
      } finally {
        if (mounted) setLoading(false);
      }
    };

    load();

    return () => {
      mounted = false;
    };
  }, [contractId, retrySequence]);

  if (loading) {
    return (
      <div className="sds-workspace" dir="rtl">
        <ErpLoading />
      </div>
    );
  }

  if (error || !contract) {
    return (
      <div className="sds-workspace py-8" dir="rtl">
        <ErpInlineState
          kind={errorKind}
          title={error || 'قرارداد پیدا نشد. به فهرست قراردادها برگردید.'}
          action={{
            label: retryLoad ? 'تلاش دوباره' : 'مشاهده قرارداد',
            ...(retryLoad ? { onClick: () => setRetrySequence((current) => current + 1) } : { href: `/dashboard/sales/contracts/${contractId}` })
          }}
        />
      </div>
    );
  }

  const partnerRoute = resolvePartnerContractRoute(contract);
  if (partnerRoute.kind !== 'ordinary') {
    return <ErpCard className="py-8"><ErpInlineState
      kind={partnerRoute.kind === 'blocked' ? 'error' : 'permission'}
      title={partnerRoute.kind === 'blocked' ? 'شواهد نسخه پرونده فروش همکار کامل نیست؛ ویرایش متوقف شد.' : 'ویرایش قرارداد فروش همکار از صفحه پرونده ادامه می‌یابد.'}
      action={{ label: 'مشاهده پرونده', href: `/dashboard/sales/contracts/${contractId}` }} /></ErpCard>;
  }

  if (!contract.contractData) {
    return <ErpCard className="py-8"><ErpInlineState kind="stale" title="نسخهٔ قابل‌ویرایش این قرارداد موجود نیست. به صفحه مشاهده قرارداد برگردید."
      action={{ label: 'مشاهده قرارداد', href: `/dashboard/sales/contracts/${contractId}` }} /></ErpCard>;
  }

  const correction = contract.canOpenCorrectionEdit ? contract.activeCorrectionRequest : null;

  return (
    <CreateContractWizardClient
      mode="edit"
      glassEdit
      editNotice={correction && (
        <ErpInlineState
          kind="stale"
          title={<>
            {contractCorrectionBannerTitle(correction.accountantNote)}
            <span className="ms-2 text-sm sds-text-secondary">
              دسته: {contractCorrectionCategoryLabel(correction.category)}
            </span>
          </>}
        />
      )}
      contractId={contract.id}
      initialContractStatus={contract.status}
      savedCreditPromise={contract.customerCreditCustomerId && contract.customerCreditPromisedDate &&
        Number(contract.customerCreditAmountRials) > 0 ? {
          customerId: contract.customerCreditCustomerId,
          date: PersianCalendar.toPersian(contract.customerCreditPromisedDate.slice(0, 10))
        } : undefined}
      legacySavedVersionAt={contract.commercialFlowVersion === 0 ? contract.updatedAt : undefined}
      correctionExpiresAt={contract.activeCorrectionRequest?.dueAt}
      initialWizardData={{
        ...contract.contractData,
        payment: { ...contract.contractData.payment, payments: contract.contractData.payment.payments.map(payment => {
          const liveDate = ['SELLER_CREDIT', 'SPECIAL_CUSTOMER_CREDIT'].includes(payment.method) ? contract.payments?.find(row => row.paymentMethod === payment.method)?.paymentDate : null;
          return liveDate ? { ...payment, paymentDate: PersianCalendar.toPersian(liveDate, 'jYYYY/jMM/jDD') } : payment;
        }) },
        productGraphRevision: contract.productGraphProjection?.revision ?? 0
      }}
    />
  );
}
