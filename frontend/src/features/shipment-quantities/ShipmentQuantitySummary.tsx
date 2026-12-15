'use client';

import { useEffect, useState } from 'react';
import { ErpBadge, ErpCard, ErpEmptyState, ErpInlineState, ErpListContent, ErpLoading, ErpSection, ErpSummaryGrid, type ErpColumn } from '@/components/erp';
import { shipmentQuantityAPI } from '@/lib/api';
import { formatShipmentQuantity, shipmentHealthPresentation, type ShipmentQuantityRow } from './shipmentQuantityPresentation';
import { assertSuccessfulSalesResponse, getSalesOperationalErrorKind, getSalesOperationalErrorMessage } from '@/features/sales/salesOperationalError';

interface ProjectionResponse {
  cutoff: string;
  rows: ShipmentQuantityRow[];
  totalsByUnit: Array<{
    unit: string;
    contracted: string | null;
    finalizedReserved: string | null;
    physicallyDispatched: string | null;
    availableToLoad: string | null;
    affectedRowCount: number;
    isComplete: boolean;
  }>;
}

const unitLabel = (unit: string) => ({ meter: 'متر طول', squareMeter: 'متر مربع', count: 'عدد', ton: 'تن' }[unit] || 'واحد ثبت‌شده');

const quantityColumns: ErpColumn<ShipmentQuantityRow>[] = [
  {
    id: 'item',
    header: 'قرارداد و ردیف',
    priority: 'primary',
    cell: row => <p className="font-semibold sds-text-primary">
      <bdi>{row.contractNumber || '—'}</bdi> · {row.productName || 'محصول'}
    </p>,
  },
  { id: 'unit', header: 'واحد', cell: row => unitLabel(row.unit) },
  { id: 'contracted', header: 'قرارداد', cell: row => formatShipmentQuantity(row.quantities?.contracted) },
  { id: 'reserved', header: 'رزروشده', cell: row => formatShipmentQuantity(row.quantities?.finalizedReserved) },
  { id: 'dispatched', header: 'خارج‌شده', cell: row => formatShipmentQuantity(row.quantities?.physicallyDispatched) },
  { id: 'available', header: 'قابل بارگیری', cell: row => formatShipmentQuantity(row.quantities?.availableToLoad) },
  {
    id: 'health',
    header: 'سلامت',
    cell: row => {
      const health = shipmentHealthPresentation(row.health);
      return <>
        <ErpBadge tone={health.tone}>{health.label}</ErpBadge>
        {row.healthReasons.length > 0 && <p className="sds-text-secondary mt-1 max-w-xs text-sm">{row.healthReasons.join('، ')}</p>}
      </>;
    },
  },
];

export function ShipmentQuantitySummary({ contractId, customerId, compact = false }: { contractId?: string; customerId?: string; compact?: boolean }) {
  const [data, setData] = useState<ProjectionResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshError, setRefreshError] = useState('');
  const [refreshErrorKind, setRefreshErrorKind] = useState<'error' | 'permission' | 'stale'>('error');

  useEffect(() => {
    let active = true;
    setLoading(true);
    const request = contractId ? shipmentQuantityAPI.getContract(contractId) : shipmentQuantityAPI.getCustomer(customerId!);
    request.then((response) => {
      if (!active) return;
      assertSuccessfulSalesResponse(response);
      setData(response.data.data);
      setRefreshError('');
      setRefreshErrorKind('error');
    }).catch((error) => {
      if (active) {
        setRefreshErrorKind(getSalesOperationalErrorKind(error));
        setRefreshError(getSalesOperationalErrorMessage(error, {
          failedAction: 'دریافت اطلاعات ارسال',
          nextStep: 'صفحه را تازه‌سازی و دوباره تلاش کنید.',
        }));
      }
    }).finally(() => {
      if (active) setLoading(false);
    });
    return () => { active = false; };
  }, [contractId, customerId]);

  if (loading && !data) return <ErpLoading />;
  if (!data && refreshError) return <ErpInlineState kind={refreshErrorKind} title={refreshError} />;

  return (
    <ErpSection title="مانده ارسال" description="مقادیر قرارداد، رزروشده، خارج‌شده و قابل بارگیری از شواهد ثبت‌شده محاسبه می‌شوند.">
      {refreshError && <ErpInlineState kind="stale" title={<>آخرین اطلاعات موفق نمایش داده می‌شود. {refreshError}</>} className="mb-4" />}
      {!data?.rows.length ? (
        <ErpEmptyState title="هنوز شواهد ارسال قابل نمایش نیست" />
      ) : (
        <div className="space-y-4">
          {data.totalsByUnit.map((total) => (
            <ErpCard key={total.unit} tone={total.isComplete ? 'neutral' : 'warning'} className="p-3">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="sds-text-primary text-sm font-semibold">جمع {unitLabel(total.unit)}</h3>
                {!total.isComplete && <ErpBadge tone="warning">جمع شناخته‌شده · {total.affectedRowCount.toLocaleString('fa-IR')} ردیف نیازمند بررسی</ErpBadge>}
              </div>
              <ErpSummaryGrid columns={2} items={[
                { label: 'قرارداد', value: formatShipmentQuantity(total.contracted) },
                { label: 'رزروشده', value: formatShipmentQuantity(total.finalizedReserved) },
                { label: 'خارج‌شده', value: formatShipmentQuantity(total.physicallyDispatched) },
                { label: 'قابل بارگیری', value: formatShipmentQuantity(total.availableToLoad), tone: total.availableToLoad?.startsWith('-') ? 'danger' : total.availableToLoad ? 'success' : 'warning' },
              ]} />
            </ErpCard>
          ))}
          <ErpListContent rows={data.rows} rowKey={row => `${row.contractItemId}:${row.unit}`}
            columns={quantityColumns} density="compact" mobileLayout={compact ? 'cards' : 'table'} />
        </div>
      )}
    </ErpSection>
  );
}
