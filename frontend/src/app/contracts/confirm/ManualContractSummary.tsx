import { contractLifecycleLabel } from '@/features/sales/contractLifecyclePresentation';
import React from 'react';
import type { CustomerContractOutput } from '@sabalanerp/partner-sales-contracts';
import { formatPartnerMoney, formatPartnerMoneyTotal, subtractPartnerDecimal, multiplyPartnerDecimal, partnerPaymentMethodCopy, partnerProductTypeCopy } from '@/features/partner-sales/presentation';
import { ErpCard, ErpDisclosure, ErpFieldView } from '@/components/erp';
import { formatDisplayNumber, formatPriceWithRial, toFiniteNumber } from '@/lib/numberFormat';
import PersianCalendar from '@/lib/persian-calendar';
import { getContractProductNonServiceSubtotal } from '@/features/contract-creation/utils/contractProductPricing';
import { getBillableCuttingBreakdown } from '@/features/contract-creation/utils/mandatoryCuttingPricing';
import { getServiceRowSourceLabel, getServiceRowUnitLabel } from '@/features/contract-creation/utils/contractServiceRows';
import { normalizeProductFinishing } from '@/features/contract-creation/utils/finishingUtils';
import { buildContractPaymentPresentation } from '@/features/sales/contractPaymentPresentation';

type PublicContract = {
  contractStatus: string;
  commercialFlowVersion?: number;
  status: string;
  contract: {
    commercialFlowVersion?: number;
    contractNumber: string;
    titlePersian?: string;
    createdAt?: string;
    contractData: any;
    totalAmount: number | string | null;
    currency: string;
    customer: { firstName?: string; lastName?: string; companyName?: string; phoneNumber?: string };
    items: any[];
    deliveries: any[];
    payments: any[];
  };
};

const value = (input: unknown) => input === null || input === undefined || input === '' ? '—' : String(input);
const date = (input: unknown) => {
  if (!input) return '—';
  const text = String(input);
  if (/^1[34]\d{2}[/-]\d{1,2}[/-]\d{1,2}/.test(text)) return text.replace(/-/g, '/');
  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? text : PersianCalendar.toPersian(parsed);
};
const productType = (type?: string) => ({ longitudinal: 'طولی', stair: 'پله', slab: 'اسلب' })[type as 'longitudinal' | 'stair' | 'slab'] || '—';
const stairPart = (part?: string) => ({ tread: 'کف پله', riser: 'خیز پله', landing: 'پاگرد' })[part as 'tread' | 'riser' | 'landing'] || '—';
const status = (input: string) => ({ NOTE: 'یادداشت', DRAFT: 'پیش‌نویس', CUSTOMER_SIGNED: 'امضا شده', FINAL: 'قطعی', APPROVED: 'تایید شده', VERIFIED: 'تایید شده', PENDING: 'در انتظار تایید', PENDING_APPROVAL: 'در انتظار تایید', SIGNED: 'امضا شده', PRINTED: 'چاپ شده', CANCELLED: 'لغو شده', EXPIRED: 'منقضی شده' })[input as 'APPROVED'] || value(input);
const paymentStatus = (input: string | null) => input === 'WILL_BE_PAID' ? 'پرداخت خواهد شد' : value(input);
const unit = (input: string) => ({ meter: 'متر', squareMeter: 'متر مربع', ton: 'تن' })[input as 'meter'] || 'عدد';

export function buildManualContractSummary(data: PublicContract) {
  const contract = data.contract;
  const snapshot = contract.contractData || {};
  const relationalItems = Array.isArray(contract.items) ? contract.items : [];
  const savedProducts = Array.isArray(snapshot.products) ? snapshot.products : [];
  const products = savedProducts.length > 0 ? savedProducts.map((product: any) => {
    const current = relationalItems.find((item: any) => item.productRowId && item.productRowId === product.rowId);
    return current ? { ...product, quantity: current.quantity, totalPrice: current.totalPrice, product: current.product || product.product } : product;
  }) : relationalItems;
  const currency = snapshot.payment?.currency || contract.currency || 'تومان';
  const money = (amount: unknown) => formatPriceWithRial(toFiniteNumber(amount as number | string | null), currency);
  const productRows = products.map((product: any, index: number) => ({
    id: product.rowId || product.id || `product-${index}`,
    code: product.stoneCode || product.product?.code || '—',
    name: product.stoneName || product.product?.namePersian || product.product?.name || '—',
    type: stairPart(product.stairPartType) !== '—' ? `${productType(product.productType)} / ${stairPart(product.stairPartType)}` : productType(product.productType),
    dimensions: [
      product.length ? `طول: ${product.length}${product.lengthUnit || ''}` : null,
      product.width ? `عرض: ${product.width}${product.widthUnit || ''}` : null,
      product.thicknessCm ? `ضخامت: ${product.thicknessCm}cm` : null
    ].filter(Boolean).join(' | ') || '—',
    quantity: product.quantity,
    area: product.squareMeters,
    unitPrice: product.pricePerSquareMeter ?? product.pricePerMeter ?? product.unitPrice ?? product.price,
    total: getContractProductNonServiceSubtotal(product)
  }));
  const dependentServices: Array<{ id: string; product: string; category: string; name: string; amount: string; rate: string; cost: number }> = [];
  products.forEach((product: any, productIndex: number) => {
    const name = product.stoneName || product.product?.namePersian || `محصول ${productIndex + 1}`;
    (product.appliedSubServices || []).forEach((service: any, index: number) => dependentServices.push({
      id: `tool-${productIndex}-${index}`, product: name, category: 'ابزار/خدمات',
      name: service.subService?.namePersian || service.subService?.name || '—',
      amount: `${formatDisplayNumber(service.meter)} ${service.calculationBase === 'squareMeters' ? 'متر مربع' : 'متر'}`,
      rate: value(service.subService?.pricePerMeter), cost: toFiniteNumber(service.cost)
    }));
    getBillableCuttingBreakdown(product).forEach((cut, index) => dependentServices.push({
      id: `cut-${productIndex}-${index}`, product: name, category: 'برش',
      name: cut.type === 'cross' ? 'برش عرضی' : 'برش طولی',
      amount: `${formatDisplayNumber(cut.meters)} متر`, rate: value(cut.rate), cost: toFiniteNumber(cut.cost)
    }));
    if (product.finishingId && product.finishingCost) {
      const finishing = normalizeProductFinishing(product);
      dependentServices.push({ id: `finishing-${productIndex}`, product: name, category: 'فینیشینگ',
        name: product.finishingName || '—',
        amount: finishing?.amountLabel || `${formatDisplayNumber(product.finishingSquareMeters || product.squareMeters)} متر مربع`,
        rate: finishing?.rateLabel || value(product.finishingPricePerSquareMeter), cost: toFiniteNumber(product.finishingCost) });
    }
  });
  const serviceRows = Array.isArray(snapshot.serviceRows) ? snapshot.serviceRows : [];
  const independentServices = serviceRows.map((row: any, index: number) => ({
    id: row.id || `service-${index}`, category: getServiceRowSourceLabel(row.sourceType), name: row.title || '—',
    amount: `${formatDisplayNumber(row.quantity)} ${getServiceRowUnitLabel(row.unit)}`,
    rate: money(row.unitPrice), cost: toFiniteNumber(row.totalPrice)
  }));
  const snapshotDeliveries = Array.isArray(snapshot.deliveries) ? snapshot.deliveries : [];
  const savedDeliveries = Array.isArray(contract.deliveries) ? contract.deliveries : [];
  const deliveries = (savedDeliveries.length > 0 ? savedDeliveries : snapshotDeliveries).map((delivery: any, index: number) => {
    const prior = snapshotDeliveries[index] || {};
    const allocated = Array.isArray(delivery.products) ? delivery.products : [];
    return {
      id: delivery.id || `delivery-${index}`,
      deliveryDate: date(delivery.deliveryDate), deliveryAddress: value(delivery.deliveryAddress || snapshot.project?.address),
      projectManagerName: value(prior.projectManagerName), receiverName: value(prior.receiverName), notes: value(delivery.notes),
      products: allocated.map((entry: any) => {
        const product = products.find((candidate: any) => candidate.rowId && candidate.rowId === entry.productRowId) ||
          products.find((candidate: any) => candidate.productId === entry.productId);
        const service = serviceRows.find((candidate: any) => candidate.id === entry.serviceRowId);
        const savedEntry = (prior.products || []).find((candidate: any) =>
          (entry.productRowId && candidate.productRowId === entry.productRowId) ||
          (entry.serviceRowId && candidate.serviceRowId === entry.serviceRowId));
        const amount = entry.amount ?? entry.quantity;
        return `${service?.title || product?.stoneName || entry.product?.namePersian || entry.product?.name || 'محصول'} (${formatDisplayNumber(amount)} ${service ? getServiceRowUnitLabel(service.unit) : unit(entry.unit || savedEntry?.unit)})`;
      })
    };
  });
  const payments = buildContractPaymentPresentation({ payments: contract.payments, contractData: snapshot, currency }).rows;
  const productsTotal = productRows.reduce((sum: number, row: any) => sum + row.total, 0);
  const servicesTotal = [...dependentServices, ...independentServices].reduce((sum, row) => sum + row.cost, 0);
  const paymentTotal = payments.reduce((sum, payment) => sum + payment.amount, 0);
  const grandTotal = toFiniteNumber(contract.totalAmount) || Math.max(productsTotal + servicesTotal - toFiniteNumber(snapshot.discount?.amount), 0);
  return { contract, snapshot, currency, money, productRows, dependentServices, independentServices, deliveries, payments,
    productsTotal, servicesTotal, paymentTotal, grandTotal, remaining: grandTotal - paymentTotal };
}

export function buildPartnerManualContractSummary(output: CustomerContractOutput) {
  // Use only the frozen customer projection. Never read wholesale or current catalog rates.
  const money = (amount: unknown) => typeof amount === 'string' ? formatPartnerMoney(amount, output.totals.currency, 'IRT') : '—';
  const payments = output.customerPaymentPlan.installments.map(item => ({
    id: item.installmentId, methodLabel: partnerPaymentMethodCopy[item.method], amount: item.amount.amount,
    paymentDate: item.dueDate, handoverDate: item.check?.handoverDate, checkNumber: item.check?.number,
    checkOwnerName: item.check?.ownerName, status: 'WILL_BE_PAID',
  }));
  const negativePlanned = payments.reduce<string | null>((sum, item) => subtractPartnerDecimal(sum, item.amount), '0');
  const paymentTotal = subtractPartnerDecimal('0', negativePlanned);
  return {
    contract: { contractNumber: output.contractNumber, createdAt: output.contractDate,
      customer: { firstName: output.customer.displayName, lastName: '', companyName: '', phoneNumber: output.customer.phone } },
    snapshot: { contractDate: output.contractDate, discount: { amount: output.totals.discount } }, money,
    productRows: output.products.map(item => ({ id: item.productRowId, code: item.productCode ?? '—',
      name: item.description, type: partnerProductTypeCopy[item.productType ?? ''] ?? '—',
      dimensions: [item.lengthMeters ? `طول: ${item.lengthMeters} متر` : null,
        item.widthMeters ? `عرض: ${item.widthMeters} متر` : null].filter(Boolean).join(' | ') || '—',
      quantity: item.count ?? item.quantity, area: item.areaSquareMeters, unitPrice: item.retailUnitPrice, total: item.retailLineTotal ?? multiplyPartnerDecimal(item.quantity, item.retailUnitPrice),
    })),
    dependentServices: [], independentServices: [],
    deliveries: output.deliveries.map(item => ({ id: item.deliveryId, deliveryDate: date(item.date),
      deliveryAddress: item.destination, projectManagerName: item.projectManagerName ?? output.project?.managerName ?? '—',
      receiverName: item.receiverName ?? '—', notes: item.notes ?? '—',
      products: item.items.map(entry => `${output.products.find(product => product.productRowId === entry.productRowId)?.description ?? 'محصول'}: ${entry.quantity}`),
    })), payments, productsTotal: output.totals.net, servicesTotal: undefined, paymentTotal,
    grandTotal: output.totals.payable, remaining: subtractPartnerDecimal(output.totals.payable, paymentTotal),
  };
}

const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
  <ErpFieldView appearance="row" label={label} value={children} />
);
const Table = ({ headings, rows }: { headings: string[]; rows: React.ReactNode[][] }) => (
  rows.length === 0 ? <p className="sds-text-muted text-sm">—</p> : <>
    <div className="space-y-3 md:hidden">
      {rows.map((cells, index) => <ErpCard key={index} className="p-3">
        {cells.map((cell, column) => <Field key={headings[column]} label={headings[column]}>{cell}</Field>)}
      </ErpCard>)}
    </div>
    <div role="region" aria-label={headings.join('، ')} tabIndex={0} className="hidden overflow-x-auto md:block">
      <table className="w-full text-start text-sm">
        <thead><tr>{headings.map(heading => <th scope="col" key={heading} className="sds-text-secondary p-2 text-start">{heading}</th>)}</tr></thead>
        <tbody>{rows.map((cells, index) => <tr key={index} className="border-t border-[var(--sds-border-subtle)]">
          {cells.map((cell, column) => <td key={column} className="p-2">{cell}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
  </>
);

export default function ManualContractSummary({ data, customerOutput, decision }: { data?: PublicContract; customerOutput?: CustomerContractOutput; decision?: "PENDING" | "REJECTED" | "APPROVED" }) {
  if (!data && !customerOutput) return null;
  const summary = customerOutput ? buildPartnerManualContractSummary(customerOutput) : buildManualContractSummary(data!);
  const { contract, snapshot, money } = summary;
  const customerName = [contract.customer.firstName, contract.customer.lastName].filter(Boolean).join(' ') || contract.customer.companyName || 'مشتری';
  return <div className="space-y-3" dir="rtl">
    <ErpCard className="p-5 sm:p-6">
      <h2 className="mb-5 text-2xl font-bold text-primary">خلاصه قرارداد</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-4">
          <ErpCard className="space-y-2 p-4"><h3 className="mb-3 font-semibold text-secondary">اطلاعات قرارداد</h3>
            {data?.contract.titlePersian && <Field label="عنوان">{data.contract.titlePersian}</Field>}
            {customerOutput && <Field label="نسخه">{customerOutput.revision.toLocaleString("fa-IR")}</Field>}
            <Field label="شماره قرارداد">{contract.contractNumber}</Field>
            <Field label="تاریخ قرارداد">{date(snapshot.contractDate || contract.createdAt)}</Field>
            <Field label="وضعیت">{customerOutput ? status(customerOutput.status) : contractLifecycleLabel({ status: data!.contractStatus, commercialFlowVersion: data!.commercialFlowVersion ?? data!.contract.commercialFlowVersion })}</Field>
          </ErpCard>
          <ErpCard className="space-y-2 p-4"><h3 className="mb-3 font-semibold text-secondary">اطلاعات مشتری</h3>
            <Field label="نام">{customerName}</Field><Field label="شماره موبایل تایید">{value(contract.customer.phoneNumber)}</Field>
          </ErpCard>
        </div>
        <div className="space-y-4"><ErpCard className="space-y-2 p-4"><h3 className="mb-3 font-semibold text-secondary">جمع‌بندی مالی</h3>
          <Field label={customerOutput ? 'مبلغ پیش از تعدیل' : 'جمع محصولات'}>{money(summary.productsTotal)}</Field>
          {!customerOutput && <Field label="جمع خدمات">{money(summary.servicesTotal)}</Field>}
          {toFiniteNumber(snapshot.discount?.amount) > 0 && <Field label="تخفیف">{money(snapshot.discount.amount)}</Field>}
          <Field label={customerOutput ? 'جمع برنامه پرداخت' : 'جمع پرداختی'}>{money(summary.paymentTotal)}</Field>
          {customerOutput && <><Field label="مالیات">{money(customerOutput.totals.tax)}</Field>
            <Field label="هزینه‌های جانبی">{money(customerOutput.totals.charges)}</Field></>}
          <div className="border-t border-[var(--sds-border-default)] pt-2"><Field label="مبلغ نهایی قرارداد">{customerOutput
            ? formatPartnerMoneyTotal(customerOutput.totals.payable, customerOutput.totals.currency, 'IRT') : money(summary.grandTotal)}</Field></div>
          <Field label={customerOutput ? 'مبلغ خارج از برنامه پرداخت' : 'مانده پرداخت'}>{money(summary.remaining)}</Field>
        </ErpCard>
          <ErpCard className="p-4"><Field label="وضعیت تایید مشتری">{decision === 'REJECTED' ? 'رد شده' : status(decision === 'APPROVED' || customerOutput?.confirmation === 'VERIFIED' ? 'VERIFIED' : data?.status ?? 'PENDING')}</Field></ErpCard>
        </div>
      </div>
    </ErpCard>
    {customerOutput && <ErpCard className="space-y-2 p-4">
      <h3 className="font-semibold text-secondary">فروشنده و پروژه</h3>
      <Field label="فروشنده">{customerOutput.seller.displayName}</Field>
      <Field label="تلفن فروشنده">{customerOutput.seller.phone}</Field>
      <Field label="نشانی فروشنده">{customerOutput.seller.address}</Field>
      {customerOutput.project && <><Field label="پروژه">{customerOutput.project.title}</Field>
        <Field label="نشانی پروژه">{customerOutput.project.address ?? '—'}</Field></>}
      <p className="text-sm text-secondary">{customerOutput.legalText}</p>
    </ErpCard>}
    <ErpDisclosure className="sds-disclosure-motion" density="compact" expanded title={<> محصولات قرارداد ({summary.productRows.length})</>}>
      <Table headings={['کد', 'نام', 'نوع', 'ابعاد', 'تعداد', 'متراژ', 'نرخ', 'مبلغ کل']} rows={summary.productRows.map((row: any) => [row.code, row.name, row.type, row.dimensions, formatDisplayNumber(row.quantity), row.area === undefined ? '—' : formatDisplayNumber(row.area), money(row.unitPrice), money(row.total)])} />
    </ErpDisclosure>
    <ErpDisclosure className="sds-disclosure-motion" density="compact" title={<> خدمات و عملیات وابسته ({summary.dependentServices.length})</>}>
      <Table headings={['محصول', 'دسته', 'شرح', 'مقدار', 'نرخ', 'هزینه']} rows={summary.dependentServices.map(row => [row.product, row.category, row.name, row.amount, row.rate, money(row.cost)])} />
    </ErpDisclosure>
    <ErpDisclosure className="sds-disclosure-motion" density="compact" expanded title={<> خدمات مستقل ({summary.independentServices.length})</>}>
      <Table headings={['دسته', 'شرح', 'مقدار', 'نرخ', 'هزینه']} rows={summary.independentServices.map((row: any) => [row.category, row.name, row.amount, row.rate, money(row.cost)])} />
    </ErpDisclosure>
    <ErpDisclosure className="sds-disclosure-motion" density="compact" title={<> برنامه تحویل ({summary.deliveries.length})</>}>
      <div className="space-y-3 px-4 pb-4">{summary.deliveries.length === 0 ? <p className="text-sm text-muted">—</p> : summary.deliveries.map((delivery: any) =>
        <ErpCard key={delivery.id} className="space-y-2 p-4"><div className="grid gap-2 sm:grid-cols-2">
          <Field label="تاریخ">{delivery.deliveryDate}</Field><Field label="آدرس">{delivery.deliveryAddress}</Field>
          <Field label="مدیر پروژه">{delivery.projectManagerName}</Field><Field label="تحویل‌گیرنده">{delivery.receiverName}</Field>
        </div><Field label="توضیحات">{delivery.notes}</Field>
          <div className="text-sm text-secondary">اقلام: {delivery.products.length > 0 ? delivery.products.join('، ') : '—'}</div>
        </ErpCard>)}</div>
    </ErpDisclosure>
    <ErpDisclosure className="sds-disclosure-motion" density="compact" title={<> برنامه پرداخت ({summary.payments.length})</>}>
      <Table headings={['روش', 'مبلغ', 'تاریخ پرداخت', 'تاریخ تحویل چک', 'شماره چک', 'صاحب چک', 'وضعیت']} rows={summary.payments.map(row => [row.methodLabel, money(row.amount), date(row.paymentDate), date(row.handoverDate), value(row.checkNumber), value(row.checkOwnerName), paymentStatus(row.status)])} />
    </ErpDisclosure>
  </div>;
}
