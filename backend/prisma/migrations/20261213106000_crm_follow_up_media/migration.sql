ALTER TABLE "crm_follow_up_reports" ALTER COLUMN "workType" DROP NOT NULL;

CREATE TABLE "crm_follow_up_attachments" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "storageName" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "sha256" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "withdrawnAt" TIMESTAMP(3),
    "withdrawnById" TEXT,
    "withdrawalReason" TEXT,

    CONSTRAINT "crm_follow_up_attachments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "crm_follow_up_attachments_kind_check" CHECK ("kind" IN ('IMAGE', 'AUDIO', 'VIDEO')),
    CONSTRAINT "crm_follow_up_attachments_size_check" CHECK ("size" > 0),
    CONSTRAINT "crm_follow_up_attachments_withdrawal_check" CHECK (
      ("withdrawnAt" IS NULL AND "withdrawnById" IS NULL AND "withdrawalReason" IS NULL) OR
      ("withdrawnAt" IS NOT NULL AND "withdrawnById" IS NOT NULL AND length(trim("withdrawalReason")) >= 3 AND "withdrawalReason" IS NOT NULL)
    ),
    CONSTRAINT "crm_follow_up_attachments_reportId_fkey" FOREIGN KEY ("reportId")
      REFERENCES "crm_follow_up_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "crm_follow_up_attachments_storageName_key" ON "crm_follow_up_attachments"("storageName");
CREATE INDEX "crm_follow_up_attachments_reportId_createdAt_idx" ON "crm_follow_up_attachments"("reportId", "createdAt");

CREATE FUNCTION prevent_crm_follow_up_attachment_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD AND (
    OLD."withdrawnAt" IS NOT NULL OR NEW."withdrawnAt" IS NULL OR
    (to_jsonb(NEW) - ARRAY['withdrawnAt', 'withdrawnById', 'withdrawalReason'])
      IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['withdrawnAt', 'withdrawnById', 'withdrawalReason'])
  ) THEN
    RAISE EXCEPTION 'CRM follow-up attachments can only be withdrawn once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER crm_follow_up_attachment_withdraw_only BEFORE UPDATE ON "crm_follow_up_attachments"
  FOR EACH ROW EXECUTE FUNCTION prevent_crm_follow_up_attachment_rewrite();

DO $$
BEGIN
  IF current_schema() = 'public' AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sabalan_application_runtime') THEN
    REVOKE ALL ON TABLE public.crm_follow_up_attachments FROM sabalan_application_runtime;
    GRANT SELECT, INSERT, UPDATE
      ON TABLE public.crm_follow_up_attachments TO sabalan_application_runtime;
  END IF;
END $$;
