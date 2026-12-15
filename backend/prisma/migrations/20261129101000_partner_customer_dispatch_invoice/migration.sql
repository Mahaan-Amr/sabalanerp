CREATE TABLE "partner_dispatch_invoice_sequences" (
  "profileId" TEXT PRIMARY KEY REFERENCES "partner_profiles"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "lastNumber" BIGINT NOT NULL CHECK ("lastNumber" > 0)
);

CREATE TABLE "partner_customer_dispatch_invoices" (
  "invoiceId" TEXT PRIMARY KEY REFERENCES "sales_dispatch_invoices"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "profileId" TEXT NOT NULL REFERENCES "partner_profiles"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "number" BIGINT NOT NULL CHECK ("number" > 0),
  "snapshot" JSONB NOT NULL,
  "pdf" BYTEA NOT NULL,
  "pdfSha256" TEXT NOT NULL,
  UNIQUE ("profileId", "number")
);

CREATE TRIGGER partner_customer_dispatch_invoice_immutable
BEFORE UPDATE OR DELETE ON "partner_customer_dispatch_invoices"
FOR EACH ROW EXECUTE FUNCTION prevent_dispatch_immutable_change();
