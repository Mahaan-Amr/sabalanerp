import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'تأیید فاکتور فروش',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function BuyerInvoiceLayout({ children }: { children: ReactNode }) {
  return children;
}
