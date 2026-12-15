ALTER TABLE "guard_physical_exits"
  ADD COLUMN "method" TEXT NOT NULL DEFAULT 'AUTHORIZED_GUARD',
  ALTER COLUMN "authorizationId" DROP NOT NULL,
  ADD CONSTRAINT "guard_physical_exits_method_authorization_check" CHECK (
    ("method" = 'AUTHORIZED_GUARD' AND "authorizationId" IS NOT NULL)
    OR ("method" = 'MANAGER_RECORDED_PAST_EXIT' AND "authorizationId" IS NULL)
  );
