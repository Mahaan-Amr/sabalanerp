CREATE TABLE "seller_commitment_bulk_requests" (
    "actorId" TEXT NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "requestId" TEXT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    PRIMARY KEY ("actorId", "requestId")
);
