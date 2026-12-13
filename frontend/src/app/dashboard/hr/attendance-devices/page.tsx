'use client';
import { ErpPage } from '@/components/erp';
import AttendanceDevicePanel from '@/features/attendance-device/AttendanceDevicePanel';
export default function AttendanceDevicesPage() {
  return <ErpPage appearance="glass" title="اتصال دستگاه حضور و غیاب"><AttendanceDevicePanel /></ErpPage>;
}
