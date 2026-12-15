import api from '@/lib/api';

export type ReportFilters = {
  q?: string; stone?: string; stoneKey?: string; mine?: string; mineKey?: string; product?: string; contract?: string; customer?: string; project?: string; unit?: string;
  status?: string; sort?: string; direction?: string; from?: string; to?: string;
};

type Movement = { id: string; kind: string; date: string; quantity: string; loading: string; waybill: string; driver: string };
type Product = { productCode: string; productName: string; stoneCode: string; stoneName: string; mineCode: string; mineName: string; unit: string };
export type ReportRow = Product & {
  id: string; health: 'current' | 'review'; verifiedAt: string | null;
  contracted: string | null; shipped: string | null; remaining: string | null; reserved: string | null;
  unallocated: string | null; excess: string | null; periodShipped: string | null; movements?: Movement[];
  contract: { key: string; number: string; customer: string; project: string; partner: string; date: string;
    active: boolean; financialPending: boolean };
};
export type ReportTotal = Product & { key: string; contracted: string | null; shipped: string | null; remaining: string | null;
  excess: string | null; reviewCount: number };
export type ReportContract = {
  contract: ReportRow['contract'];
  amounts: Pick<ReportRow, 'unit' | 'contracted' | 'shipped' | 'remaining' | 'periodShipped'>[];
};
export type ReportView = 'stone' | 'product' | 'contracts' | 'items' | 'history';
export type ReportPage = { at: string; records: (ReportRow | ReportTotal | ReportContract)[];
  contractCount: number; page: number; pageSize: number; totalRows: number };

const base = '/logistics/reports';
const detailPath = (key?: string) => key ? `${base}/contracts/${encodeURIComponent(key)}` : base;

export const logisticsReportsAPI = {
  access: (signal?: AbortSignal) => api.get(`${base}/access`, { signal }),
  read: (view: ReportView, filters: ReportFilters, page: number, signal: AbortSignal, key?: string) =>
    api.get<{ success: true; data: ReportPage }>(detailPath(key), { params: { ...filters, view, page }, signal }),
  pdf: (filters: ReportFilters, key?: string) =>
    api.get<Blob>(`${detailPath(key)}/export.pdf`, { params: filters, responseType: 'blob' }),
};
