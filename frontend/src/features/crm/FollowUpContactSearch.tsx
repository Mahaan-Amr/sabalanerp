'use client';

import { ErpSheet } from '@/components/erp';
import { CrmCustomerPicker } from '@/features/crm/customer-workflow/CrmCustomerPicker';

export function FollowUpContactSearch({ onClose, onOpenContact }: {
  onClose: () => void;
  onOpenContact: (id: string) => void;
}) {
  return (
    <ErpSheet open title="یافتن مخاطب" presentation="modal" onClose={onClose}>
      <CrmCustomerPicker value="" label="نام یا شماره تلفن" purpose="follow-up" onChange={id => {
        if (id) onOpenContact(id);
      }} />
    </ErpSheet>
  );
}
