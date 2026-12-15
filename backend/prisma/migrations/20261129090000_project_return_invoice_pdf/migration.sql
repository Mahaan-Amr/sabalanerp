CREATE TABLE "project_return_invoice_pdfs" (
    "draftId" TEXT NOT NULL PRIMARY KEY,
    "issuedAt" TIMESTAMP(3) NOT NULL,
    "bytes" BYTEA NOT NULL,
    CONSTRAINT "project_return_invoice_pdfs_draftId_fkey" FOREIGN KEY ("draftId")
        REFERENCES "project_return_allocation_drafts"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
