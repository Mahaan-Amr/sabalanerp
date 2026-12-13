import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = {
  title: 'رسید تحویل محموله',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function DeliveryReceiptLayout({ children }: { children: ReactNode }) {
  return children;
}
