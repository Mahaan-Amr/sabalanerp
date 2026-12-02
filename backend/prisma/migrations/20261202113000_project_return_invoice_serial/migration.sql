CREATE SEQUENCE project_return_invoice_serial_seq AS BIGINT START WITH 1;
ALTER TABLE "project_return_invoice_pdfs" ADD COLUMN "serial" BIGINT;
ALTER SEQUENCE project_return_invoice_serial_seq OWNED BY "project_return_invoice_pdfs"."serial";
CREATE UNIQUE INDEX "project_return_invoice_pdfs_serial_key" ON "project_return_invoice_pdfs"("serial");
