'use client';

import { useParams } from 'next/navigation';
import { ErpPage } from '@/components/erp';
import { ShipmentQuantitySummary } from '@/features/shipment-quantities/ShipmentQuantitySummary';

export default function ContractShipmentQuantitiesPage() {
  const contractId = useParams().id as string;
  return (
    <ErpPage
      appearance="glass"
      title="وضعیت ارسال قرارداد"
      backHref={`/dashboard/sales/contracts/${contractId}`}
    >
      <ShipmentQuantitySummary contractId={contractId} compact />
    </ErpPage>
  );
}
