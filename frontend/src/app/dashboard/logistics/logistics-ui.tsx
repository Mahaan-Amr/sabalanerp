'use client';
import { ErpBadge } from '@/components/erp';
import { operationalStatusLabel } from '@/features/dispatch/operationalStatusPresentation';
import { loadingDriverSnapshots } from './loading-driver-snapshots';

export const statusLabels: Record<string, string> = {
  DRAFT: 'پیش‌نویس',
  FINALIZED: 'نهایی‌شده',
  CANCELLED: 'لغوشده',
};

export const unitLabels: Record<string, string> = {
  meter: 'متر طول',
  m: 'متر طول',
  squareMeter: 'متر مربع',
  m2: 'متر مربع',
  sqm: 'متر مربع',
  m3: 'متر مکعب',
  kg: 'کیلوگرم',
  ton: 'تن',
  count: 'عدد',
  piece: 'عدد',
};

export const numberFa = (value: any, digits = 3) => {
  if (value == null || value === "") return "—";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "—";
  return numeric.toLocaleString('fa-IR', { maximumFractionDigits: digits });
};

export const dateFa = (value?: string | Date | null) => {
  if (!value) return '—';
  try {
    return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
  } catch {
    return '—';
  }
};

export const StatusBadge = ({ status }: { status: string }) => {
  const tone = status === 'FINALIZED' ? 'success' : status === 'CANCELLED' ? 'danger' : 'warning';
  return <ErpBadge tone={tone}><span className="whitespace-nowrap">{statusLabels[status] || operationalStatusLabel(status)}</span></ErpBadge>;
};

export const driverName = (snapshot: any) => {
  if (!snapshot) return 'بدون راننده';
  return `${snapshot.firstName || ''} ${snapshot.lastName || ''}`.trim() || 'بدون راننده';
};

type DriverPlate = { driverName: string | null; plate: string | null };

export function DriverPlateList({ drivers }: { drivers?: DriverPlate[] }) {
  if (!drivers?.length) return <>بدون راننده</>;
  return <div className="space-y-2">
    {drivers.map(({ driverName, plate }, index) => (
      <div key={index}>
        <p className="font-semibold">{driverName || 'بدون راننده'}</p>
        <p className="whitespace-nowrap text-sm sds-text-secondary"><bdi dir="ltr">{plate || '—'}</bdi></p>
      </div>
    ))}
  </div>;
}

export function LoadingDriverPlates({ loading }: { loading: unknown }) {
  const drivers = loadingDriverSnapshots(loading).map(snapshot => ({
    driverName: driverName(snapshot),
    plate: snapshot?.vehiclePlate,
  }));
  return <DriverPlateList drivers={drivers} />;
}

export const loadingDriversName = (loading: any) => {
  const drivers = loadingDriverSnapshots(loading);
  if (drivers.length) {
    return drivers
      .map((driver: any) => {
        const snapshot = driver.snapshot || driver.driverSnapshot || driver.vehiclePair || driver;
        return driverName(snapshot);
      })
      .filter((name: string) => name && name !== 'بدون راننده')
      .join('، ') || 'بدون راننده';
  }
  return driverName(loading?.driverSnapshot);
};
