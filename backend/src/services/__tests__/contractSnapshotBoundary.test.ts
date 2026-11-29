import assert from 'node:assert/strict';
import {
  buildAccountingContractSourceSnapshot,
  sanitizeContractDataCustomerSnapshot,
} from '../contractSnapshotBoundary';

const customerWithCrmHistory = {
  id: 'customer-1',
  firstName: 'فریبا',
  lastName: 'پور شهید',
  companyName: 'سنگ سبلان',
  nationalCode: '0012345678',
  homeNumber: '02100000000',
  customFields: { economicCode: '411111111111', liveCrmScore: 99 },
  primaryContact: {
    id: 'contact-1',
    mobile: '09120000000',
    communicationHistory: [{ body: 'must not be snapshotted' }],
    customer: { salesContracts: [{ id: 'nested-contract' }] },
  },
  phoneNumbers: [{
    id: 'phone-1',
    number: '09120000000',
    type: 'mobile',
    isPrimary: true,
    customer: { salesContracts: [{ id: 'nested-through-phone' }] },
  }],
  projectAddresses: [{ id: 'project-1', address: 'تهران', projectName: 'پروژه اصلی' }],
  salesContracts: [{
    id: 'previous-contract',
    contractData: {
      customer: {
        id: 'customer-1',
        salesContracts: [{ id: 'older-contract' }],
      },
    },
  }],
  leads: [{ id: 'lead-1' }],
  communications: [{ id: 'communication-1' }],
  potentialProjects: [{ id: 'potential-project-1' }],
  contacts: [{ id: 'contact-2' }],
  ownerUser: { id: 'seller-1' },
  _count: { salesContracts: 8 },
};

const contractData = {
  customerId: 'customer-1',
  customer: customerWithCrmHistory,
  project: { id: 'project-1', address: 'تهران' },
  products: [{ rowId: 'row-1', productId: 'product-1', totalPrice: 100 }],
  deliveries: [{ id: 'delivery-1', products: [{ productRowId: 'row-1', quantity: 1 }] }],
  payment: { currency: 'تومان', totalContractAmount: 100 },
};

const sanitized = sanitizeContractDataCustomerSnapshot(contractData) as any;

assert.deepEqual(sanitized.customer, {
  id: 'customer-1',
  firstName: 'فریبا',
  lastName: 'پور شهید',
  companyName: 'سنگ سبلان',
  nationalCode: '0012345678',
  homeNumber: '02100000000',
  customFields: { economicCode: '411111111111' },
  primaryContact: { id: 'contact-1', mobile: '09120000000' },
  phoneNumbers: [{ id: 'phone-1', number: '09120000000', type: 'mobile', isPrimary: true }],
});
assert.equal(sanitized.customer.projectAddresses, undefined);
assert.equal(sanitized.customer.customFields.liveCrmScore, undefined);
assert.deepEqual(sanitized.products, contractData.products);
assert.deepEqual(sanitized.deliveries, contractData.deliveries);
assert.deepEqual(sanitized.payment, contractData.payment);
assert.equal(customerWithCrmHistory.salesContracts.length, 1, 'the caller-owned input must remain unchanged');

const source = buildAccountingContractSourceSnapshot({
  id: 'contract-1',
  contractNumber: '100285',
  partnerCaseId: null,
  customerId: 'customer-1',
  contractData,
  items: [{ id: 'item-1', productRowId: 'row-1', totalPrice: 100 }],
  deliveries: [{ id: 'persisted-delivery-1', products: [{ productRowId: 'row-1', quantity: 1 }] }],
  payments: [{ id: 'payment-1', totalAmount: 100 }],
});

assert.equal(source.id, 'contract-1');
assert.equal(Object.prototype.hasOwnProperty.call(source, 'partnerCaseId'), false);
assert.deepEqual(source.items, [{ id: 'item-1', productRowId: 'row-1', totalPrice: 100 }]);
assert.deepEqual(source.deliveries, [{ id: 'persisted-delivery-1', products: [{ productRowId: 'row-1', quantity: 1 }] }]);
assert.deepEqual(source.payments, [{ id: 'payment-1', totalAmount: 100 }]);
assert.equal((source.contractData as any).customer.salesContracts, undefined);
assert.deepEqual((source.contractData as any).products, contractData.products);

const partnerOwnedSource = buildAccountingContractSourceSnapshot({
  id: 'partner-customer-contract',
  partnerCaseId: 'partner-case-1',
  contractData,
});
assert.equal((partnerOwnedSource as any).partnerCaseId, 'partner-case-1', 'non-null Partner ownership must remain visible');

const productGraphState = {
  schemaVersion: 1,
  revision: 12,
  graph: { rows: [{ productRowId: 'row-1', pricing: { totalAmountToman: '100' } }] },
  policySnapshot: { rounding: 'rounding-v2' },
  inputHash: 'input-12',
  resultHash: 'result-12',
};
const productGraphAudits = Array.from({ length: 12 }, (_, index) => ({
  commandId: `writer-${index + 1}`,
  command: { kind: 'canonical-wizard-save', writerVersion: 1 },
  resultRevision: index + 1,
  inputHash: `input-${index + 1}`,
  resultHash: `result-${index + 1}`,
  resultGraph: { supportingEvidence: 'x'.repeat(1_000_000) },
}));
const auditHeavyContract = {
  ...source,
  productGraphState,
  productGraphAudits,
};
const snapshotWithCurrentGraph = buildAccountingContractSourceSnapshot(auditHeavyContract);

assert.deepEqual(snapshotWithCurrentGraph.productGraphState, productGraphState);
assert.equal(Object.prototype.hasOwnProperty.call(snapshotWithCurrentGraph, 'productGraphAudits'), false);
assert(Buffer.byteLength(JSON.stringify(snapshotWithCurrentGraph), 'utf8') < 10_000);
assert.equal(auditHeavyContract.productGraphAudits.length, 12);
assert.equal(auditHeavyContract.productGraphAudits[11].commandId, 'writer-12');

console.log('contract and accounting snapshots exclude recursive CRM navigation data and graph audit history: ok');
