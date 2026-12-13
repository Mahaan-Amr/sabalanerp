'use client';
import { ErpPage } from '@/components/erp';
import AttendanceRestManager from '@/features/attendance-device/AttendanceRestManager';
export default function AttendanceRestPage() {
  return <ErpPage appearance="glass" title="استراحت پرسنل" backHref="/dashboard/hr/personnel"><AttendanceRestManager /></ErpPage>;
}
