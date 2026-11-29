-- Allow the current accounting-absence dispatch duty only for the active owner of the finalized Partner loading.
CREATE OR REPLACE FUNCTION partner_reject_incompatible_persona() RETURNS trigger AS $$
DECLARE
  subject_id text;
  irreversible_at timestamptz;
  profile_state text;
  partner_technical_session boolean := false;
  partner_pricing_result_duty boolean := false;
  partner_commercial_edit_duty boolean := false;
  partner_seller_dispatch_duty boolean := false;
BEGIN
  IF TG_TABLE_NAME = 'workspace_permissions' OR TG_TABLE_NAME = 'feature_permissions' THEN
    IF NOT NEW."isActive" OR (NEW."expiresAt" IS NOT NULL AND NEW."expiresAt" <= clock_timestamp()) THEN RETURN NEW; END IF;
    subject_id := NEW."userId";
  ELSIF TG_TABLE_NAME = 'effective_action_grants' THEN
    IF NEW."subjectUserId" IS NULL OR NEW.domain = 'PARTNER' OR NEW.effect <> 'ALLOW' OR NEW."revokedAt" IS NOT NULL
       OR (NEW."expiresAt" IS NOT NULL AND NEW."expiresAt" <= clock_timestamp()) THEN RETURN NEW; END IF;
    subject_id := NEW."subjectUserId";
  ELSIF TG_TABLE_NAME = 'sales_contracts' THEN
    IF NEW."partnerKind" = 'PARTNER_CUSTOMER' OR NEW."isInactive"
       OR NEW.status::text NOT IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SIGNED', 'PRINTED') THEN RETURN NEW; END IF;
    subject_id := NEW."responsibleSellerId";
  ELSIF TG_TABLE_NAME = 'sales_contract_edit_sessions' THEN
    subject_id := NEW."ownerUserId";
    partner_technical_session := (to_jsonb(NEW)->>'purpose' = 'PARTNER_TECHNICAL'
      AND (
        NEW."contractId" IS NULL
        OR (
          NEW.recovery->>'kind' = 'partner-technical-recovery'
          AND EXISTS (
            SELECT 1 FROM sales_contracts contract
            WHERE contract.id = NEW."contractId"
              AND contract."partnerKind" = 'PARTNER_CUSTOMER'
              AND contract."responsibleSellerId" = NEW."ownerUserId"
              AND contract."partnerCaseId" = NEW.recovery->>'partnerCaseId'
          )
        )
      ));
  ELSIF TG_TABLE_NAME = 'hr_duties' THEN
    IF NEW.status <> 'OPEN' OR NEW."currentAssigneeUserId" IS NULL THEN RETURN NEW; END IF;
    subject_id := NEW."currentAssigneeUserId";
    IF NEW."sourceType" = 'PARTNER_PRICING'
       AND NEW."sourceActionCode" = 'PARTNER_PRICE_RESULT'
       AND NEW."destinationWorkspaceCode" = 'SALES' THEN
      SELECT EXISTS (
        SELECT 1
        FROM partner_inquiries inquiry
        JOIN partner_profiles profile ON profile.id = inquiry."profileId"
        WHERE inquiry.id = NEW."sourceId"
          AND profile."userId" = subject_id
          AND profile.state::text = 'ACTIVE'
      ) INTO partner_pricing_result_duty;
    END IF;
    IF NEW."sourceType" = 'SALES_CONTRACT_CORRECTION'
       AND NEW."sourceActionCode" = 'SALES_EDIT_CONTRACT_CORRECTION'
       AND NEW."destinationWorkspaceCode" = 'SALES' THEN
      SELECT EXISTS (
        SELECT 1 FROM accounting_correction_requests correction
        JOIN sales_contracts contract ON contract.id = correction."contractId"
        JOIN partner_sale_cases partner_case ON partner_case.id = contract."partnerCaseId"
        JOIN partner_profiles profile ON profile.id = partner_case."profileId"
        WHERE correction.id = NEW."sourceId" AND correction.status = 'APPROVED_FOR_SALES_EDIT'
          AND correction."dutySourceVersion" = NEW."sourceVersion"
          AND contract."partnerKind" = 'PARTNER_CUSTOMER'
          AND contract."responsibleSellerId" = subject_id AND NOT contract."isInactive"
          AND profile."userId" = subject_id AND profile.state::text = 'ACTIVE'
      ) INTO partner_commercial_edit_duty;
    END IF;
    IF NEW."sourceType" = 'SELLER_DISPATCH'
       AND NEW."sourceActionCode" = 'SELLER_DISPATCH_REVIEW'
       AND NEW."envelopeCode" = 'SELLER_DISPATCH_REVIEW'
       AND NEW."envelopeVersion" = 1
       AND NEW."destinationWorkspaceCode" = 'SALES'
       AND NEW."destinationQueueCode" = 'SELLER_DISPATCH_REVIEW'
       AND NEW."stableKey" = 'SELLER_DISPATCH:' || NEW."sourceId" || ':' || NEW."sourceVersion"::text THEN
      SELECT EXISTS (
        SELECT 1
        FROM logistics_loadings loading
        JOIN partner_sale_cases partner_case ON partner_case.id = loading."partnerCaseId"
        JOIN partner_profiles profile ON profile.id = partner_case."profileId"
        JOIN accounting_dispatch_continuity continuity
          ON continuity.id = 'company' AND continuity.revision = NEW."sourceVersion"
        WHERE loading.id = NEW."sourceId"
          AND loading."sourceKind" = 'PARTNER_CASE'
          AND loading.status = 'FINALIZED'
          AND profile."userId" = subject_id AND profile.state::text = 'ACTIVE'
          AND continuity."activatedAt" IS NOT NULL
      ) INTO partner_seller_dispatch_duty;
    END IF;
  ELSIF TG_TABLE_NAME = 'accounting_correction_requests' THEN
    IF NEW.status <> 'OPEN' OR NEW."assignedToUserId" IS NULL THEN RETURN NEW; END IF;
    subject_id := NEW."assignedToUserId";
  ELSIF TG_TABLE_NAME IN ('partner_profile_responder_assignments', 'partner_inquiry_assignments') THEN
    subject_id := NEW."responderId";
  ELSIF TG_TABLE_NAME = 'users' THEN
    IF NEW.role::text = 'USER' THEN RETURN NEW; END IF;
    subject_id := NEW.id;
  ELSE
    RAISE EXCEPTION 'unsupported Partner persona guard table';
  END IF;

  SELECT "irreversibleAt", state::text INTO irreversible_at, profile_state
    FROM partner_profiles WHERE "userId" = subject_id FOR UPDATE;
  IF irreversible_at IS NOT NULL THEN
    IF partner_technical_session AND profile_state = 'ACTIVE' THEN RETURN NEW; END IF;
    IF partner_commercial_edit_duty AND profile_state = 'ACTIVE' THEN RETURN NEW; END IF;
    IF partner_pricing_result_duty AND profile_state = 'ACTIVE' THEN RETURN NEW; END IF;
    IF partner_seller_dispatch_duty AND profile_state = 'ACTIVE' THEN RETURN NEW; END IF;
    RAISE EXCEPTION 'incompatible authority or responsibility for irreversible Partner persona'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
