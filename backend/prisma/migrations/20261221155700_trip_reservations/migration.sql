ALTER TABLE accounting_customer_advance_movements
  ADD COLUMN "invoiceId" text REFERENCES sales_dispatch_invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT,
  ADD CONSTRAINT reservation_invoice_origin CHECK (
    "reservedDeltaRials" = 0 OR ("invoiceId" IS NOT NULL AND "originId" IS NOT NULL)
  );
CREATE INDEX "accounting_customer_advance_movements_invoiceId_idx" ON accounting_customer_advance_movements ("invoiceId");
