import { partnerCustomerPrintDetails } from '../../utils/partnerProductPrint';
import { partnerRetailCharges } from './partnerRetailCharges';
import { partnerServiceComponents, runningAmount } from '../salesRounding';
import { cutAreaAmount } from '../partnerSales/fulfillment/cutAreaAmount';
import { invoiceMeasurementRow, invoiceQuantity } from './measurementDisplay';
import { countedMeasurements } from './countedMeasurements';
import { Prisma } from '@prisma/client';
import { canonicalHash, CustomerContractOutputSchema, type CustomerContractOutput } from '@sabalanerp/partner-sales-contracts';
import {
  escapePrint, loadedProductMeasurements, printDigits, printSection, shipmentParties, shipmentTermsText, shipmentUnitLabel,
} from '../../documents/dispatch/dispatchPrintLayout';
import { bytesHash, invoiceSourceHash, SalesInvoiceError } from './source';
import { renderSalesInvoiceDocument, renderSalesInvoiceHtmlPdf, salesInvoiceDisplayData, type IssuedInvoiceSnapshot } from './render';

const Decimal = Prisma.Decimal.clone({ precision: 100 });
const asRials = (value: Prisma.Decimal, currency: string) => value.mul(currency === 'IRT' ? 10 : 1);
const money = (value: Prisma.Decimal) => printDigits(value.toFixed(0).replace(/\B(?=(\d{3})+(?!\d))/g, '٬'));
const rateText = (value: string) => {
  const [whole, fraction] = new Decimal(value).toFixed().split('.');
  return money(new Decimal(whole)) + (fraction ? '٫' + printDigits(fraction) : '');
};

export function projectPartnerCustomerDispatchInvoice(
  source: Pick<IssuedInvoiceSnapshot, 'lines' | 'loadingNumber' | 'issuedAt'>,
  contract: CustomerContractOutput,
  number: string,
  revisionGraph?: unknown,
) {
  const totals = contract.totals;
  const grossContract = new Decimal(totals.net);
  const discountContract = new Decimal(totals.discount);
  if (!grossContract.isPositive() || discountContract.gt(grossContract) || !new Decimal(totals.tax).isZero() ||
      !new Decimal(totals.charges).isZero()) {
    throw new SalesInvoiceError('شواهد مبلغ فاکتور مشتری همکار کامل نیست.');
  }
  const products = new Map(contract.products.map(row => [row.productRowId, row]));
  const cumulative = totals.monetaryRounding?.policyVersion === 'sales-milli-rial-v1';
  const details = new Map((cumulative && revisionGraph ? partnerCustomerPrintDetails(contract, revisionGraph) : [])
    .map(item => [item.productRowId, item]));
  const discounts = new Map<string, Prisma.Decimal>();
  let prior = new Decimal(0);
  if (cumulative) for (const product of contract.products) {
    const end = prior.plus(product.retailLineTotal ?? new Decimal(product.quantity).mul(product.retailUnitPrice));
    discounts.set(product.productRowId, runningAmount(asRials(discountContract, totals.currency).toFixed(), 'IRR', {
      contractedQuantity: grossContract.toFixed(), beforeQuantity: prior.toFixed(), afterQuantity: end.toFixed(),
    }));
    prior = end;
  }
  let discountRials = new Decimal(0);
  const rows = source.lines.map(line => {
    const product = products.get(line.productRowId);
    if (!product || product.unit !== line.unit) throw new SalesInvoiceError('ردیف بارگیری با نسخه قیمت مشتری همکار مطابقت ندارد.');
    const soldQuantity = new Decimal(product.quantity);
    const quantity = new Decimal(line.quantity);
    if (!soldQuantity.isPositive() || quantity.isNegative() || quantity.gt(soldQuantity)) {
      throw new SalesInvoiceError('مقدار بارگیری از مقدار معتبر قرارداد مشتری همکار بیشتر است.');
    }
    // Use the accepted total; the displayed unit rate may itself be rounded.
    const soldTotal = product.retailLineTotal !== undefined
      ? new Decimal(product.retailLineTotal)
      : soldQuantity.mul(product.retailUnitPrice);
    const cut = line.cutArea;
    if (cut && (!soldQuantity.eq(cut.totalMaterial) || !quantity.eq(cut.material))) {
      throw new SalesInvoiceError('متراژ سنگ مصرفی با قرارداد مشتری همکار منطبق نیست.');
    }
    const totalRials = asRials(soldTotal, totals.currency);
    if (cut && new Decimal(cut.beforeMaterial).plus(quantity).gt(soldQuantity)) {
      throw new SalesInvoiceError('مجموع بارگیری از مقدار قرارداد مشتری بیشتر است.');
    }
    const components = cumulative ? partnerServiceComponents(product.retailServices, totals.currency === 'IRT' ? 10 : 1) : undefined;
    const portion = (total: Prisma.Decimal, includeServices = false) => cut ? cutAreaAmount(total.toFixed(), 'IRR', cut)
      : cumulative && line.quantityBasis ? runningAmount(total.toFixed(), 'IRR', {
        contractedQuantity: soldQuantity.toFixed(), beforeQuantity: line.quantityBasis.beforeQuantity,
        afterQuantity: new Decimal(line.quantityBasis.beforeQuantity).plus(quantity).toFixed(),
      }, includeServices ? components : undefined) : total.mul(quantity).div(soldQuantity).toDecimalPlaces(12);
    const gross = cut && product.retailMaterialAmount !== undefined
      ? cutAreaAmount(totalRials.toFixed(), 'IRR', cut, asRials(new Decimal(product.retailMaterialAmount), totals.currency).toFixed(), components)
      : portion(totalRials, true);
    let charges = cut?.salesRounding && product.retailMaterialAmount !== undefined
      ? partnerRetailCharges(details.get(product.productRowId), cut, totals.currency,
        product.retailMaterialAmount, totalRials.toFixed(), gross.toFixed()) : undefined;
    if (cumulative && !cut && line.quantityBasis) {
      const rate = asRials(new Decimal(product.retailUnitPrice), totals.currency);
      if (rate.mul(soldQuantity).toDP(0, Decimal.ROUND_HALF_UP).eq(totalRials)) {
        const total = quantity.mul(rate).toDP(0, Decimal.ROUND_HALF_UP);
        const difference = gross.minus(total);
        if (!difference.isZero()) {
          charges = [{ category: product.productType === 'service' ? 'خدمات' : 'محصول',
            description: product.description, code: product.productCode ?? '', unit: product.unit,
            quantity: quantity.toFixed(), rate: rate.toFixed(), total: total.toFixed() },
            { category: 'تعدیل', description: 'تعدیل گرد کردن', code: '', unit: '', quantity: '',
              rate: '', total: difference.toFixed() }];
        }
      }
    }
    if (charges && !charges.reduce((sum, charge) => sum.plus(charge.total), new Decimal(0)).eq(gross))
      throw new SalesInvoiceError('جمع اجزای فاکتور مشتری با مبلغ بارگیری برابر نیست.');
    discountRials = discountRials.plus(portion(discounts.get(line.productRowId) ?? totalRials.mul(discountContract).div(grossContract)));
    return {
      key: line.key, productRowId: product.productRowId, description: product.description,
      productCode: product.productCode ?? '', quantity: quantity.toFixed(), unit: product.unit,
      rate: asRials(new Decimal(product.retailUnitPrice), totals.currency).toFixed(),
      gross: gross.toFixed(), ...(charges ? { charges } : {}),
      ...(cut?.salesRounding && !charges ? { aggregateOnly: true } : {}),
      ...(cut ? { finishedArea: cut.finished, ...(cut.pieceCount ? { pieceCount: cut.pieceCount } : {}) } : {}),
    };
  });
  if (cumulative && !prior.eq(grossContract))
    throw new SalesInvoiceError('جمع ردیف‌های فروش به مشتری با مبلغ قرارداد همکار برابر نیست.');
  const grossRials = rows.reduce((sum, row) => sum.plus(row.gross), new Decimal(0));
  if (!cumulative && !source.lines.some(line => line.cutArea)) discountRials = grossRials.mul(discountContract).div(grossContract).toDecimalPlaces(12);
  return {
    schemaVersion: 1, number, loadingNumber: source.loadingNumber, issuedAt: source.issuedAt,
    contractNumber: contract.contractNumber, commercialRevision: contract.revision, contractOutputHash: contract.outputHash,
    seller: contract.seller, customer: contract.customer, project: contract.project,
    rows, grossRials: grossRials.toFixed(), discountRials: discountRials.toFixed(),
    netRials: grossRials.minus(discountRials).toFixed(),
  };
}

const partnerCustomerPdfLayoutVersion = 8;
export type PartnerCustomerInvoiceSnapshot = ReturnType<typeof projectPartnerCustomerDispatchInvoice> & { pdfLayoutVersion?: number };

export function partnerCustomerInvoiceDisplayData(snapshot: PartnerCustomerInvoiceSnapshot) {
  const date = new Date(snapshot.issuedAt).toLocaleDateString('fa-IR', { timeZone: 'Asia/Tehran' });
  const parties = [
    ['فروشنده', snapshot.seller.displayName, snapshot.seller.phone, snapshot.seller.address],
    ['خریدار', snapshot.customer.displayName, snapshot.customer.phone, snapshot.customer.address ?? ''],
  ];
  const rows = snapshot.rows.flatMap((row, index) => [[
    printDigits(String(index + 1)), row.productCode, row.description, printDigits(invoiceQuantity(row.finishedArea ?? row.quantity, row.unit)),
    shipmentUnitLabel(row.unit), row.charges || row.aggregateOnly ? '—' : rateText(row.rate), row.charges ? '—' : money(new Decimal(row.gross)),
    row.pieceCount ?? '', row.finishedArea ? printDigits(invoiceQuantity(row.quantity, row.unit)) : '',
  ], ...(row.charges ?? []).map((part, i) => [
    printDigits(String(index + 1) + '.' + (i + 1)), part.code, part.description, printDigits(invoiceQuantity(part.quantity, part.unit)),
    part.unit ? shipmentUnitLabel(part.unit) : '', part.rate ? rateText(part.rate) : '—',
    money(new Decimal(part.total)), '', '',
  ])]);
  const totals = [snapshot.grossRials, snapshot.discountRials, snapshot.netRials].map(value => money(new Decimal(value)));
  return { date, parties, rows, totals };
}

export function renderPartnerCustomerDispatchInvoice(snapshot: PartnerCustomerInvoiceSnapshot, issued: IssuedInvoiceSnapshot,
  products: CustomerContractOutput['products']) {
  const allocations = new Map(issued.lines.map(line => [line.key, line]));
  const retailRows = new Map(products.map((product, index) => [product.productRowId, { product, index }]));
  const lines = snapshot.rows.map(row => {
    const allocation = allocations.get(row.key);
    if (!allocation || allocation.productRowId !== row.productRowId || allocation.unit !== row.unit ||
        !new Decimal(allocation.quantity).eq(row.quantity)) {
      throw new SalesInvoiceError('اقلام فاکتور مشتری با بارگیری ثبت‌شده مطابقت ندارد.');
    }
    const retail = retailRows.get(row.productRowId);
    return { key: row.key, contractNumber: snapshot.contractNumber, project: snapshot.project?.title ?? '',
      contractRowNumber: retail ? retail.index + 1 : undefined,
      productRowId: row.productRowId, code: row.productCode, label: row.description,
      length: retail?.product.lengthMeters ?? allocation.length, width: retail?.product.widthMeters ?? allocation.width, details: [],
      quantity: row.quantity, unit: row.unit, grossAmount: row.gross, discountAmount: '0', netAmount: row.gross,
      cutArea: allocation.cutArea, driverId: allocation.driverId };
  });
  const display = salesInvoiceDisplayData({
    currency: 'IRR', issuedAt: snapshot.issuedAt, lines, drivers: issued.drivers,
    print: { contacts: [], rows: {}, contractedGross: {}, loadedPieceCounts: issued.print?.loadedPieceCounts },
    grossAmount: snapshot.grossRials, discountAmount: snapshot.discountRials, netAmount: snapshot.netRials,
  });
  display.groups.forEach((group, index) => {
    const line = lines[index];
    const product = retailRows.get(line.productRowId)?.product;
    group.rows[0] = invoiceMeasurementRow({
      ...group.rows[0],
      ...loadedProductMeasurements({ ...line, quantity: line.cutArea?.finished ?? line.quantity }, product && { length: line.length, width: line.width, count: product.count ?? '',
        productType: product.productType },
        line.cutArea?.pieceCount ?? issued.print?.loadedPieceCounts?.[line.key]),
      ...countedMeasurements(line, [], product),
      rate: snapshot.rows[index].aggregateOnly ? '' : rateText(snapshot.rows[index].rate),
    });
    const charges = snapshot.rows[index].charges;
    if (charges) {
      const stone = group.rows.find(row => row.category === 'سنگ مصرفی');
      group.rows = [{ ...group.rows[0], rate: '', total: '' }, ...charges.map(part => invoiceMeasurementRow({
        category: part.category, description: part.description, code: part.code, length: '', width: '',
        count: part.quantity && !['meter','squareMeter'].includes(part.unit) ? part.quantity : '',
        linearMeasurement: part.unit === 'meter' ? part.quantity : '',
        squareMeasurement: part.unit === 'squareMeter' ? part.quantity : '',
        ...(part.category === 'سنگ مصرفی' && stone ? { width: stone.width, linearMeasurement: stone.linearMeasurement } : {}),
        rate: part.rate ? rateText(part.rate) + ' / ' + shipmentUnitLabel(part.unit) : '',
        total: money(new Decimal(part.total)),
      }))];
    }
  });
  const parties = shipmentParties(snapshot.customer.displayName, [{
    contractNumber: snapshot.contractNumber, project: snapshot.project?.title ?? '',
    address: snapshot.project?.address ?? '', manager: snapshot.project?.managerName ?? '', managerPhone: '',
    customerPhone: snapshot.customer.phone,
  }], true, undefined, { seller: { name: snapshot.seller.displayName, address: snapshot.seller.address,
    phone: snapshot.seller.phone }, buyerAddress: snapshot.customer.address });
  const [paymentReference] = shipmentTermsText([snapshot.contractNumber]);
  return renderSalesInvoiceDocument({ ...snapshot, replacesNumber: null }, display, {
    parties, sellerBrand: snapshot.seller.displayName,
    terms: printSection('توضیحات', `<ul class="shipment-terms"><li>${escapePrint(paymentReference)}</li></ul>`, 'terms-section'),
  });
}

type InvoiceSourceReader = Pick<Prisma.TransactionClient, 'logisticsLoading' | 'logisticsAllocationRevision' | 'partnerCaseRevision'>;

export async function readPartnerCustomerInvoicePresentationPdf(db: InvoiceSourceReader, document: {
  number: bigint; snapshot: Prisma.JsonValue; pdf: Uint8Array; pdfSha256: string;
}, invoice: { snapshot: Prisma.JsonValue; sourceHash: string }) {
  if (bytesHash(document.pdf) !== document.pdfSha256) return null;
  const snapshot = document.snapshot as unknown as PartnerCustomerInvoiceSnapshot;
  if (snapshot?.schemaVersion !== 1 || snapshot.number !== document.number.toString()) return null;
  if (snapshot.pdfLayoutVersion === 6 || snapshot.pdfLayoutVersion === 7 || snapshot.pdfLayoutVersion === partnerCustomerPdfLayoutVersion) return Buffer.from(document.pdf);
  if ([2, 3, 4, 5].includes(snapshot.pdfLayoutVersion ?? 0)) {
    if (!snapshot.rows.some(row => ['متر طول', 'متر مربع'].includes(shipmentUnitLabel(row.unit)) ||
        ((snapshot.pdfLayoutVersion ?? 0) < 4 && shipmentUnitLabel(row.unit) === 'عدد'))) return Buffer.from(document.pdf);
  } else if (snapshot.pdfLayoutVersion !== undefined) return null;
  const issued = invoice.snapshot as unknown as IssuedInvoiceSnapshot;
  if (issued?.schemaVersion !== 1 || snapshot.loadingNumber !== issued.loadingNumber || snapshot.issuedAt !== issued.issuedAt) return null;
  const { number, issuedAt, replacesNumber, pdfLayoutVersion, documentStatus, ...source } = issued;
  if (invoiceSourceHash(source) !== invoice.sourceHash) return null;
  const binding = await readPartnerInvoiceContract(db, issued);
  if (!binding || binding.contract.outputHash !== snapshot.contractOutputHash ||
      binding.contract.contractNumber !== snapshot.contractNumber || binding.contract.revision !== snapshot.commercialRevision) return null;
  return renderSalesInvoiceHtmlPdf(renderPartnerCustomerDispatchInvoice(snapshot, issued, binding.contract.products));
}

async function readPartnerInvoiceContract(db: InvoiceSourceReader, source: IssuedInvoiceSnapshot) {
  const loading = await db.logisticsLoading.findUniqueOrThrow({ where: { id: source.loadingId },
    select: { partnerCase: { select: { id: true, profileId: true } } } });
  if (!loading.partnerCase) return;
  const { id: caseId, profileId } = loading.partnerCase;
  const allocations = await db.logisticsAllocationRevision.findMany({
    where: { id: { in: source.evidence.map(item => item.revisionId) } },
    select: { partnerCaseId: true, partnerCaseRevision: true, partnerIntegrityHash: true },
  });
  const first = allocations[0];
  if (!first?.partnerCaseRevision || !first.partnerIntegrityHash ||
      allocations.length !== source.evidence.length || allocations.some(row => row.partnerCaseId !== caseId ||
        row.partnerCaseRevision !== first.partnerCaseRevision || row.partnerIntegrityHash !== first.partnerIntegrityHash)) {
    throw new SalesInvoiceError('نسخهٔ تجاری بارگیری همکار یکسان و معتبر نیست.');
  }
  const revision = await db.partnerCaseRevision.findUniqueOrThrow({
    where: { caseId_revision: { caseId, revision: first.partnerCaseRevision } },
    select: { integrityHash: true, customerProjection: true, graph: true },
  });
  const parsed = CustomerContractOutputSchema.safeParse(revision.customerProjection);
  if (!parsed.success || revision.integrityHash !== first.partnerIntegrityHash ||
      parsed.data.revision !== first.partnerCaseRevision) {
    throw new SalesInvoiceError('نسخهٔ معتبر فاکتور مشتری همکار در دسترس نیست.');
  }
  const { outputHash, ...content } = parsed.data;
  const owner = { caseId, revision: first.partnerCaseRevision, integrityHash: revision.integrityHash };
  if (await canonicalHash({ purpose: 'PARTNER_CUSTOMER_OUTPUT', owner, content }) !== outputHash) {
    throw new SalesInvoiceError('شواهد قیمت فروش به مشتری همکار معتبر نیست.');
  }
  return { profileId, contract: parsed.data, graph: revision.graph };
}

export async function issuePartnerCustomerDispatchInvoice(
  tx: Prisma.TransactionClient, invoiceId: string, source: IssuedInvoiceSnapshot,
  renderPdf = renderSalesInvoiceHtmlPdf,
) {
  const binding = await readPartnerInvoiceContract(tx, source);
  if (!binding) return;
  const { profileId, contract } = binding;
  const [{ number }] = await tx.$queryRaw<Array<{ number: bigint }>>`
    INSERT INTO "partner_dispatch_invoice_sequences" ("profileId", "lastNumber") VALUES (${profileId}, 1)
    ON CONFLICT ("profileId") DO UPDATE SET "lastNumber" = "partner_dispatch_invoice_sequences"."lastNumber" + 1
    RETURNING "lastNumber" AS number
  `;
  const snapshot = { ...projectPartnerCustomerDispatchInvoice(source, contract, number.toString(), binding.graph),
    pdfLayoutVersion: partnerCustomerPdfLayoutVersion };
  const pdf = await renderPdf(renderPartnerCustomerDispatchInvoice(snapshot, source, contract.products));
  await tx.partnerCustomerDispatchInvoice.create({ data: { invoiceId, profileId, number,
    snapshot: snapshot as Prisma.InputJsonValue, pdf, pdfSha256: bytesHash(pdf) } });
}
