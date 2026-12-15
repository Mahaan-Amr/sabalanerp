ALTER TABLE "project_return_version_items"
    ADD COLUMN "configurationKey" TEXT NOT NULL DEFAULT '',
    ADD COLUMN "productDetails" JSONB;

CREATE UNIQUE INDEX "project_return_version_items_configuration_key"
    ON "project_return_version_items"("versionId", "productId", "unit", "configurationKey");

DROP INDEX "project_return_version_items_versionId_productId_unit_key";
