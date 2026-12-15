ALTER TABLE "performance_promotion_evidence"
  ADD COLUMN "applicationTopology" TEXT NOT NULL DEFAULT 'legacy-inquiry',
  ALTER COLUMN "inquiryImageDigest" DROP NOT NULL,
  ADD CONSTRAINT "performance_promotion_evidence_application_topology_check" CHECK (
    ("applicationTopology" = 'legacy-inquiry' AND "inquiryImageDigest" IS NOT NULL)
    OR ("applicationTopology" = 'erp-only' AND "inquiryImageDigest" IS NULL)
  );
