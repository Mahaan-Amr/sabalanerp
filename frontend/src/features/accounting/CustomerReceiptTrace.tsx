'use client';
import { accountText } from './customerDisplay';
import { receiptDestinations, receiptAdvances } from './receiptDestinations';
import { useState } from 'react';
import { ErpBadge, ErpButton, ErpCard, ErpEmptyState, ErpField, ErpSearchableSelect, ErpDisclosure } from '@/components/erp';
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
  const groups = receiptDestinations(receipt);
  const advances = receiptAdvances(account, receipt.id);
  const free = freeReceiptRials(receipt);
  const amount = receipt.effectiveAmountRials ?? receipt.amountRials;
  const cancelled = receipt.adjustments?.some(row => row.kind === 'CANCEL_RECEIPT');
  return <ErpCard className="p-4">
    <section aria-label="پیگیری دریافت" className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-[1_1_20rem]">
          <ErpField label="انتخاب دریافت">
            <ErpSearchableSelect value={receipt.id} onChange={event => setSelected(event.target.value)}>
              {account.receipts.map(row => <option key={row.id} value={row.id}>
                {accountStatusLabels[row.componentKind || 'BANK'] || 'دریافت'} · {accountMoney(row.effectiveAmountRials ?? row.amountRials)} · {dateFa(row.occurredAt).split(' ').pop()}{row.payerName && ' · ' + row.payerName}
              </option>)}
            </ErpSearchableSelect>
          </ErpField>
        </div>
        <ErpButton label="سند دریافت" tone="neutral" disabled={evidenceLoading} onClick={() => onEvidence(receipt.postedVoucherId)} />
        {account.capabilities.canManageTreasury && BigInt(free) > BigInt(0) && <ErpButton label="تخصیص اعتبار" onClick={() => onAllocate(receipt.id)} />}
      </div>
      <div key={receipt.id} className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-sm sm:hidden">
          <strong>{accountStatusLabels[receipt.componentKind || 'BANK'] || 'دریافت'}</strong>
          <span className="sds-text-secondary">{dateFa(receipt.occurredAt)}</span>
          {receipt.payerName && <span>پرداخت‌کننده · {receipt.payerName}</span>}
        </div>
        {cancelled && <ErpBadge tone="neutral">لغوشده</ErpBadge>}
        <dl className={styles.trace}>
          <div><dt>{amount === receipt.amountRials ? 'مبلغ دریافت' : 'مبلغ مؤثر دریافت'}</dt><dd>{accountMoney(amount)}</dd></div>
          <div><dt>تخصیص به بدهی‌ها</dt><dd>{accountMoney(receipt.allocatedRials)}</dd></div>
          {BigInt(receipt.refundedRials) > BigInt(0) && <div><dt>استرداد</dt><dd>{accountMoney(receipt.refundedRials)}</dd></div>}
          <div><dt>آزاد برای تخصیص</dt><dd className={styles.success}>{accountMoney(free)}</dd></div>
        </dl>
        {(groups.length > 0 || advances.length > 0) && <h3 className="text-sm font-bold">محل تخصیص دریافت</h3>}
        {advances.map(([id,value]) => <div key={id} className={styles.destination}>
          <strong>پیش‌دریافت قرارداد {accountText(account.contracts.find(row=>row.id===id)?.contractNumber,'تاریخی')}</strong>
          <strong>{accountMoney(value.toString())}</strong>
        </div>)}
        {groups.map(group => {
          const item = account.activityItems.find(row => row.id === group.id);
          const originalReceipt = item?.checkInstrumentId
            ? account.receipts.find(row => row.checkInstrumentId === item.checkInstrumentId) : undefined;
          const record = item ? recordForPostedItem(account, item) : undefined;
          const contract = account.contracts.find(row => row.id === item?.contractId);
          const invoice = record?.systemInvoiceNumber ? 'فاکتور ' + accountText(record.systemInvoiceNumber) : accountText(item?.invoiceNumber || item?.description, 'قلم تاریخی');
          const entries = group.entries.length > 1 ? group.entries.map(entry => <div key={entry.id} className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="sds-text-secondary">{dateFa(entry.date).split(' ').pop()}</span>
            <strong>{accountMoney(entry.amount.toString())}</strong>
            <ErpButton label="سند تخصیص" size="compact" tone="neutral" disabled={evidenceLoading} onClick={() => onEvidence(entry.voucher)} />
          </div>) : null;
          return <article className="space-y-2" key={group.id}>
            <div className={styles.destination}>
              <div><strong>{invoice}</strong>
                <p className="text-xs sds-text-secondary">{contract ? 'قرارداد ' + accountText(contract.contractNumber) : item?.contractId ? 'قرارداد تاریخی' : 'مستقل از قرارداد'}</p>
              </div>
              <div><span className="text-xs sds-text-secondary">مبلغ تخصیص‌یافته</span><strong className="block">{accountMoney(group.amount.toString())}</strong></div>
              {item && <div><span className="text-xs sds-text-secondary">ماندهٔ بدهی</span>
                <strong className="block">{BigInt(item.remainingRials) === BigInt(0) ? <ErpBadge tone="success">تسویه شده</ErpBadge> : accountMoney(item.remainingRials)}</strong></div>}
              <div className="flex flex-wrap gap-2">
                {item && <ErpButton label="جزئیات بدهی" size="compact" tone="neutral" onClick={() => onItem(item.id)} />}
                {originalReceipt && <ErpButton label="دریافت چک مرجع" tone="neutral" onClick={() => setSelected(originalReceipt.id)} />}
                {group.entries.length === 1 && <ErpButton label="سند تخصیص" size="compact" tone="neutral" disabled={evidenceLoading} onClick={()=>onEvidence(group.entries[0].voucher)} />}
              </div>
            </div>
            {entries && <ErpDisclosure density="compact" title={'ریز تخصیص‌ها · ' + entries.length.toLocaleString('fa-IR') + ' ثبت'}>
              <div className="space-y-2">{entries}</div>
            </ErpDisclosure>}
          </article>;
        })}
        {!groups.length && !advances.length && !cancelled && BigInt(receipt.allocatedRials) === BigInt(0) && BigInt(free) > BigInt(0) && <p className="text-xs sds-text-secondary">این دریافت تخصیص فعال ندارد.</p>}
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
      </div>
    </section>
  </ErpCard>;
}
