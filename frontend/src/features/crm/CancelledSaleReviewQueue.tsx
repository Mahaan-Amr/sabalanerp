'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { ErpButton, ErpField, ErpInlineState, ErpListContent, ErpPagination, ErpSection, ErpSelect, ErpSheet } from '@/components/erp';
import { crmAPI } from '@/lib/api';
import { CRM_PRE_SALE_RELATIONSHIP_STAGES, crmPersonName, crmRelationshipStageLabel, type CrmPreSaleRelationshipStage } from '@/lib/crmPipeline';

type Contact = {
  id: string;
  firstName: string;
  lastName: string;
  companyName: string | null;
  relationshipStageVersion: number;
};

const pageSize = 10;

export function CancelledSaleReviewQueue({ customerId, onAssessed }: {
  customerId?: string;
  onAssessed?: () => void;
}) {
  const [rows, setRows] = useState<Contact[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [selection, setSelection] = useState<Contact>();

  useEffect(() => {
    const request = new AbortController();
    setLoadError(false);
    crmAPI.getCancelledSaleRelationshipReviews({ customerId, page, limit: pageSize }, request.signal).then(({ data }) => {
      if (request.signal.aborted) return;
      if (!data.success) {
        setLoadError(true);
        return;
      }
      const lastPage = Math.max(1, Math.ceil(data.pagination.total / pageSize));
      if (page > lastPage) {
        setPage(lastPage);
        return;
      }
      setRows(data.data);
      setTotal(data.pagination.total);
    }).catch(() => {
      if (!request.signal.aborted) setLoadError(true);
    });
    return () => request.abort();
  }, [customerId, page, refresh]);

  if (!total && !loadError && !selection) return null;

  return (
    <ErpSection title="بازبینی مخاطبان پس از لغو فروش">
      {loadError ? (
        <ErpInlineState kind="error" title="دریافت بازبینی‌های لغو فروش انجام نشد."
          action={{ label: 'تلاش دوباره', onClick: () => setRefresh(previous => previous + 1) }} />
      ) : (
        <ErpListContent rows={rows} rowKey={row => row.id}
          columns={[{ id: 'name', header: 'مخاطب', priority: 'primary', cell: crmPersonName }]}
          rowActions={row => [{ label: 'تعیین سطح مخاطب', onClick: () => setSelection(row) }]}
          rowActionMode="menu"
          footer={total > pageSize && <ErpPagination currentPage={page} totalPages={Math.ceil(total / pageSize)}
            totalItems={total} itemsPerPage={pageSize} onPageChange={setPage} itemLabel="مخاطب" />} />
      )}
      {selection && <CancelledSaleAssessment contact={selection} onClose={() => setSelection(undefined)}
        onSaved={() => {
          setSelection(undefined);
          setRefresh(previous => previous + 1);
          onAssessed?.();
        }} />}
    </ErpSection>
  );
}

function CancelledSaleAssessment({ contact, onClose, onSaved }: {
  contact: Contact;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [stage, setStage] = useState<CrmPreSaleRelationshipStage | ''>('');
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!stage || pending) return;
    setPending(true);
    setFailed(false);
    try {
      await crmAPI.applyCancelledSaleRelationshipReview(contact.id, {
        assessedStage: stage, relationshipStageVersion: contact.relationshipStageVersion,
      });
      onSaved();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <ErpSheet open title="تعیین سطح مخاطب" presentation="modal" onClose={onClose} pending={pending}>
      <form className="space-y-4" onSubmit={submit}>
        <p>{crmPersonName(contact)}</p>
        <ErpField label="سطح رابطه" required>
          <ErpSelect value={stage} onChange={event => {
            const selected = CRM_PRE_SALE_RELATIONSHIP_STAGES.find(level => level === event.target.value);
            setStage(selected ?? '');
          }} required disabled={pending}>
            <option value="">انتخاب سطح</option>
            {CRM_PRE_SALE_RELATIONSHIP_STAGES.map(level =>
              <option key={level} value={level}>{crmRelationshipStageLabel(level)}</option>)}
          </ErpSelect>
        </ErpField>
        {failed && <ErpInlineState kind="error" title="ثبت ارزیابی انجام نشد. اگر وضعیت مخاطب تغییر کرده، فهرست را دوباره باز کنید." />}
        <ErpButton label="ثبت ارزیابی" type="submit" variant="solid" disabled={!stage || pending} />
      </form>
    </ErpSheet>
  );
}
