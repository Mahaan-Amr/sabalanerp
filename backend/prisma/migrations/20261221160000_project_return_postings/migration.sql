CREATE TABLE "project_return_postings" (
  "id" TEXT PRIMARY KEY,
  "caseId" TEXT NOT NULL REFERENCES "project_return_cases"("id"),
  "versionId" TEXT NOT NULL,
  "draftId" TEXT UNIQUE REFERENCES "project_return_allocation_drafts"("id"),
  "number" INTEGER NOT NULL CHECK ("number" > 0),
  "kind" TEXT NOT NULL CHECK ("kind" IN ('POST','CORRECT','CANCEL')),
  "previousId" TEXT UNIQUE,
  "requestId" TEXT NOT NULL UNIQUE,
  "commandHash" TEXT NOT NULL,
  "actorId" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "amountRials" DECIMAL(20,0) NOT NULL CHECK ("amountRials" >= 0),
  "plan" JSONB NOT NULL,
  "effects" JSONB NOT NULL,
  "documents" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE ("caseId","number"),
  FOREIGN KEY ("caseId","versionId") REFERENCES "project_return_versions"("caseId","id"),
  CHECK (("kind" = 'CANCEL') = ("draftId" IS NULL)),
  CHECK (("kind" = 'POST') = ("previousId" IS NULL))
);
CREATE TABLE "project_return_credit_reversals" (
  "creditInvoiceId" TEXT PRIMARY KEY REFERENCES "accounting_commercial_customer_invoices"("id"),
  "voucherId" TEXT NOT NULL UNIQUE REFERENCES "accounting_ledger_vouchers"("id")
);
CREATE TRIGGER "project_return_postings_immutable" BEFORE UPDATE OR DELETE
ON "project_return_postings" FOR EACH ROW EXECUTE FUNCTION "accounting_reject_immutable_change"();
CREATE TRIGGER "project_return_credit_reversals_immutable" BEFORE UPDATE OR DELETE
ON "project_return_credit_reversals" FOR EACH ROW EXECUTE FUNCTION "accounting_reject_immutable_change"();
