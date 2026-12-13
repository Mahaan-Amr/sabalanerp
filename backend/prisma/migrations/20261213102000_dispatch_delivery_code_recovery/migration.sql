CREATE TABLE "dispatch_delivery_code_recoveries" (
    "receiptId" TEXT NOT NULL,
    "generation" INTEGER NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "previousPhone" TEXT,
    "phoneNumber" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dispatch_delivery_code_recoveries_pkey" PRIMARY KEY ("receiptId", "generation"),
    CONSTRAINT "dispatch_delivery_code_recoveries_action_check"
        CHECK ("action" IN ('RESEND', 'CORRECT_PHONE')),
    CONSTRAINT "dispatch_delivery_code_recoveries_delivery_fkey"
        FOREIGN KEY ("receiptId", "generation") REFERENCES "dispatch_delivery_code_deliveries"("receiptId", "generation")
        ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TRIGGER "dispatch_delivery_code_recoveries_append_only"
BEFORE UPDATE OR DELETE OR TRUNCATE ON "dispatch_delivery_code_recoveries"
FOR EACH STATEMENT EXECUTE FUNCTION prevent_dispatch_immutable_change();
