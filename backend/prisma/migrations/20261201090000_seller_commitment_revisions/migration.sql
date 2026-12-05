CREATE TABLE "seller_commitment_revisions" (
    "sellerId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "month" TEXT NOT NULL CHECK ("month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    "metric" TEXT NOT NULL,
    "revision" INTEGER NOT NULL CHECK ("revision" > 0),
    "targetToman" DECIMAL(18,2) NOT NULL CHECK ("targetToman" > 0),
    "actorId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    "requestId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY ("sellerId", "month", "metric", "revision")
);
CREATE UNIQUE INDEX "seller_commitment_revisions_actorId_requestId_key"
    ON "seller_commitment_revisions"("actorId", "requestId");
