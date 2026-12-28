-- Preserve the original receipt unit and the evidence for each measured group.
-- Legacy metre entries may have an adjusted single length instead of rows.
ALTER TABLE "project_return_version_items"
  ADD CONSTRAINT "project_return_item_calculation_basis_check"
  CHECK (
    "unit" = 'meter'
    OR ("healthyCalculation" IS NULL AND "damagedCalculation" IS NULL)
    OR (
      "unit" = 'squareMeter'
      AND "configurationKey" <> ''
      AND "effectiveWidthMeters" > 0
      AND "healthyAreaSquareMeters" = "healthyQuantity"
      AND "damagedAreaSquareMeters" = "damagedQuantity"
      AND ("healthyCalculation" IS NULL OR (
        jsonb_typeof("healthyCalculation"->'rows') = 'array'
        AND jsonb_array_length("healthyCalculation"->'rows') > 0
        AND ("healthyCalculation"->>'lengthMeters')::numeric > 0
        AND round(("healthyCalculation"->>'lengthMeters')::numeric * "effectiveWidthMeters", 30) = "healthyQuantity"))
      AND ("damagedCalculation" IS NULL OR (
        jsonb_typeof("damagedCalculation"->'rows') = 'array'
        AND jsonb_array_length("damagedCalculation"->'rows') > 0
        AND ("damagedCalculation"->>'lengthMeters')::numeric > 0
        AND round(("damagedCalculation"->>'lengthMeters')::numeric * "effectiveWidthMeters", 30) = "damagedQuantity"))
    ) IS TRUE
  ) NOT VALID;

ALTER TABLE "project_return_version_items"
  VALIDATE CONSTRAINT "project_return_item_calculation_basis_check";

ALTER TABLE "project_return_version_items"
  DROP CONSTRAINT "project_return_item_calculation_unit_check";
