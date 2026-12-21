ALTER TABLE accounting_commercial_customer_invoices
  ADD COLUMN "dispatchInvoiceId" text REFERENCES sales_dispatch_invoices(id) ON UPDATE RESTRICT ON DELETE RESTRICT;
CREATE UNIQUE INDEX "dispatch_invoice_contract_posting"
  ON accounting_commercial_customer_invoices ("dispatchInvoiceId", "contractId");
CREATE UNIQUE INDEX "dispatch_exit_contract_posting"
  ON accounting_commercial_customer_invoices ("controlEvidenceId", "contractId") WHERE "dispatchInvoiceId" IS NOT NULL;
