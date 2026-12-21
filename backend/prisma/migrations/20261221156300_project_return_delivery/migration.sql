ALTER TABLE "shipment_quantity_evidence"
  DROP CONSTRAINT "shipment_quantity_excess_return_links_check",
  ADD CONSTRAINT "shipment_quantity_excess_return_links_check" CHECK (
    "kind"::text <> 'EXCESS_RETURN_FINALIZED'
    OR (
      ("sourceKind" = 'SALES_CONTRACT' OR
        ("sourceKind" = 'PARTNER_CASE' AND coalesce(length(trim("metadata"->>'projectReturnDraftId')), 0) > 0
         AND coalesce("metadata"->>'disposition', '') IN ('FINAL', 'REDELIVERY')))
      AND "sourceType" = 'STONE_EXCESS_RETURN_ALLOCATION'
      AND "sourceVersion" = 1
      AND length(trim("sourceId")) > 0
      AND "dispatchEvidenceId" IS NOT NULL
      AND "guardReturnMovementId" IS NULL
      AND "returnEvidenceId" IS NULL
      AND "quantity" > 0
      AND "effectiveAt" <= "recordedAt"
      AND coalesce(length(trim("metadata"->>'returnCaseId')), 0) > 0
      AND coalesce(length(trim("metadata"->>'actorId')), 0) > 0
    )
  );
