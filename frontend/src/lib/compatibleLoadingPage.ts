import { loadingDriverSnapshots } from '../app/dashboard/logistics/loading-driver-snapshots';

const normalize = (value: unknown) => String(value ?? '').toLowerCase()
  .replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15))
  .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\s\u200c-\u200f-]/g, '');

const labels = { DRAFT: 'پیش‌نویس', FINALIZED: 'نهایی‌شده', CANCELLED: 'لغوشده' };

// A supported new tab may reach the predecessor after traffic returns. It
// exposes the latest 100 authorized records, without server search or paging.
export function compatibleLoadingPage(body: any, query: { page?: number; search?: string; status?: string }) {
  if (!body?.success || body.pagination !== undefined || !Array.isArray(body.data)) return body;
  const term = normalize(query.search);
  const counts = { ALL: 0, DRAFT: 0, FINALIZED: 0, CANCELLED: 0 };
  const data = body.data.filter((row: any) => {
    const status = row.status as keyof typeof labels;
    if (term && ![row.loadingNumber, row.customerName, row.projectName, status, labels[status]].some(value => normalize(value).includes(term)) &&
      !loadingDriverSnapshots(row).some(driver => [
        [driver?.firstName, driver?.lastName].filter(Boolean).join(' ') || 'بدون راننده', driver?.vehiclePlate,
      ].some(value => normalize(value).includes(term)))) return false;
    counts.ALL++;
    if (Object.prototype.hasOwnProperty.call(labels, status)) counts[status]++;
    return !query.status || query.status === status;
  });
  return { ...body, data, pagination: { page: 1, totalPages: 1, total: data.length, pageSize: 100, counts } };
}
