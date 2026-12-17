-- Several allocation revisions can cite the same approved price evidence.
-- Keep the unique allocation revision key and all historical pricing rows.
ALTER TABLE partner_allocation_revision_pricing
  DROP CONSTRAINT IF EXISTS "partner_allocation_revision_pricing_pricingIntegrityHash_key";
