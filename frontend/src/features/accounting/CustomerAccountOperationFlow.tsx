'use client';

import { accountText } from './customerDisplay';
import { useEffect, useRef, useState } from 'react';
import {useUnarchivedDraftGuard} from '@/lib/useUnarchivedDraftGuard';
import { ErpButton, ErpCheckbox, ErpDisclosure, ErpField, ErpInlineState, ErpInput, ErpPersianDateField, ErpSearchableSelect, ErpSegmentedControl, ErpSheet, ErpSummaryGrid, ErpTextarea } from '@/components/erp';
import { accountingAPI } from '@/lib/api';
import { accountingFailureMessage, dateFa } from './accountingUi';
import { accountMoney, accountOperationLabels, accountStatusLabels, allocatableChequeReceipts, editableRials, receiptIsCheck, isChequeOperation, scopedChequeOperation, singleChequeReceipt, replaceableReceiptRials, freeReceiptRials, refundableReceiptRials, type AccountOperationKind, type CustomerAccount } from './customerAccountModel';
import { receiptPartAccounts, replacementPlan, chequeOutcomePayload, previewRials, bankReceiptOptions, bankReceiptPayload, chequeReceiptAccountOptions, chequeReceiptPayload, emptyChequeReceipt, newOpeningLine, newReceiptPart, openingLinesPayload, receiptPartsPayload, rialsInput, type OpeningLineDraft, type ReceiptPartDraft } from './customerFinanceDraft';
import CustomerReceiptPartsFields, { CustomerFeeFields, type CustomerFinanceContext } from './CustomerReceiptPartsFields';
import CustomerOpeningFields from './CustomerOpeningFields';
import CustomerChequeReceiptFields from './CustomerChequeReceiptFields';

import { chequeNonpaymentPreview, reversalPermissionBlocker, requiredConsumptionReversal, eligibleCheckReceipt, cancellationBlocker, cancellationPreview, operationBlocker } from './customerReceiptCancellation';
import { availableCustomerCredit, transferPreview, outgoingTransfers } from './customerTransfer';
import type { CustomerAccountRow } from './customerAccountModel';
import { accountBalanceLabel } from './customerAccountModel';

type ShareDraft = Record<string, Record<string, string>>;
function updateShare(current: ShareDraft, part: string, id: string, value: string): ShareDraft {
  return { ...current, [part]: { ...current[part], [id]: value } };
}

import type { InvoiceRelease } from './customerAssigned';

export default function CustomerAccountOperationFlow({ accountId, account, kind, allocationId, invoiceRelease, initialReceiptId, initialRefundSource, onClose, onSaved }: {
  accountId: string; account: CustomerAccount; kind: Exclude<AccountOperationKind, 'ALLOCATION'>; allocationId?: string; invoiceRelease?: InvoiceRelease; initialReceiptId?: string; initialRefundSource?: string; onClose: () => void; onSaved: (receiptIds?: string[]) => Promise<void>;
}) {
  const [context, setContext] = useState<CustomerFinanceContext>();
  const [contextError, setContextError] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(0);
  const [value, setValue] = useState(invoiceRelease ? editableRials(invoiceRelease.amount) : kind === 'SET_BALANCE' ? editableRials(account.netBalanceRials) : '');
  const [date, setDate] = useState(new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(new Date()));
  const [periodId, setPeriodId] = useState('');
  const [ruleId, setRuleId] = useState('');
  const [counterId, setCounterId] = useState('');
  const [bankId, setBankId] = useState('');
  const [selectedMethod, setReceiptMethod] = useState<'BANK' | 'CHEQUE' | 'MIXED'>();
  const [chequeDraft, setChequeDraft] = useState(emptyChequeReceipt);
  const [financialId, setFinancialId] = useState('');
  const [source, setSource] = useState(initialRefundSource ?? (initialReceiptId ? 'receipt:' + initialReceiptId : ''));
  const [debtAmounts, setDebtAmounts] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [replacementId, setReplacementId] = useState('');
  const [reference, setReference] = useState(invoiceRelease?.allocationId ?? '');
  const [allocateAfterSave, setAllocateAfterSave] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [parts, setParts] = useState<ReceiptPartDraft[]>([newReceiptPart('first')]);
  const [opening, setOpening] = useState<CustomerAccount>();
  const [openingLines, setOpeningLines] = useState<OpeningLineDraft[]>([]);
  const [identityConfirmed, setIdentityConfirmed] = useState(false);
  const [totalConfirmed, setTotalConfirmed] = useState(false);
  const [shares, setShares] = useState<ShareDraft>({});
  const [reversals, setReversals] = useState<ShareDraft>({});
  const [fee, setFee] = useState('');
  const [feeLedgerId, setFeeLedgerId] = useState('');
  const [unpaid, setUnpaid] = useState('');
  const [collectionId, setCollectionId] = useState('');
  const [usageConfirmed, setUsageConfirmed] = useState(false);
  const [lineKey, setLineKey] = useState('');
  const [contractId, setContractId] = useState('');
  const [recordId, setRecordId] = useState('');
  const [supplierId, setSupplierId] = useState('');
  const [supplierItems, setSupplierItems] = useState<CustomerFinanceContext['supplierOpenItems']>();
  const [supplierError, setSupplierError] = useState<string>();
  const [supplierRetry, setSupplierRetry] = useState(0);
  const supplierItemsPending = kind === 'CHECK_ENDORSE' && Boolean(supplierId) && !supplierItems;
  const [refundShares, setRefundShares] = useState<ShareDraft>({});
  const request = useRef<{ fingerprint: string; key: string; occurredAt: string }>();
  const inFlight = useRef(false);
  const groupedSharesOpen = context?.sourceShareWrites?.status === 'AVAILABLE';
  const isCheckBank = kind === 'CHECK_DEPOSIT' || kind === 'CHECK_SETTLE';
  const isReplacement = kind === 'CHECK_REPLACE';
  const chequeOperation = isChequeOperation(kind);
  const isChequeAllocation = kind === 'ALLOCATE_CHEQUE';
  const sourceSharesUnavailable = scopedChequeOperation(kind, context?.chequeLifecycleWrites, account.receipts)
    ? undefined : operationBlocker(kind, context ?? {});
  useUnarchivedDraftGuard('customer-account-operation', !sourceSharesUnavailable);
  const transfer = kind === 'TRANSFER';
  const [customerRequest, setCustomerRequest] = useState('');
  const [search, setSearch] = useState('');
  const [destinationId, setDestinationId] = useState('');
  const [customers, setCustomers] = useState<CustomerAccountRow[]>([]);
  const [searchError, setSearchError] = useState(false);
  const destination = customers.find(row => row.id === destinationId);
  useEffect(() => {
    if (!transfer) return;
    let active = true;
    const timer = setTimeout(async () => {
      try {
        const response = await accountingAPI.getCustomerWorkspaceAccounts({ search: search.trim() });
        if (active) setCustomers(response.data.data.items.filter((row: CustomerAccountRow) =>
          !row.historical && row.customerId !== account.customerId));
      } catch { if (active) setSearchError(true); }
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [transfer, search, account.customerId]);
  const reverseTransfer = kind === 'REVERSE_TRANSFER';
  const transfers = reverseTransfer ? outgoingTransfers(account.activityItems) : [];
  const selectedTransfer = transfers.find(row => row.ledgerVoucherId === source);
  const reverseRefund = kind === 'REVERSE_REFUND';
  const refunds = account.refunds.filter(row => !row.legacyRefundId && !row.reversalVoucherId);
  const selectedRefund = reverseRefund ? refunds.find(row => row.id === source) : undefined;
  const isResolution = kind === 'RESOLVE_RECEIPT';
  const isTreasury = chequeOperation || ['RECEIPT', 'ALLOCATE_CHEQUE', 'REVERSE_ALLOCATION', 'CORRECT_RECEIPT', 'CANCEL_RECEIPT', 'RESOLVE_RECEIPT'].includes(kind);
  const isCorrection = kind === 'CORRECT_RECEIPT' || kind === 'CANCEL_RECEIPT';
  const receiptMethod = selectedMethod ?? (groupedSharesOpen ? 'MIXED' : 'BANK');
  const isMixedReceipt = kind === 'RECEIPT' && receiptMethod === 'MIXED';
  const isBankReceipt = kind === 'RECEIPT' && receiptMethod === 'BANK';
  const isChequeReceipt = kind === 'RECEIPT' && receiptMethod === 'CHEQUE';
  const chequeUnavailable = isChequeReceipt && context?.chequeReceiptWrites?.status !== 'AVAILABLE';
  const chequeCandidates = account.chequeReceiptCandidates ?? [];
  const existingCheque = isChequeReceipt && chequeDraft.mode === 'EXISTING';
  const selectedCheque = existingCheque ? chequeCandidates.find(row => row.id === chequeDraft.checkId) : undefined;
  const operationDate = selectedCheque?.receivedAt ?? date;
  const chequeOptions = context && chequeReceiptAccountOptions(context, operationDate, ruleId);
  const validChequeSelection = !chequeUnavailable && (!existingCheque || Boolean(selectedCheque))
    && chequeOptions?.financialAccounts.some(row => row.id === financialId)
    && chequeOptions?.ledgerAccounts.some(row => row.id === chequeDraft.assetLedgerId);
  const isCash = kind === 'REFUND' || isCheckBank;
  const bankOptions = bankReceiptOptions(context, date, ruleId);
  const validBankSelection = bankOptions.financialAccounts.some(row => row.id === financialId)
    && bankOptions.ledgerAccounts.some(row => row.id === bankId);
  const invalidPartAccount = (isResolution || isMixedReceipt)
    && parts.some(part => !receiptPartAccounts(context, part, date).some(row => row.id === part.financialId));
  const hasAmount = !!invoiceRelease || !isReplacement && !reverseTransfer && !reverseRefund && !isMixedReceipt && !['ALLOCATE_CHEQUE', 'REVERSE_ALLOCATION', 'CANCEL_RECEIPT', 'CHECK_DEPOSIT', 'ATTRIBUTION', 'RESOLVE_RECEIPT', 'CHECK_ENDORSE', 'CHECK_RECIPIENT_RETURN'].includes(kind);
  const isBalance = kind === 'OPENING' || kind === 'SET_BALANCE';
  const debts = account.openItems.filter(row => row.kind === 'RECEIVABLE');
  const receiptSources = isChequeAllocation ? allocatableChequeReceipts(account) : account.receipts.filter(row => {
    if (kind === 'CANCEL_RECEIPT') return !cancellationBlocker(row, account.treasuryChecks);
    if (transfer || kind === 'REFUND') return BigInt(refundableReceiptRials(row)) > BigInt(0);
    if (chequeOperation) return (groupedSharesOpen || singleChequeReceipt(row)) && eligibleCheckReceipt(kind, row, account.treasuryChecks);
    const effective = BigInt(row.effectiveAmountRials ?? row.amountRials);
    if (isResolution) return !row.checkInstrumentId && !row.sourceParentId && effective > BigInt(0);
    if (isCorrection) return !receiptIsCheck(row) && effective > BigInt(0);
    return BigInt(freeReceiptRials(row)) > BigInt(0);
  });
  const creditSources = account.openItems.filter(row => row.kind === 'CREDIT' && BigInt(availableCustomerCredit(row, transfer)) > BigInt(0));
  const receipt = receiptSources.find(row => source === `receipt:${row.id}`);
  const transferCredit = creditSources.find(row => source === `credit:${row.id}`);
  const transferSummary = transfer && transferPreview(value, receipt ? refundableReceiptRials(receipt)
    : transferCredit ? availableCustomerCredit(transferCredit, true) : undefined);
  const transferBlocked = (reverseTransfer && !selectedTransfer) || transfer && (!transferSummary || !destination || !customerRequest.trim());
  const preview = kind === 'CANCEL_RECEIPT' && receipt ? cancellationPreview(receipt, account.netBalanceRials) : undefined;
  const check = account.treasuryChecks.find(row => row.id === (receipt?.checkInstrumentId ?? receipt?.source?.id));
  const replacementSources = isReplacement ? account.receipts.filter(row => row.id !== receipt?.id
    && row.postedVoucherId && replaceableReceiptRials(row) > BigInt(0)
    && (!receiptIsCheck(row) || account.treasuryChecks.some(instrument => instrument.id === row.checkInstrumentId
      && ['RECEIVED', 'DEPOSITED', 'CLEARED', 'PARTIAL_SETTLED'].includes(instrument.status)))) : [];
  const replacement = isReplacement && check ? replacementPlan(check, debtAmounts) : undefined;
  const invalidSources = new Set(Object.entries<string>(isReplacement ? debtAmounts : {}).flatMap(([id, raw]) => {
    if (!raw.trim()) return [];
    const amount = previewRials(raw);
    const row = replacementSources.find(source => source.id === id);
    return !row || !amount || amount < BigInt(0) || amount > replaceableReceiptRials(row) ? [id] : [];
  }));
  const replacementBlocked = isReplacement && (!replacement || invalidSources.size > 0);
  const entered = previewRials(value, isBalance);
  const invalidRelease = invoiceRelease && (entered === null || entered <= BigInt(0) || entered > BigInt(invoiceRelease.amount));
  const unpaidAmount = previewRials(unpaid);
  const feeAmount = previewRials(fee || '0');
  const nonpayment = kind === 'CHECK_SETTLE' && receipt && unpaidAmount !== null
    ? chequeNonpaymentPreview(receipt, unpaidAmount) : undefined;
  const nextAmount = kind === 'CORRECT_RECEIPT' ? entered?.toString() : undefined;
  const requiredReversal = receipt && nextAmount !== undefined ? requiredConsumptionReversal(receipt, nextAmount) : undefined;
  const reversalDenied = reversalPermissionBlocker(kind, account.capabilities.canReverseSettlement,
    isResolution ? receipt?.allocatedRials : requiredReversal);
  const selectedRule = context?.rules.find(row => row.id === ruleId);
  useEffect(() => {
    let current = true;
    setContextError(undefined);
    accountingAPI.getCustomerWorkspaceContext(accountId, { operation: kind }).then(response => { if (current) setContext(response.data.data); })
      .catch(reason => { if (current) setContextError(accountingFailureMessage(reason, 'اطلاعات ثبت مالی بارگیری نشد.')); });
    return () => { current = false; };
  }, [accountId, kind, retry]);
  useEffect(() => {
    if (kind !== 'CHECK_ENDORSE' || !supplierId) return;
    let current = true;
    setSupplierError(undefined);
    accountingAPI.getCustomerWorkspaceContext(accountId, { operation: kind, supplierPartyId: supplierId })
      .then(response => { if (current) setSupplierItems(response.data.data.supplierOpenItems ?? []); })
      .catch(failure => { if (current) setSupplierError(accountingFailureMessage(failure, 'بدهی‌های تأمین‌کننده بارگیری نشد.')); });
    return () => { current = false; };
  }, [accountId, kind, supplierId, supplierRetry]);
  useEffect(() => {
    if (!context) return;
    const at = new Date(operationDate);
    const period = context.periods.find(row => new Date(row.startsAt) <= at && new Date(row.endsAt) >= at);
    setPeriodId(period?.id || '');
    const rule = context.rules.find(row => new Date(row.effectiveFrom) <= at && (!row.effectiveTo || new Date(row.effectiveTo) >= at));
    setRuleId(rule?.id || ''); setBankId(rule?.bankClearingAccountId || '');
  }, [context, operationDate]);
  useEffect(() => {
    if (kind !== 'OPENING') return;
    let current = true;
    setOpening(undefined); setIdentityConfirmed(false); setTotalConfirmed(false);
    if (!date || !Number.isFinite(new Date(date).getTime())) return;
    accountingAPI.getCustomerWorkspace(accountId, { openingBasisAt: new Date(date).toISOString() }).then(response => {
      if (!current) return;
      const snapshot: CustomerAccount = response.data.data;
      setOpening(snapshot);
      setOpeningLines(snapshot.openingSources?.length ? snapshot.openingSources.map(row => ({ ...newOpeningLine(row.id), kind: row.kind, amount: editableRials(row.amountRials), existingSourceIds: [row.id] })) : [newOpeningLine('unattributed')]);
    }).catch(reason => { if (current) setError(accountingFailureMessage(reason, 'تطبیق افتتاحیه بارگیری نشد.')); });
    return () => { current = false; };
  }, [accountId, kind, date, retry]);
  useEffect(() => { setConfirmed(false); }, [account, destinationId, customerRequest, receiptMethod, chequeDraft, debtAmounts, value, date, periodId, ruleId, counterId, bankId, financialId, source, reason, reference, replacementId, parts, openingLines, shares, reversals, unpaid, fee, feeLedgerId, collectionId, identityConfirmed, totalConfirmed, usageConfirmed, lineKey, contractId, recordId, supplierId, refundShares]);
  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (invalidPartAccount || invalidRelease || replacementBlocked || transferBlocked || (reverseRefund && !selectedRefund) || (isMixedReceipt && context?.sourceShareWrites?.status !== 'AVAILABLE') || supplierItemsPending || chequeUnavailable || inFlight.current || sourceSharesUnavailable || !!reversalDenied || (kind === 'CANCEL_RECEIPT' && !preview)) return;
    setError(undefined);
    let payload;
    try {
    const componentPayload = isResolution || isMixedReceipt ? receiptPartsPayload(parts, isResolution) : undefined;
    const bankReceipt = isBankReceipt ? bankReceiptPayload(bankOptions, value, financialId, bankId) : undefined;
    const chequeReceipt = isChequeReceipt ? chequeReceiptPayload(chequeDraft, chequeCandidates, date, value) : undefined;
    const outcome = kind === 'CHECK_SETTLE' ? chequeOutcomePayload(value, unpaid, fee, feeLedgerId) : undefined;
    const normalized = replacement?.amountRials ?? outcome?.amountRials ?? chequeReceipt?.amountRials ?? bankReceipt?.amountRials ?? (componentPayload ? componentPayload.reduce((sum, row) => sum + BigInt(row.amountRials), BigInt(0)).toString() : hasAmount ? rialsInput(value, isBalance) : '0');
    const chequeAllocations = isChequeAllocation ? debts.filter(row => debtAmounts[row.id]?.trim())
      .map(row => ({ openItemId: row.id, amountRials: rialsInput(debtAmounts[row.id]) })) : [];
    if (isChequeAllocation && (!receipt || !receiptSources.some(row => row.id === receipt.id) || !chequeAllocations.length
      || chequeAllocations.some(row => BigInt(row.amountRials) <= BigInt(0)
        || BigInt(row.amountRials) > BigInt(debts.find(debt => debt.id === row.openItemId)!.remainingRials))
      || chequeAllocations.reduce((sum, row) => sum + BigInt(row.amountRials), BigInt(0)) > BigInt(freeReceiptRials(receipt)))) {
      throw new Error('مبلغ تخصیص برای بدهی‌ها و مانده دریافت معتبر باشد.');
    }
    payload = { ...(replacement ? { replacements: replacement.replacements, disposition: replacement.disposition } : {}),
      ...(selectedTransfer ? { transferVoucherId: selectedTransfer.ledgerVoucherId, managerApproved: confirmed } : {}),
      ...(transfer ? { customerRequest, destinationId, managerApproved: confirmed } : {}),
      kind: invoiceRelease ? 'RELEASE_INVOICE' : isChequeAllocation ? 'ALLOCATION' : kind, refundId: selectedRefund?.id, amountRials: selectedTransfer?.originalRials ?? selectedRefund?.amountRials ?? normalized, periodId, postingRuleId: ruleId, counterAccountId: counterId || undefined,
      ...(isBankReceipt && replacementId.trim() ? { replacesCancellationVoucherId: replacementId.trim() } : {}),
      bankLedgerId: isChequeReceipt || isMixedReceipt ? undefined : bankReceipt?.bankLedgerId ?? (bankId || undefined), financialAccountId: bankReceipt?.financialAccountId ?? (financialId || undefined),
      receiptId: source.startsWith('receipt:') ? source.slice(8) : undefined, creditItemId: source.startsWith('credit:') ? source.slice(7) : undefined,
      allocationId, occurredAt: chequeReceipt?.occurredAt ?? new Date(date).toISOString(), cheque: chequeReceipt?.cheque, reason, reference, confirmed, allocations: invoiceRelease ? [{ openItemId: invoiceRelease.openItemId, amountRials: normalized }] : isChequeAllocation ? chequeAllocations : kind === 'CHECK_ENDORSE' ? Object.entries(shares.supplier || {}).filter(([, amount]) => amount.trim()).map(([openItemId, amount]) => ({ openItemId, amountRials: rialsInput(amount) })) : [], supplierPartyId: supplierId || undefined,
      expectedBalanceRials: kind === 'SET_BALANCE' ? account.netBalanceRials : undefined, parts: componentPayload,
      expectedAmountRials: isCorrection || isResolution ? receipt?.effectiveAmountRials ?? receipt?.amountRials : undefined,
      allocationVersion: kind === 'CHECK_SETTLE' ? account.allocationVersion : undefined,
      expectedSequence: chequeOperation ? check?.events?.[0]?.sequence : undefined, collectionLedgerId: collectionId || undefined,
      resolvedShares: isResolution ? parts.map(part => ({ partKey: part.key, allocations: Object.entries(shares[part.key] || {}).filter(([, amount]) => amount.trim()).map(([openItemId, amount]) => ({ openItemId, amountRials: rialsInput(amount) })),
        refunds: Object.entries(refundShares[part.key] || {}).filter(([, amount]) => amount.trim()).map(([refundId, amount]) => ({ refundId, amountRials: rialsInput(amount) })) })) : undefined,
      ...outcome,
      reversals: preview ? preview.reversals : isCorrection ? Object.entries(reversals).map(([allocationId, amounts]) => ({ allocationId, lines: Object.entries(amounts).filter(([, value]) => value.trim()).map(([openItemId, value]) => ({ openItemId, amountRials: rialsInput(value) })) })).filter(row => row.lines.length) : undefined,
      openingReview: kind === 'OPENING' && opening ? { expectedSnapshotHash: opening.openingSnapshotHash, identityConfirmed, totalConfirmed, lines: openingLinesPayload(openingLines, opening, value) } : undefined,
      usageConfirmed: kind === 'ATTRIBUTION' && usageConfirmed && account.pendingOpeningLines?.includes(lineKey),
      lineKey, contractId: contractId || undefined, financialRecordId: recordId || undefined, expectedSnapshotHash: account.openingSnapshotHash,
      attributionSequence: account.openingAttributions?.find(row => row.lineKey === lineKey)?.sequence ?? 0 };
    if (requiredReversal !== undefined && payload.reversals?.flatMap(row => row.lines).reduce((sum, line) => sum + BigInt(line.amountRials), BigInt(0)) !== BigInt(requiredReversal))
      throw new Error('جمع برگشت مصرف باید دقیقاً برابر مبلغ نامعتبر باشد.');
    if (kind === 'OPENING' && !payload.openingReview) throw new Error('تطبیق افتتاحیه را بارگیری کنید.');
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'اطلاعات معتبر نیست.'); return; }
    const fingerprint = JSON.stringify(payload);
    if (request.current?.fingerprint !== fingerprint) {
      const now = new Date();
      const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tehran' }).format(now);
      request.current = { fingerprint, key: crypto.randomUUID(),
        occurredAt: (invoiceRelease || isChequeAllocation) && date === today ? now.toISOString() : payload.occurredAt };
    }
    payload.occurredAt = request.current.occurredAt;
    inFlight.current = true; setPending(true);
    try {
      let savedIds: string[] | undefined;
      if (kind === 'ATTRIBUTION') await accountingAPI.attributeCustomerOpening(accountId, { ...payload, expectedSequence: payload.attributionSequence, idempotencyKey: request.current.key });
      else if (isTreasury) {
        const response = await accountingAPI.recordCustomerWorkspaceTreasury(accountId, { ...payload, idempotencyKey: request.current.key });
        if (kind === 'RECEIPT' && allocateAfterSave) {
          const result = response.data.data;
          const ids = isMixedReceipt ? result?.receiptIds : [result?.id];
          if (!Array.isArray(ids) || ids.length !== (isMixedReceipt ? parts.length : 1)
            || ids.some(id => typeof id !== 'string' || !id) || new Set(ids).size !== ids.length) {
            setError('شناسه‌های دریافت تأیید نشد. برای بازیابی، همین درخواست را دوباره ارسال کنید.');
            return;
          }
          savedIds = ids;
        }
      }
      else await accountingAPI.recordCustomerAccountOperation(accountId, { ...payload, idempotencyKey: request.current.key });
      await onSaved(savedIds);
      onClose();
    } catch (reason) { setError(accountingFailureMessage(reason, 'عملیات ثبت نشد؛ اطلاعات را بررسی کنید و دوباره تلاش کنید.')); }
    finally { inFlight.current = false; setPending(false); }
  }
  return <ErpSheet appearance="form" open onClose={onClose} title={invoiceRelease ? 'آزادسازی دریافت فاکتور' : accountOperationLabels[kind]} presentation="modal" size="wide" pending={pending}>
    <div className="mb-5"><strong>{account.displayName}</strong><span className="mt-1 block text-sm sds-text-secondary">مانده فعلی: {accountMoney(account.netBalanceRials)}</span></div>
    {contextError ? <ErpInlineState kind="error" title={contextError} action={{ label: 'تلاش دوباره', onClick: () => setRetry(value => value + 1) }} /> : !context ? <ErpInlineState kind="empty" title="در حال آماده‌سازی فرم…" /> : sourceSharesUnavailable ?
      <ErpInlineState kind="stale" title={sourceSharesUnavailable} /> : (!context.periods.length || !context.rules.length) && kind !== 'ATTRIBUTION' ?
      <div className="space-y-3">
        {!context.periods.length && <ErpInlineState kind="permission" title="دوره مالی بازی تعریف نشده است." guidance="تاریخ عملیات را با دوره‌های باز دفتر تطبیق دهید." action={{ label: 'بررسی دوره‌های مالی', href: '/dashboard/accounting/ledger?tab=settings' }} />}
        {!context.rules.length && <ErpInlineState kind="permission" title="قاعده ثبت حسابداری مشتری تعریف نشده است." guidance="برای همان دفتر، قاعدهٔ معتبر در تاریخ عملیات را بررسی کنید." action={{ label: 'تعریف قاعده مشتری', href: '/dashboard/accounting/ledger/customer-rules' }} />}
      </div> :
      <form data-erp-actions="dense" onSubmit={save} className="space-y-5"><fieldset disabled={pending} className="space-y-5">
        {reversalDenied && <ErpInlineState kind="permission" title={reversalDenied} />}
        {kind === 'CORRECT_RECEIPT' && <ErpInlineState kind="empty" title="برای تغییر بانک از تطبیق ابزار دریافت و برای چک جایگزین یا مشتری اشتباه از لغو و ثبت مجدد با مرجع سند قبلی استفاده کنید." />}
        {kind === 'RECEIPT' && <ErpSegmentedControl appearance="toolbar" mobileDensity="compact" value={receiptMethod}
          options={[{ value: 'BANK', label: 'واریز بانکی' }, { value: 'CHEQUE', label: 'چک' },
            ...(groupedSharesOpen ? [{ value: 'MIXED' as const, label: 'دریافت ترکیبی' }] : [])]}
          onChange={method => { setReceiptMethod(method); setFinancialId(''); setError(undefined); }} />}
        {chequeUnavailable && <ErpInlineState kind="stale" title="ثبت قطعی چک در حال حاضر در دسترس نیست." guidance="وضعیت ثبت چک را دوباره بررسی کنید. اگر همچنان بسته بود، از مسئول خزانه پیگیری کنید." action={{label:"بررسی وضعیت ثبت چک",onClick:()=>setRetry(value=>value+1),disabled:pending}} />}
        {!chequeUnavailable && <>
        {isChequeReceipt && chequeOptions && <CustomerChequeReceiptFields draft={chequeDraft} onChange={setChequeDraft}
          candidates={chequeCandidates} financialId={financialId} onFinancialChange={setFinancialId} options={chequeOptions} />}
        {isBankReceipt && Boolean(ruleId) && (!bankOptions.financialAccounts.length || !bankOptions.ledgerAccounts.length) && <ErpInlineState kind="stale" title="برای تاریخ دریافت، حساب بانکی ریالی و معین بانکی قابل ثبت لازم است." guidance="فعال بودن حساب و ارتباط معین آن با دفتر را بررسی کنید. سپس فهرست حساب‌ها را به‌روز کنید." action={{label:"بازخوانی حساب‌ها",onClick:()=>setRetry(value=>value+1),disabled:pending}} />}
        <div className="grid gap-4 md:grid-cols-2">
          {invoiceRelease && <strong>{invoiceRelease.label} · سهم دریافت {accountMoney(invoiceRelease.amount)}</strong>}
          {hasAmount && !existingCheque && <ErpField label={invoiceRelease ? 'مبلغ آزادسازی (ریال)' : kind === 'OPENING' ? 'مانده کل تأییدشده (ریال)' : kind === 'SET_BALANCE' ? 'مانده مطلوب (ریال)' : kind === 'CORRECT_RECEIPT' ? 'مبلغ صحیح دریافت (ریال)' : kind === 'CHECK_SETTLE' ? 'مبلغ وصول‌شده (ریال)' : isBankReceipt ? 'مبلغ واریز (ریال)' : isChequeReceipt ? 'مبلغ چک (ریال)' : 'مبلغ (ریال)'} required
            error={invalidRelease ? 'مبلغ باید مثبت و در حد سهم این دریافت باشد.' : transfer && source && value && !transferSummary && 'مبلغ باید مثبت و در حد اعتبار آزاد قابل انتقال باشد.'}
            hint={isBalance ? 'بدهکار مثبت، بستانکار منفی' : undefined}>
            <ErpInput numberFormat="persian-money" required value={value} onChange={event => { setValue(event.target.value); setConfirmed(false); }} /></ErpField>}
          {kind !== 'ATTRIBUTION' && !existingCheque && <ErpPersianDateField persianDigits label={kind === 'OPENING' ? 'تاریخ مبنای افتتاحیه' : isChequeReceipt ? 'تاریخ تحویل' : 'تاریخ عملیات'} value={date} onChange={setDate} valueFormat="iso-date" required disableFutureDates />}
          {(isCash || isBankReceipt) && <ErpField label={kind === 'REFUND' ? 'حساب پرداخت وجه' : isBankReceipt ? 'حساب بانکی دریافت' : 'حساب دریافت وجه'} required><ErpSearchableSelect value={financialId} onChange={event => setFinancialId(event.target.value)} required aria-label={isBankReceipt ? 'حساب بانکی دریافت' : 'حساب مالی'}>
            <option value="">انتخاب حساب</option>{(isBankReceipt || isCheckBank ? bankOptions.financialAccounts : context.financialAccounts.filter(row => row.currency === 'IRR')).map(row => <option key={row.id} value={row.id}>{row.titlePersian}</option>)}
          </ErpSearchableSelect></ErpField>}
          {reverseTransfer && <ErpField label="انتقال خروجی" required hint="کل مبلغ به منبع اولیه برمی‌گردد. اگر مقصد اعتبار را مصرف یا رزرو کرده باشد، برگشت انجام نمی‌شود.">
            <ErpSearchableSelect required aria-label="انتقال خروجی" value={source} onChange={event => setSource(event.target.value)}>
              <option value="">انتخاب انتقال</option>
              {transfers.map((row,index) => <option key={row.id} value={row.ledgerVoucherId}>ردیف {accountText(String(index+1))} · {accountText(row.description,'انتقال اعتبار')} · {dateFa(row.occurredAt ?? row.postedAt)} · {accountMoney(row.originalRials)}</option>)}
            </ErpSearchableSelect>
          </ErpField>}
          {reverseRefund && <ErpField label="استرداد ثبت‌شده" required hint="فقط برای پرداخت اشتباه یا وجه برگشتی با مدرک معتبر. کل استرداد انتخابی به همان منبع برمی‌گردد.">
            <ErpSearchableSelect required aria-label="استرداد ثبت‌شده" value={source} onChange={event => setSource(event.target.value)}>
              <option value="">انتخاب استرداد</option>{refunds.map((row,index) => <option key={row.id} value={row.id}>ردیف {accountText(String(index+1))} · {dateFa(row.occurredAt)} · {accountMoney(row.amountRials)}</option>)}
            </ErpSearchableSelect>
          </ErpField>}
          {(transfer || kind === 'REFUND' || isCorrection || chequeOperation || isResolution || isChequeAllocation) && <ErpField label={transfer ? 'منبع اعتبار آزاد' : kind === 'REFUND' ? 'منبع قابل استرداد' : 'دریافت مرتبط'} required><ErpSearchableSelect value={source} onChange={event => { setSource(event.target.value); setDebtAmounts({}); setReversals({}); setShares({}); setRefundShares({}); }} required aria-label="منبع وجه">
            <option value="">انتخاب منبع</option>{receiptSources.map(row => <option key={row.id} value={`receipt:${row.id}`}>{accountStatusLabels[row.componentKind ?? 'BANK'] || 'دریافت'} {account.treasuryChecks.find(item => item.id === row.checkInstrumentId)?.serialNumber} {dateFa(row.occurredAt)} · {accountMoney(transfer || kind === 'REFUND' ? refundableReceiptRials(row) : isChequeAllocation ? freeReceiptRials(row) : row.effectiveAmountRials ?? row.amountRials)}</option>)}
            {(transfer || kind === 'REFUND') && creditSources.map(row => <option key={row.id} value={`credit:${row.id}`}>{row.sourceKind === 'PROJECT_RETURN' ? 'مرجوعی پروژه · ' + dateFa(row.postedAt) : accountText(row.invoiceNumber,'بستانکاری')} · {accountMoney(availableCustomerCredit(row, transfer))}</option>)}
          </ErpSearchableSelect></ErpField>}
          {transfer && <>
            <ErpInlineState kind="empty" title="فقط اعتبار آزاد و بدون محدودیت قابل انتقال است. مبلغ اختصاص‌یافته، رزرو یا مصرف‌شده و سهم وصول‌نشدهٔ چک در فهرست نیست." />
            <ErpField label="جست‌وجوی مشتری مقصد" error={searchError && 'جست‌وجو انجام نشد. دوباره نام مشتری را وارد کنید.'}><ErpInput value={search} onChange={event => {
              setSearch(event.target.value); setDestinationId(''); setCustomers([]); setSearchError(false);
            }} /></ErpField>
            <ErpField label="مشتری مقصد" required>
              <ErpSearchableSelect required aria-label="مشتری مقصد" value={destinationId} onChange={event => setDestinationId(event.target.value)}>
                <option value="">انتخاب مشتری مقصد</option>
                {customers.map(row => <option key={row.id} value={row.id}>{row.displayName} · {accountMoney(row.netBalanceRials)}</option>)}
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="شرح درخواست مشتری مبدأ" required>
              <ErpTextarea required value={customerRequest} onChange={event => setCustomerRequest(event.target.value)} />
            </ErpField>
          </>}
          {!transfer && !reverseTransfer && !isTreasury && !['REFUND', 'REVERSE_REFUND', 'ATTRIBUTION'].includes(kind) && <ErpField label="حساب مقابل" required><ErpSearchableSelect value={counterId} onChange={event => setCounterId(event.target.value)} required aria-label="حساب مقابل">
            <option value="">انتخاب حساب</option>{context.accounts.filter(row => row.financialAccountRequirement !== 'REQUIRED').map(row => <option key={row.id} value={row.id}>{accountText(row.code)} · {row.titlePersian}</option>)}
          </ErpSearchableSelect></ErpField>}
        </div>
        {isChequeAllocation && receipt && <div className="space-y-4">
          <ErpSummaryGrid items={[{ label: 'مانده قابل تخصیص', value: accountMoney(freeReceiptRials(receipt)) }]} />
          {debts.length === 0 && <ErpInlineState kind="empty" title="بدهی بازی برای تخصیص وجود ندارد." />}
          <div className="grid gap-3 md:grid-cols-2">{debts.map(debt => <ErpField key={debt.id}
            label={accountText(debt.invoiceNumber || debt.description,'قلم بدهی')} hint={'مانده بدهی ' + accountMoney(debt.remainingRials)}>
            <ErpInput numberFormat="persian-money" value={debtAmounts[debt.id] ?? ''}
              onChange={event => { const amount = event.target.value; setDebtAmounts(current => ({ ...current, [debt.id]: amount })); }} placeholder="مبلغ تخصیص به ریال" />
          </ErpField>)}</div>
        </div>}
        {(isResolution || isMixedReceipt) && <CustomerReceiptPartsFields date={date} resolution={isResolution} context={context} parts={parts} onChange={setParts} />}
        {isResolution && receipt && <>
          <ErpInlineState kind="stale" title="ابزارها و سهم تمام مصرف‌ها و استردادهای قبلی را با مدرک تطبیق دهید؛ جمع حساب مشتری ثابت می‌ماند." />
          <ErpSummaryGrid items={[{ label: 'مبلغ مؤثر قدیمی', value: accountMoney(receipt.effectiveAmountRials ?? receipt.amountRials) }, { label: 'مصرف قبلی', value: accountMoney(receipt.allocatedRials) }, { label: 'استرداد قبلی', value: accountMoney(receipt.refundedRials) }]} />
          {parts.map((part, index) => <ErpDisclosure key={part.key} title={`سهم ابزار ${(index + 1).toLocaleString('fa-IR')}`}><div className="grid gap-3 md:grid-cols-2">
            {part.kind === 'CHECK' && <ErpField label="چک موجود بدون دریافت مرتبط"><ErpSearchableSelect aria-label={`چک موجود ابزار ${index + 1}`} value={part.existingCheckId || ''} onChange={event => {
              const existing = account.treasuryChecks.find(row => row.id === event.target.value);
              setParts(current => current.map(row => row.key === part.key ? { ...row, existingCheckId: event.target.value, existingCheckStatus: existing?.status, existingClearedRials: existing?.clearedRials, financialId: '', collectedLedgerId: '', ledgerId: '',
                ...(existing ? { serial: existing.serialNumber, sayad: existing.sayadId || '', bank: existing.bankName, due: existing.dueAt.slice(0, 10), amount: editableRials(existing.amountRials) } : {}) } : row));
            }}><option value="">ثبت ابزار از مدرک</option>{account.treasuryChecks.filter(row => !row.receipt && ['RECEIVED', 'DEPOSITED', 'CLEARED'].includes(row.status)).map(row => <option key={row.id} value={row.id}>{row.serialNumber} · {row.bankName} · {accountStatusLabels[row.status]}</option>)}</ErpSearchableSelect></ErpField>}
            {Array.from(new Set(receipt.allocations.filter(row => !row.reversedAt).flatMap(row => row.lines.map(line => line.openItemId)))).map(itemId => <ErpField key={itemId} label={account.activityItems.find(row => row.id === itemId)?.invoiceNumber || 'بدهی قبلی'}><ErpInput numberFormat="persian-money" value={shares[part.key]?.[itemId] || ''} onChange={event => { const next = event.target.value; setShares(current => updateShare(current, part.key, itemId, next)); }} placeholder="سهم مصرف قبلی به ریال" /></ErpField>)}
            {account.refunds.filter(row => row.refundOfId === receipt.id && !row.reversalVoucherId).map(refund => <ErpField key={refund.id} label={`استرداد ${dateFa(refund.occurredAt)}`} hint={accountMoney(refund.amountRials)}><ErpInput numberFormat="persian-money" value={refundShares[part.key]?.[refund.id] || ''} onChange={event => { const next = event.target.value; setRefundShares(current => updateShare(current, part.key, refund.id, next)); }} placeholder="سهم استرداد قبلی به ریال" /></ErpField>)}
          </div></ErpDisclosure>)}
        </>}
        {isReplacement && check && <>
          <ErpSummaryGrid items={[
            { label: 'اصل چک', value: accountMoney(check.amountRials) },
            { label: 'سررسید', value: dateFa(check.dueAt) },
            { label: 'جایگزینی قبلی', value: accountMoney(check.replacedRials ?? '0') },
          ]} />
          {!replacement && !invalidSources.size && Object.values(debtAmounts).some(amount => amount.trim()) &&
            <ErpInlineState kind="error" title="جمع مبالغ جایگزین از مانده چک بیشتر است." />}
          {!replacementSources.length && <ErpInlineState kind="empty" title="ابتدا وجه یا چک جایگزین را در ثبت دریافت وارد کنید." />}
          {replacementSources.map(row => {
            const instrument = account.treasuryChecks.find(item => item.id === row.checkInstrumentId);
            const title = instrument ? 'چک ' + instrument.serialNumber : accountStatusLabels[row.componentKind ?? 'BANK'] ?? 'دریافت';
            return <ErpField key={row.id} label={title + ' · ' + dateFa(row.occurredAt) + ' (ریال)'}
              error={invalidSources.has(row.id) && 'مبلغ این منبع باید مثبت و در حد مانده قابل جایگزینی باشد.'}
              hint={'قابل جایگزینی ' + accountMoney(replaceableReceiptRials(row).toString())}>
              <ErpInput numberFormat="persian-money" value={debtAmounts[row.id] ?? ''} onChange={event => {
                const amount = event.target.value;
                setDebtAmounts(current => ({ ...current, [row.id]: amount }));
              }} />
            </ErpField>;
          })}
          {replacement && !replacementBlocked && <ErpSummaryGrid items={[
            { label: 'جمع جایگزین', value: accountMoney(replacement.amountRials) },
            { label: 'مانده چک قبلی', value: accountMoney(replacement.remainingRials) },
            { label: 'تاریخ عملیات', value: dateFa(date) },
            { label: 'وضعیت اصل چک', value: replacement.disposition === 'SUPPLIER_PENDING'
              ? 'تا ثبت بازگشت از گیرنده نزد تأمین‌کننده می‌ماند' : replacement.disposition === 'HELD'
                ? 'نزد صندوق می‌ماند' : 'به مشتری عودت شد' },
          ]} />}
        </>}
        {kind === 'CHECK_ENDORSE' && <>
          <ErpField label="گیرنده چک" required><ErpSearchableSelect required aria-label="گیرنده چک" value={supplierId} onChange={event => {
            if (event.target.value === supplierId) return;
            setSupplierId(event.target.value); setSupplierItems(undefined); setSupplierError(undefined); setShares({});
          }}><option value="">انتخاب تأمین‌کننده</option>{context.suppliers?.map(row => <option key={row.id} value={row.id}>{row.displayName}</option>)}</ErpSearchableSelect></ErpField>
          {supplierError ? <ErpInlineState kind="error" title={supplierError} action={{ label: 'تلاش دوباره', onClick: () => setSupplierRetry(value => value + 1) }} />
            : supplierItemsPending && <ErpInlineState kind="empty" title="در حال بارگیری بدهی‌های تأمین‌کننده…" />}
          {supplierItems?.filter(row => row.supplierPartyId === supplierId).map(row => <ErpField key={row.id} label={`تخصیص به فاکتور ${accountText(row.invoiceNumber)} (ریال)`} hint={`مانده ${accountMoney(row.remainingRials)}`}><ErpInput numberFormat="persian-money" value={shares.supplier?.[row.id] || ''} onChange={event => { const next = event.target.value; setShares(current => updateShare(current, 'supplier', row.id, next)); }} /></ErpField>)}
          <ErpInlineState kind="empty" title="تمام مبلغ چک به گیرنده واگذار می‌شود؛ بخش تخصیص‌نیافته پیش‌پرداخت همان تأمین‌کننده است. تخصیص‌های مشتری حفظ می‌شوند." />
        </>}
        {kind === 'CHECK_RECIPIENT_RETURN' && <ErpInlineState kind="stale" title="بازگشت از گیرنده، حضانت چک و بدهی به گیرنده را برمی‌گرداند؛ عدم پرداخت بانک باید با مدرک مستقل ثبت شود." />}
        {kind === 'OPENING' && (opening ? <>
          <CustomerOpeningFields lines={openingLines} onChange={setOpeningLines} account={opening} />
          {entered !== null && <ErpSummaryGrid items={[{ label: 'مانده کل', value: accountMoney(entered.toString()) }, { label: 'خالص انتقال جدید', value: accountMoney((entered - (opening.openingSources ?? []).reduce((sum, row) => sum + (row.kind === 'CREDIT' ? -BigInt(row.amountRials) : BigInt(row.amountRials)), BigInt(0))).toString()) }]} />}
          <ErpCheckbox checked={identityConfirmed} onChange={event => setIdentityConfirmed(event.target.checked)} label="هویت مشتری با منبع افتتاحیه تطبیق دارد." />
          <ErpCheckbox checked={totalConfirmed} onChange={event => setTotalConfirmed(event.target.checked)} label="مانده کل و شمول ریز اقلام با مدرک معتبر تأیید شده‌اند." />
        </> : <ErpInlineState kind="empty" title="در حال بارگیری تطبیق افتتاحیه…" action={{ label: 'تلاش دوباره', onClick: () => setRetry(value => value + 1) }} />)}
        {kind === 'SET_BALANCE' && entered !== null && <ErpSummaryGrid items={[
          { label: 'مانده مطلوب', value: accountMoney(entered.toString()) },
          { label: 'اثر سند اصلاحی', value: accountMoney((entered - BigInt(account.netBalanceRials)).toString()) },
        ]} />}
        {kind === 'REFUND' && account.openItems.some(item => item.kind === 'CREDIT' && item.refundableRials !== undefined
          && BigInt(item.refundableRials) < BigInt(item.freeRials ?? item.remainingRials)) &&
          <ErpInlineState kind="stale" title="استرداد اعتبار برگشت از فروش فقط تا مبلغ وصول چک یا جایگزینی نقدی تأییدشده مجاز است." />}
        {kind === 'REFUND' && BigInt(account.receivableRials) > BigInt(0) && <ErpInlineState kind="stale" title={`این مشتری ${accountMoney(account.receivableRials)} مانده دریافتنی دارد؛ پیش از استرداد بررسی کنید.`} />}
        {(isCorrection || kind === 'CHECK_SETTLE') && receipt && <>
          <ErpSummaryGrid items={[{ label: 'مبلغ مؤثر', value: accountMoney(receipt.effectiveAmountRials ?? receipt.amountRials) }, { label: 'تخصیص فعال', value: accountMoney(receipt.allocatedRials) }, { label: 'استرداد قبلی', value: accountMoney(receipt.refundedRials) }]} />
          {requiredReversal !== undefined && <ErpSummaryGrid items={[{ label: 'مبلغ معتبر پس از ثبت', value: accountMoney(nextAmount!) }, { label: 'بدهی قابل بازگشت', value: accountMoney(requiredReversal) }]} />}
          {preview ? <>
            <ErpSummaryGrid items={[
              { label: 'کاهش اعتبار آزاد', value: accountMoney(freeReceiptRials(receipt)) },
              { label: 'مانده پس از لغو', value: accountBalanceLabel(preview.netAfter) + ' · ' + accountMoney(preview.netAfter) },
            ]} />
            {preview.reversals.flatMap(row => row.lines.map(line =>
              <p key={row.allocationId + ':' + line.openItemId}>بازگشت بدهی · {account.activityItems.find(item => item.id === line.openItemId)?.invoiceNumber || 'بدهی مستقل'} · {accountMoney(line.amountRials)}</p>))}
            <ErpInlineState kind="stale" title="سند اصلی باقی می‌ماند و سند برگشت صادر می‌شود. هیچ وجهی به مشتری پرداخت نمی‌شود." />
          </> : isCorrection && account.capabilities.canReverseSettlement && receipt.allocations.filter(row => !row.reversedAt && !row.lines.some(line => account.activityItems.some(item => item.id === line.openItemId && item.sourceKind === 'TRANSFER_OUT'))).map(allocation => <ErpDisclosure key={allocation.id} title={`برگشت مصرف · ${dateFa(allocation.createdAt)}`}><div className="grid gap-3 md:grid-cols-2">{allocation.lines.map(line => <ErpField key={line.openItemId} label={account.activityItems.find(item => item.id === line.openItemId)?.invoiceNumber || 'بدهی'} hint={`تخصیص فعلی: ${accountMoney(line.amountRials)}`}><ErpInput numberFormat="persian-money" value={reversals[allocation.id]?.[line.openItemId] || ''} onChange={event => { const next = event.target.value; setReversals(current => ({ ...current, [allocation.id]: { ...current[allocation.id], [line.openItemId]: next } })); }} placeholder="مبلغ مصرف نامعتبر برای برگشت (ریال)" /></ErpField>)}</div></ErpDisclosure>)}
        </>}
        {isCheckBank && check && <ErpInlineState kind="stale" title={`${check.bankName} · ${check.serialNumber} · ${accountStatusLabels[check.status] || 'وضعیت نامشخص'}؛ نتیجه فقط با مدرک بانک ثبت شود.`} />}
        {kind === 'CHECK_SETTLE' && <ErpField label="مبلغ پرداخت‌نشده (ریال)" required><ErpInput numberFormat="persian-money" required value={unpaid} onChange={event => { setUnpaid(event.target.value); }} /></ErpField>}
        {kind === 'CHECK_SETTLE' && <CustomerFeeFields context={context} fee={fee} feeLedgerId={feeLedgerId} label="معین هزینه وصول" onFee={setFee} onLedger={setFeeLedgerId} />}
        {kind === 'CHECK_DEPOSIT' && <ErpField label="معین اسناد در جریان وصول" required><ErpSearchableSelect required aria-label="معین اسناد در جریان وصول" value={collectionId} onChange={event => setCollectionId(event.target.value)}><option value="">انتخاب معین</option>{context.accounts.filter(row => row.statementRole === 'ASSET' && row.partyRequirement === 'REQUIRED' && row.financialAccountRequirement === 'FORBIDDEN').map(row => <option key={row.id} value={row.id}>{accountText(row.code)} · {row.titlePersian}</option>)}</ErpSearchableSelect></ErpField>}
        {kind === 'ATTRIBUTION' && <div className="grid gap-3 md:grid-cols-2">
          <ErpField label="قلم افتتاحیه" required><ErpSearchableSelect required aria-label="قلم افتتاحیه" value={lineKey} onChange={event => { setUsageConfirmed(false); setLineKey(event.target.value); }}><option value="">انتخاب قلم</option>{account.openingReview?.evidence.review.lines.map(line => <option key={line.key} value={line.key}>{line.reference}{account.pendingOpeningLines?.includes(line.key) ? ' · در انتظار بررسی مصرف' : ''}</option>)}</ErpSearchableSelect></ErpField>
          {account.pendingOpeningLines?.includes(lineKey) && <ErpCheckbox label="مصرف قبلی را با مدرک تطبیق دادم و مانده این قلم قابل استفاده است" checked={usageConfirmed} onChange={event => setUsageConfirmed(event.target.checked)} />}
          <ErpField label="قرارداد منطبق"><ErpSearchableSelect aria-label="قرارداد منطبق" value={contractId} onChange={event => { setContractId(event.target.value); setRecordId(''); }}><option value="">فاقد انتساب</option>{account.contracts.map(row => <option key={row.id} value={row.id}>{accountText(row.contractNumber)}</option>)}</ErpSearchableSelect></ErpField>
          <ErpField label="فاکتور منطبق"><ErpSearchableSelect aria-label="فاکتور منطبق" value={recordId} onChange={event => { setRecordId(event.target.value); setContractId(account.financialRecords.find(row => row.id === event.target.value)?.contractId || ''); }}><option value="">فاقد انتساب</option>{account.financialRecords.filter(row => !contractId || row.contractId === contractId).map(row => <option key={row.id} value={row.id}>{row.systemInvoiceNumber || 'بدون شماره'} · {accountMoney(row.amount, row.currency)}</option>)}</ErpSearchableSelect></ErpField>
          <ErpInlineState kind="empty" title="این ثبت فقط انتساب را اصلاح می‌کند؛ مانده و سند مالی ثابت می‌مانند." />
        </div>}
        {isBankReceipt && context.receiptCancellation?.status === 'AVAILABLE' && <ErpDisclosure title="جایگزینی دریافت لغوشده">
          <ErpField label="شناسه سند لغو" hint="برای اصلاح مشتری یا بانک، شناسه سند لغو را از سابقه دریافت قبلی وارد کنید. مبلغ باید برابر دریافت لغوشده باشد.">
            <ErpInput value={replacementId} onChange={event => setReplacementId(event.target.value)} />
          </ErpField>
        </ErpDisclosure>}
        <ErpField label="دلیل / شرح عملیات" required><ErpTextarea required minLength={8} value={reason} onChange={event => setReason(event.target.value)} /></ErpField>
        <ErpField label="مرجع مستندات" required><ErpInput required value={reference} onChange={event => setReference(event.target.value)} placeholder="شماره رسید، نامه یا مرجع مدرک" /></ErpField>
        {kind !== 'ATTRIBUTION' && <ErpDisclosure title="دوره و حساب‌های ثبت" expanded={!periodId || !ruleId || (isBankReceipt && !bankOptions.ledgerAccounts.some(row => row.id === bankId))}>
          <div className="grid gap-4 md:grid-cols-2"><ErpField label="دوره مالی" required><ErpSearchableSelect required value={periodId} onChange={event => setPeriodId(event.target.value)} aria-label="دوره مالی"><option value="">انتخاب دوره</option>{context.periods.map(row => <option key={row.id} value={row.id}>{row.fiscalYear.titlePersian} · {row.titlePersian}</option>)}</ErpSearchableSelect></ErpField>
            <ErpField label="قاعده ثبت مشتری" required><ErpSearchableSelect required value={ruleId} onChange={event => { setRuleId(event.target.value); setBankId(context.rules.find(row => row.id === event.target.value)?.bankClearingAccountId || ''); }} aria-label="قاعده ثبت مشتری"><option value="">انتخاب قاعده</option>{context.rules.map(row => <option key={row.id} value={row.id}>{row.code} · نسخه {row.version.toLocaleString('fa-IR')}</option>)}</ErpSearchableSelect></ErpField>
            {(isCash || isBankReceipt) && <ErpField label={isBankReceipt ? 'معین بانک' : 'حساب دفترکل بانک / صندوق'} required><ErpSearchableSelect value={bankId} onChange={event => setBankId(event.target.value)} required aria-label="حساب دفترکل بانک"><option value="">انتخاب حساب</option>{(isBankReceipt ? bankOptions.ledgerAccounts : context.accounts.filter(row => row.financialAccountRequirement !== 'FORBIDDEN')).map(row => <option key={row.id} value={row.id}>{accountText(row.code)} · {row.titlePersian}</option>)}</ErpSearchableSelect></ErpField>}
          </div>
        </ErpDisclosure>}
        {kind === 'RECEIPT' && <ErpCheckbox label="پس از ثبت به تخصیص همین دریافت بروم" checked={allocateAfterSave}
          onChange={event => setAllocateAfterSave(event.target.checked)} />}
        {hasAmount && !existingCheque && !isBalance && entered !== null && <ErpSummaryGrid items={[
          { label: kind === 'CHECK_SETTLE' ? 'وصول' : 'مبلغ ثبت', value: accountMoney(entered.toString()) },
          ...(kind === 'CHECK_SETTLE' && unpaidAmount !== null && feeAmount !== null ? [
            { label: 'عدم پرداخت', value: accountMoney(unpaidAmount.toString()) },
            { label: 'کارمزد شرکت', value: accountMoney(feeAmount.toString()) },
          ] : []),
          { label: 'تاریخ عملیات', value: dateFa(date) },
        ]} />}
        {nonpayment && unpaidAmount && unpaidAmount > BigInt(0) ? <ErpSummaryGrid items={[
          { label: 'کاهش اعتبار آزاد', value: accountMoney(nonpayment.free) },
          { label: 'کاهش پیش‌دریافت بدون رزرو', value: accountMoney(nonpayment.designated) },
          { label: 'کاهش رزرو فاکتورها', value: accountMoney(nonpayment.reserved) },
          { label: 'تعهد معوق جدید با حفظ تسویه‌های قبلی', value: accountMoney(nonpayment.overdue) },
        ]} /> : null}
        {selectedTransfer && <ErpSummaryGrid items={[
          { label: 'انتقال اصلی', value: accountText(selectedTransfer.description,'انتقال اعتبار') },
          { label: 'مبلغ برگشت به منبع اولیه', value: accountMoney(selectedTransfer.originalRials) },
          { label: 'مانده خالص مبدأ پس از برگشت', value: accountMoney((BigInt(account.netBalanceRials) - BigInt(selectedTransfer.originalRials)).toString()) },
        ]} />}
        {transferSummary && destination && <ErpSummaryGrid items={[
          { label: 'مبدأ', value: account.displayName }, { label: 'مقصد', value: destination.displayName },
          { label: 'مانده قابل انتقال منبع', value: accountMoney(transferSummary.remaining) },
          { label: 'مانده خالص مقصد پس از انتقال', value: accountMoney((BigInt(destination.netBalanceRials) - BigInt(transferSummary.amount)).toString()) },
        ]} />}
        <ErpCheckbox checked={confirmed} onChange={event => setConfirmed(event.target.checked)} label={reverseTransfer ? "به‌عنوان مدیر حسابداری برگشت کامل این انتقال را تأیید می‌کنم." : transfer ? "درخواست مشتری و مدرک را بررسی کردم و به‌عنوان مدیر حسابداری انتقال را تأیید می‌کنم." : "اطلاعات و اثر مالی را بررسی کردم؛ ثبت قطعی انجام شود."} />
        {error && <ErpInlineState kind="error" title={error} />}
        <div className="flex flex-wrap justify-end gap-3"><ErpButton label="انصراف" tone="neutral" onClick={onClose} disabled={pending} />
          <ErpButton type="submit" label={pending ? 'در حال ثبت…' : 'ثبت قطعی'} tone={kind === 'CANCEL_RECEIPT' || reverseTransfer || reverseRefund ? 'danger' : ['REFUND', 'REVERSE_ALLOCATION', 'CHECK_SETTLE'].includes(kind) ? 'warning' : 'primary'} disabled={invalidPartAccount || invalidRelease || replacementBlocked || transferBlocked || pending || supplierItemsPending || !confirmed || (reverseRefund && !selectedRefund) || !!reversalDenied || (kind === 'CANCEL_RECEIPT' && !preview) || (isBankReceipt && !validBankSelection) || (isChequeReceipt && !validChequeSelection) || (isChequeAllocation && (!receipt || !Object.values(debtAmounts).some(amount => amount.trim()))) || (kind !== 'ATTRIBUTION' && (!periodId || !selectedRule)) || (kind === 'OPENING' && (!opening || !identityConfirmed || !totalConfirmed))} /></div>
        </>}
      </fieldset></form>}
  </ErpSheet>;
}
