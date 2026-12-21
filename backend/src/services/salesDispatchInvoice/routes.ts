import express, { type RequestHandler } from "express";
import type { PrismaClient } from "@prisma/client";
import { createSalesInvoiceService } from "./service";
import { SalesInvoiceError } from "./source";
export function createSalesInvoiceRouter(input: {
  db: PrismaClient;
  workspace: "accounting" | "logistics";
  view: RequestHandler[];
  edit?: RequestHandler[];
}) {
  const router = express.Router(),
    service = createSalesInvoiceService(input.db);
  const handle =
    (work: (req: any, res: any) => Promise<unknown>): RequestHandler =>
    async (req, res) => {
      try {
        res.setHeader("Cache-Control", "private, no-store");
        await work(req, res);
      } catch (error) {
        if (error instanceof SalesInvoiceError)
          return void res
            .status(error.status)
            .json({ success: false, error: error.message });
        console.error("Sales dispatch invoice error:", error);
        res
          .status(500)
          .json({ success: false, error: "عملیات فاکتور فروش انجام نشد." });
      }
    };
  const trip = (value: unknown) => {
    if (value !== undefined && (typeof value !== 'string' || !value.trim())) throw new SalesInvoiceError('سفر معتبر نیست.', 400);
    return value as string | undefined;
  };
  const context = (req: any) => ({
    actorId: req.user.id,
    workspace: input.workspace,
    queueTurnId: trip(req.query.queueTurnId),
  });
  router.get(
    "/loadings/:loadingId/sales-invoices",
    input.view,
    handle(async (req, res) =>
      res.json({
        success: true,
        data: await service.list(context(req), req.params.loadingId),
      }),
    ),
  );
  router.get(
    "/loadings/:loadingId/sales-invoices/:invoiceId/pdf",
    input.view,
    handle(async (req, res) => {
      const result = await service.download(
        context(req),
        req.params.loadingId,
        req.params.invoiceId,
        false,
        req.query.original === "true",
      );
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader(
        "Content-Disposition",
        `${req.query.download === "true" ? "attachment" : "inline"}; filename="sales_invoice_${result.number}.pdf"`,
      );
      res.send(Buffer.from(result.bytes));
    }),
  );
  if (input.workspace === "accounting" && input.edit) {
    const reservation = '/loadings/:loadingId/sales-invoices/:invoiceId/reservation';
    router.get(reservation, input.edit, handle(async (req, res) => res.json({
      success: true, data: await service.reservation(context(req), req.params.loadingId, req.params.invoiceId),
    })));
    router.post(reservation, input.edit, handle(async (req, res) => res.json({
      success: true, data: await service.reservation(context(req), req.params.loadingId, req.params.invoiceId, req.body ?? {}),
    })));
    router.post(
      "/loadings/:loadingId/sales-invoices/:invoiceId/area-replacement",
      input.edit,
      handle(async (req, res) => res.json({
        success: true,
        data: await service.issue({ ...context(req), queueTurnId: trip(req.body?.queueTurnId) }, req.params.loadingId, String(req.body?.idempotencyKey ?? ''), undefined, {
          invoiceId: req.params.invoiceId, widthCm: req.body?.widthCm, reason: req.body?.reason,
        }),
      })),
    );
    router.post(
      "/loadings/:loadingId/sales-invoices/:invoiceId/void-after-exit",
      input.edit,
      handle(async (req, res) => res.json({
        success: true,
        data: await service.voidAfterExit(context(req), req.params.loadingId, req.params.invoiceId,
          req.body?.reason, req.body?.customerInvoiceNumber),
      })),
    );
    router.post(
      "/loadings/:loadingId/sales-invoices/:invoiceId/buyer-code/resend",
      input.edit,
      handle(async (req, res) => {
        await service.resendBuyerCode(context(req), req.params.loadingId, req.params.invoiceId);
        return res.json({ success: true });
      }),
    );
    router.post(
      "/loadings/:loadingId/sales-invoices",
      input.edit,
      handle(async (req, res) =>
        res.json({
          success: true,
          data: await service.issue(
            { ...context(req), queueTurnId: trip(req.body?.queueTurnId) },
            req.params.loadingId,
            String(req.get("Idempotency-Key") || req.body.idempotencyKey || ""),
          ),
        }),
      ),
    );
    router.post(
      "/loadings/:loadingId/sales-invoices/:invoiceId/void",
      input.edit,
      handle(async (req, res) =>
        res.json({
          success: true,
          data: await service.void(
            context(req),
            req.params.loadingId,
            req.params.invoiceId,
            req.body.reason,
            req.body.onlyIfInvalidated === true,
          ),
        }),
      ),
    );
  } else if (input.workspace === 'logistics') {
    router.post(['/loadings/:loadingId/sales-invoices', '/loadings/:loadingId/sales-invoices/:invoiceId/void'], input.view,
      handle(async () => { throw new SalesInvoiceError('صدور و ابطال فاکتور فروش فقط در حسابداری مجاز است.', 403); }));
  }
  return router;
}
