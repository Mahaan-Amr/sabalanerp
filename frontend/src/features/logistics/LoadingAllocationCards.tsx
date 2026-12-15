import React from 'react';
import { ErpCard, ErpFieldView, ErpSection } from '@/components/erp';
import { dateFa, numberFa, unitLabels } from '@/app/dashboard/logistics/logistics-ui';
import type { PartnerLoadingRead } from './partnerLoadingWizard';

type Line = { id: string; productRowId?: string; sourceContractItemId?: string; productSnapshot?: { name?: string } };
type Allocation = {
  id: string;
  revisionNumber?: number;
  queueTurn?: { driverSource: string; admissionSnapshot?: { driver?: { firstName?: string; lastName?: string }; plate?: { plate?: string } } };
  physicalExit?: { occurredAt: string };
  candidate?: { waybills: { number: string }[] };
  lines: { productRowId: string; sourceContractItemId?: string; quantity: string; unit: string }[];
};
type PartnerDriver = NonNullable<PartnerLoadingRead['detail']>['drivers'][number];

export function LoadingAllocationCards({ loading }: { loading: {
  status: string; lines: Line[]; drivers?: PartnerDriver[]; sourceKind?: string;
  canonicalAllocationDrafts?: Allocation[]; canonicalAllocationRevisions?: Allocation[];
} }) {
  const allocations = loading.status === 'DRAFT' ? loading.canonicalAllocationDrafts : loading.canonicalAllocationRevisions;
  const cards = loading.sourceKind === 'PARTNER_CASE'
    ? (loading.drivers ?? []).flatMap(driver => driver.allocation ? [{
        ...driver.allocation, driverName: driver.firstName, plate: driver.vehiclePlate,
      }] : [])
    : (allocations ?? []).map(row => {
        const snapshot = row.queueTurn?.admissionSnapshot;
        return { id: row.id, revisionNumber: row.revisionNumber,
          driverName: row.queueTurn?.driverSource === 'PERSONAL_PICKUP' ? 'راننده شخصی'
            : [snapshot?.driver?.firstName, snapshot?.driver?.lastName].filter(Boolean).join(' '),
          plate: snapshot?.plate?.plate, exitedAt: row.physicalExit?.occurredAt,
          waybillNumbers: row.candidate?.waybills.map(w => w.number) ?? [], lines: row.lines ?? [],
        };
      });
  if (!cards.length) return null;
  return <ErpSection title="تخصیص رانندگان">
    <div className="space-y-3">{cards.map(card => <ErpCard key={card.id} className="min-w-0 space-y-3 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{card.driverName || 'نام راننده ثبت نشده'}</h3>
        {card.plate && <bdi>{card.plate}</bdi>}
      </div>
      {card.revisionNumber != null && <ErpFieldView appearance="row" label="نسخهٔ تخصیص" value={numberFa(card.revisionNumber)} />}
      {card.lines.map(line => {
        const source = loading.lines.find(item => loading.sourceKind === 'PARTNER_CASE'
          ? item.id === line.productRowId
          : 'sourceContractItemId' in line && Boolean(line.sourceContractItemId) && item.sourceContractItemId === line.sourceContractItemId);
        return <ErpFieldView key={line.productRowId} appearance="row" label={source?.productSnapshot?.name || 'قلم تخصیص'}
          value={`${numberFa(line.quantity)} ${unitLabels[line.unit] || line.unit}`} />;
      })}
      {card.waybillNumbers.length > 0 && <ErpFieldView appearance="row" label="بارنامه‌ها" value={card.waybillNumbers.join('، ')} />}
      {card.exitedAt && <ErpFieldView appearance="row" label="خروج ثبت‌شده" value={dateFa(card.exitedAt)} />}
    </ErpCard>)}</div>
  </ErpSection>;
}
