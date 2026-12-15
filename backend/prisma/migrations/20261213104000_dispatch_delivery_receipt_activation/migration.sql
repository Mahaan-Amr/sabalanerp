CREATE TABLE "dispatch_delivery_receipt_activation" (
    "id" INTEGER NOT NULL,
    "effectiveAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "dispatch_delivery_receipt_activation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dispatch_delivery_receipt_activation_singleton" CHECK ("id" = 1)
);
