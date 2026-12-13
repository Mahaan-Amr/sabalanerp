BEGIN;

CREATE TABLE "dispatch_delivery_admission_fences" (
    "driverKey" TEXT PRIMARY KEY,
    "revision" BIGINT NOT NULL DEFAULT 0
);

CREATE FUNCTION mark_dispatch_delivery_admission_block() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    stable_driver_key TEXT;
BEGIN
    IF NEW.status <> 'PENDING' OR NEW."admissionOverrideAt" IS NOT NULL THEN
        RETURN NEW;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF OLD.status = 'PENDING' THEN
            RETURN NEW;
        END IF;
    END IF;

    SELECT CASE turn."driverSource"
        WHEN 'INTERNAL' THEN 'INTERNAL:' || turn."internalDriverId"
        WHEN 'EXTERNAL' THEN 'EXTERNAL:' || turn."externalDriverId"
    END INTO stable_driver_key
    FROM "guard_driver_queue_turns" turn
    WHERE turn.id = COALESCE(
        (SELECT "queueTurnId" FROM "guard_physical_exits" WHERE id = NEW."physicalExitId"),
        (SELECT "queueTurnId" FROM "manual_outage_exits"
         WHERE id = NEW."manualOutageExitId" AND status = 'REGISTERED')
    );

    IF stable_driver_key IS NOT NULL THEN
        INSERT INTO "dispatch_delivery_admission_fences" ("driverKey") VALUES (stable_driver_key)
        ON CONFLICT ("driverKey") DO UPDATE SET "revision" = "dispatch_delivery_admission_fences"."revision" + 1;
    END IF;
    RETURN NEW;
END $$;

CREATE TRIGGER "dispatch_delivery_receipt_admission_block"
AFTER INSERT OR UPDATE OF status ON "dispatch_delivery_receipts"
FOR EACH ROW EXECUTE FUNCTION mark_dispatch_delivery_admission_block();

COMMIT;
