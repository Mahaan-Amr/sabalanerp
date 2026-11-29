CREATE TABLE "dispatch_commercial_pricing" (
  "revisionId" TEXT PRIMARY KEY REFERENCES "logistics_allocation_revisions"("id") ON UPDATE CASCADE ON DELETE RESTRICT,
  "modeRevision" INTEGER NOT NULL CHECK ("modeRevision" > 0),
  "sellerId" TEXT NOT NULL,
  "content" JSONB NOT NULL,
  "integrityHash" TEXT NOT NULL
);
CREATE TRIGGER dispatch_commercial_pricing_immutable
BEFORE UPDATE OR DELETE ON "dispatch_commercial_pricing"
FOR EACH ROW EXECUTE FUNCTION prevent_dispatch_immutable_change();

CREATE TABLE "dispatch_financial_followup_sources" (
  "contractId" TEXT NOT NULL,
  "loadingId" TEXT NOT NULL,
  "firstExitedAt" TIMESTAMP(3) NOT NULL,
  PRIMARY KEY ("contractId", "loadingId")
);
CREATE INDEX "dispatch_financial_followup_sources_loadingId_idx" ON "dispatch_financial_followup_sources"("loadingId");
CREATE TRIGGER dispatch_financial_followup_sources_immutable
BEFORE UPDATE OR DELETE ON "dispatch_financial_followup_sources"
FOR EACH ROW EXECUTE FUNCTION prevent_dispatch_immutable_change();
