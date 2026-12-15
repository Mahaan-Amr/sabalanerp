CREATE TABLE "sales_invoice_buyer_confirmations" (
    "id" TEXT NOT NULL,
    "invoiceId" TEXT NOT NULL,
    "initialSmsIntentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "phoneNumber" TEXT NOT NULL,
    "linkExpiresAt" TIMESTAMP(3) NOT NULL,
    "codeExpiresAt" TIMESTAMP(3) NOT NULL,
    "codeGeneration" INTEGER NOT NULL DEFAULT 0,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastRequestedAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "discrepancy" TEXT,
    CONSTRAINT "sales_invoice_buyer_confirmations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "sales_invoice_buyer_confirmations_invoiceId_key"
    ON "sales_invoice_buyer_confirmations"("invoiceId");
CREATE UNIQUE INDEX "sales_invoice_buyer_confirmations_initialSmsIntentId_key"
    ON "sales_invoice_buyer_confirmations"("initialSmsIntentId");
CREATE UNIQUE INDEX "sales_invoice_buyer_confirmations_tokenHash_key"
    ON "sales_invoice_buyer_confirmations"("tokenHash");

ALTER TABLE "sales_invoice_buyer_confirmations" ADD CONSTRAINT "sales_invoice_buyer_confirmations_invoiceId_fkey"
    FOREIGN KEY ("invoiceId") REFERENCES "sales_dispatch_invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sales_invoice_buyer_confirmations" ADD CONSTRAINT "sales_invoice_buyer_confirmations_initialSmsIntentId_fkey"
    FOREIGN KEY ("initialSmsIntentId") REFERENCES "dispatch_buyer_sms_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
