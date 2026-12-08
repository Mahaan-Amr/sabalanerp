'use client';

import { useParams, useSearchParams } from 'next/navigation';
import { ErpPage } from '@/components/erp';
import { salesCustomerHref } from '@/features/sales/salesCustomerNavigation';
import { ShipmentQuantitySummary } from '@/features/shipment-quantities/ShipmentQuantitySummary';

export default function CustomerShipmentQuantitiesPage() {
  const customerId = useParams().id as string;
  const salesContext = useSearchParams().get('workspace') === 'sales';
  const customerHref = `/dashboard/crm/customers/${customerId}`;
  return (
    <ErpPage
      appearance={salesContext ? 'glass' : undefined}
      eyebrow={salesContext ? undefined : "مشتری"}
      title="وضعیت ارسال مشتری"
      description="جمع شناخته‌شده هر واحد با امکان ردیابی تا قرارداد و ردیف مبدأ"
      backHref={salesContext ? salesCustomerHref(customerHref) : customerHref}
    >
      <ShipmentQuantitySummary customerId={customerId} compact={salesContext} />
    </ErpPage>
  );
}
