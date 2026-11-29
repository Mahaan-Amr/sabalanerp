ALTER TABLE "hr_duties" DROP CONSTRAINT "duty_deadline_required_for_other_sources";
ALTER TABLE "hr_duties" ADD CONSTRAINT "duty_deadline_required_for_other_sources"
  CHECK ("dueAt" IS NOT NULL OR "sourceType" IN (
    'CONTRACT_DISPATCH', 'PURCHASING_INQUIRY', 'LOGISTICS_LOADING_CANCELLATION', 'SELLER_DISPATCH'
  ));

CREATE UNIQUE INDEX "hr_duties_one_open_seller_dispatch"
  ON "hr_duties" ("sourceId")
  WHERE "sourceType" = 'SELLER_DISPATCH' AND "status" = 'OPEN';
