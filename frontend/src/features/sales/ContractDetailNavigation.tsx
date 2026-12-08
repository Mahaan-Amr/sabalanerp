'use client';

import React from 'react';
import { FaClock, FaCreditCard, FaFileContract, FaTruck } from 'react-icons/fa';
import { ErpSegmentedControl } from '@/components/erp';

export type ContractDetailSection = 'summary' | 'items' | 'financial' | 'history';

export function ContractDetailNavigation({ value, onChange, itemCount }: {
  value: ContractDetailSection; onChange: (section: ContractDetailSection) => void; itemCount?: number;
}) {
  return <ErpSegmentedControl appearance="toolbar" mobileColumns={2} value={value} onChange={onChange} options={[
    { value: 'summary', label: 'خلاصه', icon: FaFileContract }, { value: 'items', label: 'اقلام و تحویل', icon: FaTruck, count: itemCount, countTone: 'neutral' },
    { value: 'financial', label: 'وضعیت مالی', icon: FaCreditCard }, { value: 'history', label: 'سوابق', icon: FaClock },
  ]} />;
}
