import type { ComponentProps } from 'react';
import { ErpPage } from '@/components/erp';

export function LogisticsPage({ printPreview, ...props }: ComponentProps<typeof ErpPage> & { printPreview?: boolean }) {
  return <ErpPage appearance={printPreview ? undefined : 'glass'} {...props} />;
}
