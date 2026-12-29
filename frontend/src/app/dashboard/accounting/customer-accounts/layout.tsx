import type { ReactNode } from 'react';
import styles from '@/features/accounting/customerFinanceScope.module.css';

export default function CustomerFinanceLayout({children}:{children:ReactNode}) {
  return <div data-erp-actions="dense" className={styles.scope}>{children}</div>;
}
