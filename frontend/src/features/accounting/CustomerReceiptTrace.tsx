'use client';
import { accountText } from './customerDisplay';
import { useState } from 'react';
import { ErpBadge, ErpButton, ErpCard, ErpEmptyState, ErpField, ErpSearchableSelect } from '@/components/erp';
import { accountMoney, accountStatusLabels, freeReceiptRials, type CustomerAccount } from './customerAccountModel';
import { recordForPostedItem } from './customerPostedLinks';
import { dateFa } from './accountingUi';
import styles from './customerAccountWorkspace.module.css';

export default function CustomerReceiptTrace({ account, onAllocate, onItem, onEvidence, evidenceLoading }: {
  account: CustomerAccount; onAllocate: (receiptId: string) => void; onItem: (id: string) => void; onEvidence: (id: string) => void; evidenceLoading: boolean;
}) {
  const [selected, setSelected] = useState('');
  const receipt = account.receipts.find(row => row.id === selected) ?? account.receipts[0];
  if (!receipt) return <ErpEmptyState title="دریافت قطعی ثبت نشده است" />;
  const replacements = (account.replacementHistory ?? []).filter(event => event.receiptId === receipt.id
    || event.shares.some(row => row.receiptId === receipt.id));
  const allocations = receipt.allocations.filter(row => !row.reversedAt);
  const shares = allocations.flatMap(allocation => allocation.lines.map((line, index) => ({ ...line, allocation, key: `${allocation.id}:${index}` })));
  return <ErpCard className="p-4 sm:p-5"><div className={styles.trace}>
    <div className="min-w-0 space-y-4"><ErpField label="دریافت"><ErpSearchableSelect value={receipt.id} onChange={event => setSelected(event.target.value)}>{account.receipts.map(row => <option key={row.id} value={row.id}>
      {accountStatusLabels[row.componentKind || 'BANK'] || 'دریافت'} · {accountMoney(row.effectiveAmountRials ?? row.amountRials)} · {dateFa(row.occurredAt)}{row.payerName && ' · ' + row.payerName}</option>)}</ErpSearchableSelect></ErpField>
      {receipt.adjustments?.some(row => row.kind === 'CANCEL_RECEIPT') && <ErpBadge tone="neutral">لغوشده</ErpBadge>}
      {replacements.map(event => {
        const original = account.treasuryChecks.find(row => row.id === event.checkInstrumentId);
        return <ErpCard key={event.ledgerVoucherId} className="space-y-2 p-3">
          <strong>جایگزینی چک {original?.serialNumber} · {accountMoney(event.amountRials)}</strong>
          <p>{dateFa(event.occurredAt)} · {event.reference} · {event.disposition === 'SUPPLIER_PENDING'
            ? 'هنگام ثبت نزد تأمین‌کننده' : event.disposition === 'HELD' ? 'هنگام ثبت نزد صندوق' : 'عودت به مشتری'}</p>
          <div className="flex flex-wrap gap-2">
            {receipt.id !== event.receiptId && <ErpButton label="دریافت اصلی" onClick={() => setSelected(event.receiptId)} tone="neutral" />}
            {event.shares.map(share => {
              const row = account.receipts.find(item => item.id === share.receiptId);
              const check = account.treasuryChecks.find(item => item.id === row?.checkInstrumentId);
              const label = check ? 'چک ' + check.serialNumber : accountStatusLabels[row?.componentKind ?? 'BANK'] ?? 'وجه';
              return <ErpButton key={share.receiptId} label={label + ' · ' + accountMoney(share.amountRials)}
                tone="neutral" disabled={!row || row.id === receipt.id} onClick={() => setSelected(share.receiptId)} />;
            })}
            <ErpButton label="سند جایگزینی" tone="neutral" disabled={evidenceLoading} onClick={() => onEvidence(event.ledgerVoucherId)} />
          </div>
        </ErpCard>;
      })}
      {receipt.payerName && <p>پرداخت‌کننده واقعی · {receipt.payerName}</p>}
      <strong className="block">{accountMoney(receipt.effectiveAmountRials ?? receipt.amountRials)}</strong>
      <p className="text-sm sds-text-secondary">آزاد: {accountMoney(freeReceiptRials(receipt))}</p>
      <ErpButton label="سند دریافت" tone="neutral" disabled={evidenceLoading} onClick={() => onEvidence(receipt.postedVoucherId)} />
      {account.capabilities.canManageTreasury && BigInt(freeReceiptRials(receipt)) > BigInt(0) && <ErpButton label="تخصیص اعتبار" onClick={() => onAllocate(receipt.id)} />}
    </div>
    <div className="min-w-0 space-y-3"><div className="flex flex-wrap items-center gap-2"><strong>ارتباط با بدهی‌ها</strong><ErpBadge tone={shares.length ? 'success' : 'neutral'}>{shares.length.toLocaleString('fa-IR')} سهم فعال</ErpBadge></div>
      {!shares.length && <ErpEmptyState title="تخصیص فعالی ندارد" />}
      {shares.map(share => {
        const item = account.activityItems.find(row => row.id === share.openItemId);
        const originalReceipt = item?.checkInstrumentId
          ? account.receipts.find(row => row.checkInstrumentId === item.checkInstrumentId) : undefined;
        const record = item ? recordForPostedItem(account, item) : undefined;
        const contract = account.contracts.find(row => row.id === item?.contractId);
        return <ErpCard key={share.key} className="space-y-3 p-4" tone="success"><div className="flex flex-wrap justify-between gap-3"><strong>{contract ? `قرارداد ${contract.contractNumber}` : item?.contractId ? 'قرارداد تاریخی' : 'مستقل از قرارداد'}</strong><strong>{accountMoney(share.amountRials)}</strong></div>
          <p className="break-words text-sm sds-text-secondary">{record ? `فاکتور ${record.systemInvoiceNumber || 'بدون شماره'}` : accountText(item?.invoiceNumber,'قلم تاریخی')}</p>
          {item && <p className="text-sm">مانده بدهی: {accountMoney(item.remainingRials)}</p>}
          <div className="flex flex-wrap gap-2">{item && <ErpButton label="جزئیات بدهی" tone="neutral" onClick={() => onItem(item.id)} />}
            {originalReceipt && <ErpButton label="دریافت چک مرجع" tone="neutral" onClick={() => setSelected(originalReceipt.id)} />}
            <ErpButton label="سند تخصیص" tone="neutral" disabled={evidenceLoading} onClick={() => onEvidence(share.allocation.ledgerVoucherId)} /></div>
        </ErpCard>;
      })}
    </div>
  </div></ErpCard>;
}
