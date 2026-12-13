BEGIN;

ALTER TABLE "crm_customers"
  ADD COLUMN "relationshipStageVersion" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "crm_customer_relationship_stage_is_pre_sale"
    CHECK ("relationshipStage" <> 'ACTUAL_CUSTOMER');

CREATE TABLE "crm_follow_up_review_states" (
  "reportId" TEXT PRIMARY KEY REFERENCES "crm_follow_up_reports" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL CHECK ("revision" >= 0),
  "pendingAt" TIMESTAMP(3)
);
CREATE INDEX "crm_follow_up_review_states_pendingAt_reportId_idx"
  ON "crm_follow_up_review_states" ("pendingAt", "reportId");

CREATE TABLE "crm_follow_up_corrections" (
  "id" TEXT PRIMARY KEY,
  "reportId" TEXT NOT NULL REFERENCES "crm_follow_up_reports" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL CHECK ("revision" > 0),
  "author" JSONB NOT NULL,
  "text" TEXT NOT NULL CHECK (char_length(btrim("text")) BETWEEN 1 AND 4000),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "crm_follow_up_corrections_reportId_revision_key"
  ON "crm_follow_up_corrections" ("reportId", "revision");

CREATE TABLE "crm_follow_up_reviews" (
  "id" TEXT PRIMARY KEY,
  "reportId" TEXT NOT NULL REFERENCES "crm_follow_up_reports" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "revision" INTEGER NOT NULL CHECK ("revision" >= 0),
  "reviewer" JSONB NOT NULL,
  "assessedStage" "CrmRelationshipStage" CHECK ("assessedStage" <> 'ACTUAL_CUSTOMER'),
  "appliedToRelationship" BOOLEAN NOT NULL CHECK (NOT "appliedToRelationship" OR "assessedStage" IS NOT NULL),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX "crm_follow_up_reviews_reportId_revision_key"
  ON "crm_follow_up_reviews" ("reportId", "revision");

CREATE FUNCTION prevent_crm_follow_up_history_update() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'CRM follow-up review history is append-only' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER crm_follow_up_corrections_immutable BEFORE UPDATE ON "crm_follow_up_corrections"
  FOR EACH ROW EXECUTE FUNCTION prevent_crm_follow_up_history_update();
CREATE TRIGGER crm_follow_up_reviews_immutable BEFORE UPDATE ON "crm_follow_up_reviews"
  FOR EACH ROW EXECUTE FUNCTION prevent_crm_follow_up_history_update();

COMMIT;
