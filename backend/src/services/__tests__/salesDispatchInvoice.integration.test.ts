import { tripInvoiceFixture } from "./tripInvoiceFixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import {
  createSalesInvoiceService,
  assertLoadingSalesInvoice,
} from "../salesDispatchInvoice/service";
import {
  readInvoiceSource,
  invoiceSourceHash,
  sourceHash,
  bytesHash,
  SalesInvoiceError,
} from "../salesDispatchInvoice/source";
import { PrismaDispatchDocumentSourceReader } from "../dispatchDocuments/prismaSourceReader";
import type { PublishedDispatchArtifact } from "../dispatchDocuments/contracts";
import { renderDispatchDocumentHtml } from "../../documents/dispatch/dispatchDocumentPdf";
import { renderSalesInvoice } from "../salesDispatchInvoice/render";
import { freezeSalesInvoiceCorrection } from "../salesDispatchInvoice/correction";
import { issueLoadingDocuments } from "../loadingDocumentIssuance";
import { readDispatchDocumentQueueSummary } from "../dispatchDocuments/queueSummary";
import { assertDispatchDocumentsMigrationTarget } from "./dispatchDocumentsTemporaryDatabase";
import { parseSepidarInvoices, readSepidarLoadingTotal, sumSepidarInvoiceAmounts } from "../sepidarDispatchInvoices";

// Explicit local URL only; the harness rolls back every business row and never consumes the real invoice sequence.
const url = process.env.DATABASE_URL;
const target = url && new URL(url);
const candidateDatabaseName = process.env.SABALAN_CANDIDATE_QA_DATABASE_NAME;
const composeLocal = target && process.env.COMPOSE_PROJECT_NAME === "sabalanerp-local"
  && target.hostname === "postgres" && target.port === "5432" && target.pathname === "/sabalanerp";
if (!target || (!composeLocal && (target.hostname !== "127.0.0.1" || target.port !== "55432")))
  throw new Error(
    "Use the existing sabalanerp-local database at 127.0.0.1:55432.",
  );
if (candidateDatabaseName) assertDispatchDocumentsMigrationTarget(url, candidateDatabaseName);
else if (target.pathname !== '/sabalanerp') throw new Error('Only the existing local database or a verified candidate QA clone is allowed.');
const db = new PrismaClient(),
  rollback = Symbol("invoice-test-rollback");
const json = (v: unknown) => v as Prisma.InputJsonValue;
async function run() {
  const before = await db.salesDispatchInvoice.count();
  try {
    await db.$transaction(
      async (tx) => {
        const { actor, loading, candidates, financeIds } = await tripInvoiceFixture(tx);
        let fakeNumber =
          BigInt(1000000) + BigInt(Math.floor(Math.random() * 1000000));
        const client = new Proxy(tx, {
          get(target, key, receiver) {
            if (key === "$transaction") return async (work: any) => work(tx);
            if (key === "$queryRaw")
              return async (query: TemplateStringsArray, ...params: any[]) =>
                query
                  .join("")
                  .includes("nextval('sales_dispatch_invoice_number_seq')")
                  ? [{ number: fakeNumber++ }]
                  : (tx.$queryRaw as any)(query, ...params);
            return Reflect.get(target, key, receiver);
          },
        }) as unknown as PrismaClient;
        // Each nested command uses this outer rollback transaction, including number allocation.
        const wrapped = new Proxy(client, {
          get(target, key, receiver) {
            if (key === "$transaction")
              return async (work: any) => work(client);
            return Reflect.get(target, key, receiver);
          },
        });
        const service = createSalesInvoiceService(
          wrapped,
          async (snapshot, reason, sepidarInvoiceNumbers) =>
            Buffer.from(renderSalesInvoice(snapshot, reason, sepidarInvoiceNumbers)),
        );
        const trips = await Promise.all(candidates.map(id => tx.accountingDispatchCandidate.findUniqueOrThrow({
          where: { id }, select: { allocationRevision: { select: { queueTurnId: true } } },
        })));
        const [firstTrip, repeatTrip] = trips.map(item => item.allocationRevision.queueTurnId);
        const ctx = { actorId: actor.id, workspace: "accounting" as const, queueTurnId: firstTrip };
        await assert.rejects(() => service.issue({ ...ctx, queueTurnId: undefined }, loading.id, "ambiguous"), /سفر/);
        const controlId = 'customer-shipment-statements';
        await tx.shipmentStatementCutover.upsert({ where: { id: controlId }, create: { id: controlId }, update: {} });
        await tx.shipmentStatementOperationsControl.upsert({ where: { id: controlId }, create: { id: controlId, reason: 'Synthetic document control' }, update: {} });
        const previousStatementFlag = process.env.CUSTOMER_SHIPMENT_STATEMENTS_ENABLED;
        process.env.CUSTOMER_SHIPMENT_STATEMENTS_ENABLED = 'false';
        try {
          await assert.rejects(() => service.issue({ ...ctx, requireDispatchDocumentGate: true }, loading.id, 'gate-blocked'),
            /تخصیص راننده‌ها تغییر کرده است|فایل‌های بارنامه/);
          assert.equal(await tx.salesDispatchInvoice.count({ where: { loadingId: loading.id } }), 0);
        } finally {
          if (previousStatementFlag === undefined) delete process.env.CUSTOMER_SHIPMENT_STATEMENTS_ENABLED;
          else process.env.CUSTOMER_SHIPMENT_STATEMENTS_ENABLED = previousStatementFlag;
        }
        await assert.rejects(
          () => assertLoadingSalesInvoice(tx, loading.id, firstTrip),
          /هنوز صادر نشده/,
        );
        const source = await readInvoiceSource(tx, loading.id);
        assert.equal(source.lines.length, 3);
        assert.equal(source.drivers.length, 2);
        assert.equal(source.grossAmount, "37.500000000000");
        assert.equal(source.netAmount, "30.000000000000");
        await tx.$executeRawUnsafe("SAVEPOINT invoice_legacy");
        const oldBytes = Buffer.from('historical');
        const legacyData = {
          loadingId: loading.id, number: fakeNumber++, issuedBy: actor.id, requestKey: randomUUID(),
          sourceHash: invoiceSourceHash(source), pdf: oldBytes, pdfSha256: bytesHash(oldBytes),
          snapshot: json({ ...source, number: String(fakeNumber - 1n), issuedAt: new Date().toISOString(), replacesNumber: null }),
        };
        const historical = await tx.salesDispatchInvoice.create({ data: legacyData });
        assert.equal(await assertLoadingSalesInvoice(tx, loading.id, repeatTrip), historical.id);
        assert.equal((await service.issue({ ...ctx, queueTurnId: undefined }, loading.id, legacyData.requestKey)).id, historical.id);
        assert.equal((await service.download(ctx, loading.id, historical.id, true, true)).bytes.toString(), 'historical');
        await service.void(ctx, loading.id, historical.id, 'تقسیم به دو سفر');
        for (const queueTurnId of [firstTrip, repeatTrip]) {
          const scoped = { ...ctx, queueTurnId };
          await service.issue(scoped, loading.id, randomUUID());
          assert.equal((await service.list(scoped, loading.id)).invoices[0].splitFromId, historical.id);
        }
        await assert.rejects(tx.salesDispatchInvoice.create({
          data: { ...legacyData, number: fakeNumber++, requestKey: randomUUID() },
        }), (error: any) => error.code === 'P2002');
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invoice_legacy");
        const queueCandidates = await tx.accountingDispatchCandidate.findMany({
          where: { id: { in: candidates } },
          select: {
            id: true, status: true, allocationRevisionId: true, waybills: { select: { id: true } },
            allocationRevision: { select: { loadingId: true, snapshot: true } },
          },
        });
        const queue = await readDispatchDocumentQueueSummary(tx, queueCandidates.map(row => ({
          ...row, loadingId: row.allocationRevision.loadingId, canManage: true,
        })), new Map(queueCandidates.map(row => [row.id, row.allocationRevision.snapshot])),
        { state: 'ISSUED', page: 1, pageSize: 50 });
        assert.equal(queue.rows.length, 2);
        assert.deepEqual(queue.rows.map(row => row.total.amount).sort(), ['10.000000000000', '20.000000000000']);
        assert.ok(queue.rows.every(row => row.total.currency === 'TOMAN'),
          'each driver summary preserves the exact priced allocation and original currency');
        const sepidarTotal = await readSepidarLoadingTotal(tx, loading.id);
        assert.equal(sepidarTotal, "300", "both drivers' bound net totals are converted from tomans to rials");
        const split = parseSepidarInvoices([{ number: "۰۰۱۲۳", amountRial: "۱۲۰.۵" }, { number: "00456", amountRial: "179.5" }]);
        assert.ok(split);
        assert.equal(split[0].number, "00123");
        assert.equal(sumSepidarInvoiceAmounts(split), sepidarTotal);
        assert.equal(parseSepidarInvoices([...split, { number: "۰۰۱۲۳", amountRial: "0" }]), null);
        assert.equal(source.lines[0].width, "0.4");
        assert.match(source.lines[0].label, /سنگ مصوب/);
        const waybillSource = await new PrismaDispatchDocumentSourceReader(client, "dispatch-test", "chromium-pdf-v1")
          .readPrimaryBundle({ candidateId: candidates[0], waybill: {
            waybillId: "test-waybill", waybillDocumentId: "test-waybill-pdf",
            statementDocumentId: "test-statement-pdf", number: "42", issuedAt: new Date().toISOString(),
          } });
        const waybillHtml = renderDispatchDocumentHtml(waybillSource.waybill);
        assert.match(waybillHtml, /کارشناس فروش<\/strong> آزمون فاکتور/);
        assert.match(waybillHtml, /بلوار دکتر حسابی/);
        assert.match(waybillHtml, /تلفن ثابت<\/strong> <bdi dir="ltr">۰۷۱۹۱۰۱۰۹۰۰/);
        assert.match(waybillHtml, /قیمت اقلام و نحوهٔ تسویه طبق قرارداد شمارهٔ <bdi dir="ltr">IT-/);
        assert.match(waybillHtml, /تلفن فروشنده<\/strong> <bdi dir="ltr">۰۹۱۲۱۲۳۴۵۶۷/);
        assert.doesNotMatch(waybillHtml, /صنایع سنگ سبلان/);
        assert.match(waybillHtml, /نشانی ذخیره‌شدهٔ قرارداد/);
        assert.doesNotMatch(waybillHtml, /نشانی فرضی|نرخ - ریال|مبلغ کل - ریال|۴۰ \/ متر طول/);
        assert.match(waybillHtml, /سنگ مصوب[\s\S]*برش طولی[\s\S]*ابزار نیم‌لول[\s\S]*ساب آزمون/);
        assert.doesNotMatch(JSON.stringify(waybillSource.waybill.print), /"rate"|"total"/);
        const oldArtifact: PublishedDispatchArtifact = {
          id: 'test-waybill-pdf', waybillId: 'test-waybill', kind: 'WAYBILL',
          templateVersion: 'dispatch-test-contract-table', storageKey: 'dispatch-documents/test-waybill-pdf.pdf',
          adjustmentSequence: null, generatorVersion: 'chromium-pdf-v1', sourceVersionIdentities: {},
          mediaType: 'application/pdf', publishedAt: waybillSource.waybill.issuedAt, byteLength: 3, sha256: bytesHash(Buffer.from('old')),
        };
        const savedWaybill = {
          id: oldArtifact.waybillId, candidateId: candidates[0], number: 42n, status: 'VOIDED',
          issuedAt: new Date(waybillSource.waybill.issuedAt), replacesWaybillId: null,
          snapshot: waybillSource.waybillSnapshot, integrityHash: sourceHash(waybillSource.waybillSnapshot),
          candidate: { allocationRevisionId: waybillSource.allocationRevisionId },
        };
        const reprintClient = new Proxy(client, {
          get(target, key, receiver) {
            if (key === 'dispatchDocumentArtifact') return { findUnique: async () => ({
              id: oldArtifact.id, waybillId: oldArtifact.waybillId, waybill: savedWaybill,
              sourceIntegrityHash: waybillSource.sourceIntegrityHash,
            }) };
            if (key === '$transaction') return async (work: (tx: PrismaClient) => Promise<unknown>) => work(reprintClient);
            return Reflect.get(target, key, receiver);
          },
        });
        const reprintReader = new PrismaDispatchDocumentSourceReader(reprintClient, 'dispatch-test', 'chromium-pdf-v1');
        const reprinted = await reprintReader.reprintWaybill(oldArtifact, async input => {
          assert.equal(input.waybillNumber, '42');
          assert.equal(input.issuedAt, waybillSource.waybill.issuedAt);
          assert.equal(input.kind, 'WAYBILL');
          const bytes = Buffer.from(renderDispatchDocumentHtml(input));
          return { bytes, metadata: { documentId: input.documentId, kind: input.kind, mimeType: 'application/pdf',
            size: bytes.length, sha256: bytesHash(bytes), templateVersion: input.templateVersion, generatorVersion: 'chromium-pdf-v1' } };
        });
        assert.ok(reprinted);
        assert.match(Buffer.from(reprinted).toString(), /باطل‌شده/);
        assert.match(Buffer.from(reprinted).toString(), /نشانی ذخیره‌شدهٔ قرارداد/);
        assert.doesNotMatch(Buffer.from(reprinted).toString(), /نرخ - ریال|مبلغ کل - ریال/);
        const latestTemplateReprint = await reprintReader.reprintWaybill(
          { ...oldArtifact, templateVersion: 'dispatch-test-contract-table-v2' }, async input => {
            const bytes = Buffer.from(renderDispatchDocumentHtml(input));
            return { bytes, metadata: { documentId: input.documentId, kind: input.kind, mimeType: 'application/pdf',
              size: bytes.length, sha256: bytesHash(bytes), templateVersion: input.templateVersion, generatorVersion: 'chromium-pdf-v1' } };
          });
        assert.match(Buffer.from(latestTemplateReprint!).toString(), /تأیید خریدار<\/strong> ثبت نشده/);
        const financialCount = await tx.accountingFinancialRecord.count();
        const command = { id: randomUUID(), fingerprint: 'test-command' };
        const issuedParts = await tx.accountingDispatchCandidate.findMany({
          where: { id: { in: candidates } }, select: { id: true, allocationRevisionId: true },
        });
        const group = { loadingId: loading.id, invoicePredecessorId: null,
          parts: issuedParts.filter(part => part.id === candidates[0]).map(part => ({ candidateId: part.id, revisionId: part.allocationRevisionId, state: 'COMPLETE' as const })),
          issueWaybill: async () => { throw new Error('A completed waybill must not be reissued.'); },
          issueInvoice: (key: string) => service.issue({ ...ctx, expectedRevisionIds: issuedParts.filter(part => part.id === candidates[0]).map(part => part.allocationRevisionId) },
            loading.id, key, command),
        };
        assert.equal(await service.loadingIssueReceipt(ctx, loading.id, command.id), undefined);
        const commandReceipt = await issueLoadingDocuments(group);
        assert.deepEqual(await issueLoadingDocuments(group), commandReceipt);
        assert.deepEqual(await service.loadingIssueReceipt(ctx, loading.id, command.id), commandReceipt);
        await assert.rejects(() => service.loadingIssueReceipt(ctx, loading.id, command.id, 'different-input'),
          (error) => error instanceof SalesInvoiceError && error.status === 409);
        const issued = await service.issue(ctx, loading.id, "same-key");
        assert.deepEqual(
          await service.issue(ctx, loading.id, "same-key"),
          issued,
        );
        assert.deepEqual(
          await service.issue(ctx, loading.id, "another-key"),
          issued,
        );
        assert.equal(
          await tx.accountingFinancialRecord.count(),
          financialCount,
          "PDF issuance never creates financial records",
        );
        assert.equal(
          await assertLoadingSalesInvoice(tx, loading.id, firstTrip),
          issued.id,
        );
        await assert.rejects(assertLoadingSalesInvoice(tx, loading.id, repeatTrip), /هنوز صادر نشده/);
        const repeat = { ...ctx, queueTurnId: repeatTrip };
        await assert.rejects(service.issue(repeat, loading.id, "loading-document-invalid", command), /سفر/);
        const other = await service.issue(repeat, loading.id, "repeat");
        assert.notEqual(other.id, issued.id);
        const repeatPrint = Buffer.from((await service.download(repeat, loading.id, other.id, true)).bytes).toString();
        assert.equal(repeatPrint.match(/<h2>مشخصات پروژه · قرارداد/g)?.length, 2);
        assert.equal(await assertLoadingSalesInvoice(tx, loading.id, repeatTrip), other.id);
        assert.equal((await service.list({ ...ctx, queueTurnId: undefined }, loading.id)).invoices.filter(i => i.status === 'ISSUED').length, 2);
        const first = await service.download(ctx, loading.id, issued.id),
          second = await service.download(ctx, loading.id, issued.id);
        assert.equal(bytesHash(first.bytes), bytesHash(second.bytes));
        assert.doesNotMatch(Buffer.from(first.bytes).toString(), /سنگ مصوب 1/);
        // Keep the historical whole-loading rendering contract under test.
        const invoiceHtml = renderSalesInvoice({ ...await readInvoiceSource(tx, loading.id, true),
          number: issued.number, issuedAt: new Date().toISOString(), replacesNumber: null });
        assert.doesNotMatch(invoiceHtml, /شماره فاکتور سپیدار/);
        const fixtureNumber = `00${BigInt(`0x${randomUUID().replace(/-/g, "")}`)}`;
        const secondNumber = `${fixtureNumber}1`;
        await tx.sepidarDispatchInvoice.createMany({ data: [
          { loadingId: loading.id, number: fixtureNumber, amountRial: null },
          { loadingId: loading.id, number: secondNumber, amountRial: 300 },
        ] });
        const localized = (number: string) => number.replace(/\d/g, digit => "۰۱۲۳۴۵۶۷۸۹"[Number(digit)]);
        const withSepidar = await service.download(ctx, loading.id, issued.id, true);
        assert.equal(withSepidar.number, issued.number);
        const withSepidarHtml = Buffer.from(withSepidar.bytes).toString();
        assert.match(withSepidarHtml, /شماره فاکتور<\/strong>[\s\S]*شماره فاکتور سپیدار<\/strong>/);
        for (const number of [fixtureNumber, secondNumber]) {
          assert.ok(withSepidarHtml.includes(`>${localized(number)}</bdi>`));
        }
        assert.equal(bytesHash((await service.download(ctx, loading.id, issued.id, false, true)).bytes), bytesHash(first.bytes));
        await tx.sepidarDispatchInvoice.deleteMany({ where: { loadingId: loading.id } });
        assert.equal(bytesHash((await service.download(ctx, loading.id, issued.id)).bytes), bytesHash(first.bytes));
        assert.match(invoiceHtml, /کارشناس فروش<\/strong> آزمون فاکتور/);
        assert.equal(invoiceHtml.match(/<strong>خریدار<\/strong>/g)?.length, 1);
        assert.equal(invoiceHtml.match(/<h2>مشخصات پروژه · قرارداد/g)?.length, 3);
        assert.match(invoiceHtml, /بلوار دکتر حسابی/);
        assert.match(invoiceHtml, /تلفن ثابت<\/strong> <bdi dir="ltr">۰۷۱۹۱۰۱۰۹۰۰/);
        assert.match(invoiceHtml, /قیمت اقلام و نحوهٔ تسویه طبق قراردادهای شمارهٔ <bdi dir="ltr">IT-/);
        assert.match(invoiceHtml, /تلفن فروشنده<\/strong> <bdi dir="ltr">۰۹۱۲۱۲۳۴۵۶۷/);
        assert.doesNotMatch(invoiceHtml, /صنایع سنگ سبلان/);
        assert.match(invoiceHtml, /نشانی ذخیره‌شدهٔ قرارداد/);
        assert.doesNotMatch(invoiceHtml, /نشانی فرضی/);
        assert.match(invoiceHtml, /سنگ مصوب[\s\S]*ابزار نیم‌لول[\s\S]*۴۰ \/ متر طول/);
        assert.match(invoiceHtml, /برش طولی[\s\S]*۳۰ \/ متر طول/);
        assert.match(invoiceHtml, /ساب آزمون[\s\S]*۲۰ \/ متر مربع/);
        assert.match(invoiceHtml, /۹۲۳۲۱۸[\s\S]*نیم لول \(جلو، چپ\)[\s\S]*۵۰۰٬۰۰۰ \/ متر طول/);
        assert.match(invoiceHtml, /نیم لول با ارز ریالی[\s\S]*۵۰٬۰۰۰ \/ متر طول/);
        assert.match(invoiceHtml, /ابزار رایگان تاریخی[\s\S]*۰ \/ متر طول/);
        const missingRateRow = invoiceHtml.match(/<tr[^>]*>(?:(?!<\/tr>)[\s\S])*ابزار نرخ نامعلوم(?:(?!<\/tr>)[\s\S])*<\/tr>/)?.[0];
        assert.ok(missingRateRow);
        assert.match(missingRateRow, /نامشخص/);
        assert.doesNotMatch(missingRateRow, /۰ \/ متر طول/);
        assert.match(invoiceHtml, /خدمت شمارشی تاریخی[\s\S]*۱۰۰ \/ عدد/);
        assert.match(invoiceHtml, /نام تاریخی ابزار[\s\S]*۶۰ \/ متر طول/);
        assert.match(invoiceHtml, /ارز تاریخی ریالی[\s\S]*۵۰۰٬۰۰۰ \/ متر طول/);
        for (const name of ["مبنای نامنطبق", "حداقل مبهم"]) {
          const row = invoiceHtml.match(new RegExp(`<tr[^>]*>(?:(?!<\\/tr>)[\\s\\S])*${name}(?:(?!<\\/tr>)[\\s\\S])*<\\/tr>`))?.[0];
          assert.ok(row);
          assert.match(row, /نامشخص/);
        }
        // The issued whole-loading document includes three contracts on two trips;
        // each operation belongs to that driver's 1.25 / 3 approved share.
        const operationRows = invoiceHtml.match(/<tr class="operation">[\s\S]*?<\/tr>/g) || [];
        const tools = operationRows.filter(row => row.includes('ابزار نیم‌لول'));
        assert.equal(tools.length, 3);
        for (const row of tools) assert.match(row, /۰٫۸۳۳۳/);
        for (const row of operationRows.filter(row => row.includes('برش طولی'))) assert.match(row, /۰٫۴۱۶۷/);
        for (const row of operationRows.filter(row => row.includes('ساب آزمون'))) assert.match(row, /۱٫۲۵/);
        for (const row of operationRows.filter(row => row.includes('پرداخت طولی رایگان'))) assert.match(row, /۳٫۷۵/);
        for (const row of operationRows.filter(row => row.includes('پرداخت تعدادی رایگان'))) assert.match(row, /<td>۵<\/td>/);
        assert.equal(operationRows.filter(row => row.includes('پرداخت طولی رایگان')).length, 3);
        assert.equal(operationRows.filter(row => row.includes('پرداخت تعدادی رایگان')).length, 3);
        const layers = operationRows.filter(row => row.includes('لایه رایگان آزمون'));
        assert.equal(layers.length, 3);
        for (const row of layers) assert.match(row, /۱٫۲۵ ست/);
        assert.match(invoiceHtml, /امضای تحویل‌گیرنده/);
        const record = await tx.salesDispatchInvoice.findUniqueOrThrow({ where: { id: issued.id } });
        const { print, pdfLayoutVersion: _pdfLayoutVersion, ...legacySnapshot } = record.snapshot as Prisma.JsonObject;
        let historicalSnapshot: Record<string, unknown> = { ...legacySnapshot, print: { ...(print as Prisma.JsonObject), rows: Object.fromEntries(
          Object.entries((print as any).rows).map(([key, rows]) => [key, (rows as any[]).map(row =>
            row.category === 'ابزار' ? { ...row, linearMeasurement: '۹۹۹۹', description: 'جزئیات چاپی کهنه' } : row)]),
        ) } };
        const legacyBytes = Buffer.from("legacy invoice artifact");
        let missingHistoricalEvidence = false;
        const legacyClient = new Proxy(client, {
          get(target, key, receiver) {
            if (missingHistoricalEvidence && key === 'accountingFinancialRecord') return { findUnique: async () => null };
            if (key === "salesDispatchInvoice") return {
              findFirst: async () => ({ ...record, snapshot: historicalSnapshot, pdf: legacyBytes, pdfSha256: bytesHash(legacyBytes) }),
            };
            return Reflect.get(target, key, receiver);
          },
        });
        const legacyService = createSalesInvoiceService(new Proxy(wrapped, {
          get(target, key, receiver) {
            if (key === "$transaction") return async (work: (database: PrismaClient) => Promise<unknown>) => work(legacyClient);
            return Reflect.get(target, key, receiver);
          },
        }), async (snapshot, reason) => Buffer.from(renderSalesInvoice(snapshot, reason)));
        const refreshed = await legacyService.download(ctx, loading.id, issued.id);
        assert.equal(refreshed.number, issued.number);
        assert.doesNotMatch(Buffer.from(refreshed.bytes).toString(), /جزئیات چاپی کهنه|۹۹۹۹/);
        assert.match(Buffer.from(refreshed.bytes).toString(), /ابزار نیم‌لول[\s\S]*۴۰ \/ متر طول/);
        assert.match(Buffer.from(refreshed.bytes).toString(), /بلوار دکتر حسابی/);
        historicalSnapshot = { ...legacySnapshot, print: undefined };
        await tx.salesContract.updateMany({ where: { contractNumber: { in: source.lines.map(line => line.contractNumber) } },
          data: { contractData: json({ project: { address: 'نشانی تغییرکرده پس از صدور' }, products: [] }) } });
        const withoutPrint = await legacyService.download(ctx, loading.id, issued.id);
        assert.match(Buffer.from(withoutPrint.bytes).toString(), /ابزار نیم‌لول[\s\S]*۴۰ \/ متر طول/);
        assert.match(Buffer.from(withoutPrint.bytes).toString(), /نشانی ذخیره‌شدهٔ قرارداد/);
        assert.doesNotMatch(Buffer.from(withoutPrint.bytes).toString(), /نشانی تغییرکرده پس از صدور/);
        assert.equal(bytesHash((await legacyService.download(ctx, loading.id, issued.id, false, true)).bytes), bytesHash(legacyBytes));
        assert.equal((await tx.salesDispatchInvoice.findUniqueOrThrow({ where: { id: issued.id } })).pdfSha256, record.pdfSha256);
        assert.equal(
          (await service.list(ctx, loading.id)).invoices[0].status,
          "ISSUED",
        );
        await assert.rejects(
          () =>
            service.issue(
              { ...ctx, workspace: "logistics" },
              loading.id,
              "malicious",
            ),
          (e) => e instanceof SalesInvoiceError && e.status === 403,
        );
        await tx.$executeRawUnsafe("SAVEPOINT invoice_mutation");
        await tx.$executeRawUnsafe("SAVEPOINT invoice_partner");
        await tx.partnerProfile.create({ data: { userId: actor.id } });
        await assert.rejects(
          () => service.list(ctx, loading.id),
          (error) => error instanceof SalesInvoiceError && error.status === 403,
        );
        await assert.rejects(() => service.loadingIssueReceipt(ctx, loading.id, command.id),
          (error) => error instanceof SalesInvoiceError && error.status === 403);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invoice_partner");
        await assert.rejects(
          () =>
            tx.salesDispatchInvoice.update({
              where: { id: issued.id },
              data: { sourceHash: "tampered" },
            }),
          /immutable/,
        );
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invoice_mutation");
        await tx.$executeRawUnsafe("SAVEPOINT invoice_candidate");
        await tx.accountingDispatchCandidate.update({
          where: { id: candidates[1] },
          data: { status: "PENDING" },
        });
        assert.equal(await assertLoadingSalesInvoice(tx, loading.id, firstTrip), issued.id);
        await assert.rejects(
          () => assertLoadingSalesInvoice(tx, loading.id, repeatTrip),
          /تأیید حسابداری/,
        );
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invoice_candidate");
        await service.void(ctx, loading.id, issued.id, "اصلاح سند آزمایشی");
        await assert.rejects(
          () => assertLoadingSalesInvoice(tx, loading.id, firstTrip),
          /هنوز صادر نشده/,
        );
        assert.match(
          Buffer.from(
            (await service.download(ctx, loading.id, issued.id)).bytes,
          ).toString(),
          /باطل‌شده/,
        );
        const replacement = await service.issue(ctx, loading.id, "replacement");
        assert.notEqual(replacement.number, issued.number);
        assert.deepEqual(await service.loadingIssueReceipt(ctx, loading.id, command.id), issued);
        assert.equal(
          (
            await tx.salesDispatchInvoice.findUniqueOrThrow({
              where: { id: replacement.id },
            })
          ).replacesId,
          issued.id,
        );
        const waybill = await tx.accountingDispatchWaybill.findFirstOrThrow({
          where: { candidateId: candidates[0] },
          include: {
            candidate: {
              include: { allocationRevision: { include: { lines: true } } },
            },
          },
        });
        const originalLine = waybill.candidate.allocationRevision.lines[0];
        const correction = await tx.dispatchCorrection.create({
          data: {
            waybillId: waybill.id,
            status: "DRAFT",
            reason: "اصلاح مقدار تأییدشده آزمون",
            effectiveAt: new Date(),
            createdBy: actor.id,
            postedBy: actor.id,
            postedAt: new Date(),
            integrityHash: sourceHash(randomUUID()),
            lines: {
              create: {
                contractId: originalLine.sourceContractId!,
                contractItemId: originalLine.sourceContractItemId!,
                productRowId: originalLine.productRowId,
                unit: originalLine.unit,
                quantity: "-0.25",
              },
            },
          },
        });
        await tx.dispatchCorrection.update({
          where: { id: correction.id },
          data: { status: "POSTED" },
        });
        const correctionPrice = await freezeSalesInvoiceCorrection(
          tx,
          correction.id,
          actor.id,
        );
        assert.ok(
          correctionPrice,
          "posted correction gets immutable invoice pricing without activating shipment statements",
        );
        assert.equal(
          await freezeSalesInvoiceCorrection(tx, correction.id, actor.id),
          null,
        );
        const correctedSource = await readInvoiceSource(tx, loading.id);
        assert.equal(correctedSource.netAmount, "28.000000000000");
        assert.equal(
          (await service.list(ctx, loading.id)).invoices[0].status,
          "INVALIDATED",
        );
        await service.void(
          ctx,
          loading.id,
          replacement.id,
          "اصلاح مقدار بارگیری",
        );
        const correctedInvoice = await service.issue(
          ctx,
          loading.id,
          "after-posted-correction",
        );
        assert.notEqual(correctedInvoice.number, replacement.number);
        const afterExitReason = 'مقدار فاکتور پس از خروج نیاز به اصلاح دارد';
        await assert.rejects(service.voidAfterExit(ctx, loading.id, correctedInvoice.id, afterExitReason, null), /خروج این سفر/);
        await tx.$executeRawUnsafe("SAVEPOINT invoice_after_exit");
        const finalWaybills = await tx.accountingDispatchWaybill.findMany({
          where: { candidateId: { in: candidates } },
          include: { candidate: { include: { allocationRevision: { include: { queueTurn: true } } } } },
        });
        for (const [index, finalWaybill] of finalWaybills.entries()) {
          const revision = finalWaybill.candidate.allocationRevision;
          const driverId = revision.queueTurn.externalDriverId!;
          const session = await tx.dispatchConfirmationSession.create({ data: {
            waybillId: finalWaybill.id, method: 'EXTERNAL_OTP_GUARD', driverSource: 'EXTERNAL', driverId,
            accountingActorId: actor.id, waybillIntegrityHash: finalWaybill.integrityHash,
            workstationId: 'invoice-qa', expiresAt: new Date(), status: 'CONFIRMED',
          } });
          const authorization = await tx.dispatchExitAuthorization.create({ data: {
            waybillId: finalWaybill.id, sessionId: session.id, status: 'CONSUMED', method: 'EXTERNAL_OTP_GUARD',
            driverSource: 'EXTERNAL', driverId, waybillIntegrityHash: finalWaybill.integrityHash,
            evidenceSnapshot: {}, integrityHash: randomUUID(), validUntil: new Date(),
          } });
          await tx.guardPhysicalExit.create({ data: {
            authorizationId: authorization.id, waybillId: finalWaybill.id,
            queueTurnId: revision.queueTurnId, allocationRevisionId: revision.id,
            occurredAt: new Date(), recordedBy: actor.id, snapshot: {}, integrityHash: randomUUID(),
          } });
          if (index === 0) {
            assert.equal((await service.list(ctx, loading.id)).canVoidAfterExit, revision.queueTurnId === firstTrip);
          }
        }
        assert.equal((await service.list(ctx, loading.id)).canVoidAfterExit, true);
        await assert.rejects(service.voidAfterExit({ ...ctx, workspace: 'logistics' },
          loading.id, correctedInvoice.id, afterExitReason, null),
        error => error instanceof SalesInvoiceError && error.status === 403);
        await assert.rejects(service.void(ctx, loading.id, correctedInvoice.id, afterExitReason), /گردش اصلاح ارسال/);
        await assert.rejects(service.voidAfterExit(ctx, loading.id, correctedInvoice.id, afterExitReason, '1'), /فاکتور مشتری تغییر کرده/);
        const voidReceipt = await service.voidAfterExit(ctx, loading.id, correctedInvoice.id, afterExitReason, null);
        assert.deepEqual(await service.voidAfterExit(ctx, loading.id, correctedInvoice.id, afterExitReason, null), voidReceipt);
        const voidAudits = await tx.dispatchLifecycleAudit.findMany({
          where: { aggregateType: 'SALES_DISPATCH_INVOICE', aggregateId: correctedInvoice.id, eventType: 'VOIDED' },
          select: { payload: true },
        });
        assert.equal(voidAudits.length, 1);
        assert.deepEqual((voidAudits[0].payload as { afterExit?: unknown }).afterExit, { customerInvoiceNumber: null });
        const postExitState = await service.list(ctx, loading.id);
        assert.equal(postExitState.invoices[0].status, 'VOIDED');
        assert.equal(postExitState.replacementNeedsCorrection, true);
        await assert.rejects(service.issue(ctx, loading.id, 'needs-correction'), /مبنای مالی فاکتور/);
        assert.equal(await tx.guardPhysicalExit.count({ where: { waybillId: { in: finalWaybills.map(row => row.id) } } }), 2);
        await tx.$executeRawUnsafe("ROLLBACK TO SAVEPOINT invoice_after_exit");
        assert.equal(
          await tx.accountingFinancialRecord.count(),
          financialCount,
        );
        await tx.accountingFinancialRecord.update({
          where: { id: financeIds[0] },
          data: { status: "VOIDED" },
        });
        assert.equal(
          (await service.list(ctx, loading.id)).invoices[0].status,
          "INVALIDATED",
        );
        await assert.rejects(
          () => assertLoadingSalesInvoice(tx, loading.id, firstTrip),
          /رکورد مالی/,
        );
        assert.match(
          Buffer.from(
            (await service.download(ctx, loading.id, replacement.id)).bytes,
          ).toString(),
          /باطل‌شده/,
        );
        // Later financial invalidation and posted cargo corrections cannot import
        // their changed quantities into the old invoice's corrected presentation.
        historicalSnapshot = { ...legacySnapshot, print };
        const invalidReprint = Buffer.from((await legacyService.download(
          { ...ctx, workspace: 'logistics' }, loading.id, issued.id,
        )).bytes).toString();
        assert.match(invalidReprint, /نامعتبر/);
        assert.match(invalidReprint, /نیم لول \(جلو، چپ\)[\s\S]*۵۰۰٬۰۰۰ \/ متر طول/);
        const oldToolRows = invalidReprint.match(/<tr class="operation">[\s\S]*?<\/tr>/g) || [];
        for (const row of oldToolRows.filter(row => row.includes('ابزار نیم‌لول'))) assert.match(row, /۰٫۸۳۳۳/);
        await assert.rejects(() => legacyService.download(ctx, loading.id, issued.id, true), /معتبر برای چاپ/);
        assert.equal(bytesHash((await legacyService.download(ctx, loading.id, issued.id, false, true)).bytes), bytesHash(legacyBytes));
        assert.equal(bytesHash((await service.download(ctx, loading.id, issued.id, false, true)).bytes), record.pdfSha256);
        missingHistoricalEvidence = true;
        historicalSnapshot = { ...legacySnapshot, print: undefined };
        const unavailable = Buffer.from((await legacyService.download(ctx, loading.id, issued.id)).bytes).toString();
        assert.match(unavailable, /جزئیات تاریخی.*نامشخص/);
        assert.doesNotMatch(unavailable, /۵۰۰٬۰۰۰ \/ متر طول/);
        assert.equal(
          sourceHash(source),
          sourceHash(JSON.parse(JSON.stringify(source))),
        );
        throw rollback;
      },
      { timeout: 60000 },
    );
  } catch (error) {
    if (error !== rollback) throw error;
  }
  assert.equal(
    await db.salesDispatchInvoice.count(),
    before,
    "rollback leaves no invoices or business changes",
  );
  console.log(
    "sales dispatch invoice local integration: PASS (multi-contract, multi-driver, partial quantity, finance, history, permissions, gate, immutability, rollback)",
  );
}
run()
  .finally(() => db.$disconnect())
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
