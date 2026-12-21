import assert from 'node:assert/strict';
import test from 'node:test';
import { customerExitedSales } from '../customerExitedSales';

test('sales follow distinct exits, signed corrections and active gross credit notes', async () => {
  const at = new Date('2026-10-10');
  const exit = {id:'item',invoiceId:'sale',kind:'RECEIVABLE',originalRials:1000n,occurredAt:at,
    invoiceNumber:'10',controlEvidence:{type:'GUARD_EXIT'}};
  const account = {profile:{id:'customer'},activityItems:[exit,exit,
    {...exit,invoiceId:'pending',controlEvidence:{type:'OTHER'}},
    {...exit,id:'adjustment',invoiceId:null,correctionInvoiceId:'sale',kind:'CREDIT',originalRials:10n},
    {...exit,id:'credit',invoiceId:'return',kind:'CREDIT',originalRials:45n},
    {...exit,id:'cancelled',invoiceId:'void',kind:'CREDIT'},
    {...exit,id:'reverse',invoiceId:null,sourceKind:'PROJECT_RETURN_REVERSAL'}],
    creditAllocations:[{creditItemId:'cancelled',lines:[{openItemId:'reverse'}]}]};
  const tx = {accountingCommercialCustomerInvoice:{findMany:async ({where}:{
    where:{profileId:string;referenceInvoiceId:{in:string[]};status:string}
  }) => {
    assert.equal(where.profileId,'customer');
    assert.equal(where.status,'CREDIT_NOTE');
    assert.deepEqual(where.referenceInvoiceId.in,['sale']);
    return ['return','void'].map(id=>({id,number:id,issuedAt:at,grossRials:90,referenceInvoiceId:'sale'}));
  }}};
  const rows = await customerExitedSales(tx as unknown as Parameters<typeof customerExitedSales>[0],
    account as unknown as Parameters<typeof customerExitedSales>[1],at);
  assert.deepEqual(rows.map(row=>row.amountRials),['1000','-10','-90']);
});
