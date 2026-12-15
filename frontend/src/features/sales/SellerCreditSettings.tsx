'use client';
import { useCallback, useEffect, useState } from 'react';
import { ErpField, ErpInlineState, ErpListContent, ErpRialInput, ErpSection, type ErpColumn } from '@/components/erp';
import { dispatchCreditApi, type SellerCreditBalance } from './dispatchCreditApi';
import { userFacingError } from '@/features/dispatch/userFacingError';
type Row = SellerCreditBalance & { id: string; firstName: string; lastName: string; username: string };
const money = (value: string) => BigInt(value).toLocaleString('fa-IR');
export default function SellerCreditSettings() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const values = await dispatchCreditApi.sellers(); setRows(values); setLimits(Object.fromEntries(values.map(row => [row.id, row.limitRials]))); }
    catch (failure) { setError(userFacingError(failure, 'فهرست اعتبار فروشندگان دریافت نشد.')); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const save = async (row: Row) => {
    setPending(row.id); setError(null); setSaved(null);
    try { const balance = await dispatchCreditApi.limit(row.id, limits[row.id]);
      setRows(previous => previous?.map(item => item.id === row.id ? { ...item, ...balance } : item) ?? []);
      setSaved(row.id);
    } catch (failure) { setError(userFacingError(failure, 'سقف اعتبار ذخیره نشد.')); }
    finally { setPending(null); }
  };
  const columns: ErpColumn<Row>[] = [
    { id: 'seller', header: 'فروشنده', priority: 'primary', cell: row => <div>
      <p className="font-semibold sds-text-primary">{row.firstName} {row.lastName}</p>
      <bdi className="text-xs sds-text-secondary">{row.username}</bdi>
    </div> },
    { id: 'used', header: 'مصرف‌شده (ریال)', cell: row => <bdi>{money(row.usedRials)}</bdi> },
    { id: 'available', header: 'قابل‌مصرف (ریال)', cell: row => <>
      <bdi>{money(row.availableRials)}</bdi>
      {BigInt(row.balanceRials) < BigInt(0) && <span className="block sds-text-danger">کسری <bdi>{money(String(-BigInt(row.balanceRials)))}</bdi></span>}
    </> },
    { id: 'limit', header: 'سقف اعتبار (ریال)', priority: 'primary', cell: row =>
      <ErpField label={`سقف اعتبار ${row.firstName} ${row.lastName}`}>
        <ErpRialInput value={limits[row.id] ?? ''} disabled={Boolean(pending)}
          onValueChange={value => { setLimits(previous => ({ ...previous, [row.id]: value })); setSaved(null); }} />
      </ErpField> },
  ];

  return <ErpSection title="اعتبار فروشندگان">
    {error && <ErpInlineState kind="error" title={error} action={{ label: 'تلاش دوباره', onClick: () => void load() }} />}
    <ErpListContent density="compact" rows={rows ?? []} rowKey={row => row.id} columns={columns}
      isLoading={!rows && !error}
      emptyState={!error && <ErpInlineState kind="empty" title="فروشنده دارای دسترسی فعال یافت نشد." />}
      rowActionMode="menu"
      rowActions={row => [{
        label: saved === row.id ? 'ذخیره شد' : 'ذخیره اعتبار',
        disabled: Boolean(pending) || !/^\d+$/.test(limits[row.id] ?? ''),
        onClick: () => void save(row),
      }]} />
  </ErpSection>;
}
