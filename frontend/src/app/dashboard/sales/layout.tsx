import type { ReactNode } from 'react';
import { ErpGlassDropdowns } from '@/components/erp';

export default function SalesLayout({ children }: { children: ReactNode }) {
  return <ErpGlassDropdowns>{children}</ErpGlassDropdowns>;
}
