-- Keep the deferred check and verify_grouped_allocation_child. Eligibility
-- follows the authorized, confirmed plan rather than a release activation.
CREATE OR REPLACE FUNCTION public.require_active_grouped_allocation_child() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF NEW."parentCommandKey" IS NULL THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.accounting_customer_allocation_intents AS intent
    WHERE intent."idempotencyKey" = NEW."parentCommandKey"
      AND intent."state" = 'COMMITTED'
      AND intent."ownerId" = NEW."createdBy"
      AND intent."commandHash" = NEW."sourcePlanHash"
      AND intent.command -> 'confirmed' = 'true'::jsonb
      AND jsonb_array_length(intent.command -> 'sourceAllocations') = (
        SELECT count(*) FROM public.accounting_settlement_allocations AS child
        WHERE child."parentCommandKey" = NEW."parentCommandKey"
      )
  ) THEN RAISE EXCEPTION 'GROUPED_ALLOCATION_PLAN_INCOMPLETE'; END IF;
  RETURN NULL;
END $$;
