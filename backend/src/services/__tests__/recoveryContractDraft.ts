import type { Prisma, CrmCustomer } from '@prisma/client';
const fixture = require('../../../../packages/contract-product-graph/src/__tests__/fixtures/remaining-child-chain.json');

export async function makeRecoveryContractDraft(tx: Prisma.TransactionClient, customer: CrmCustomer, departmentId: string, key: string) {
  const project = await tx.projectAddress.create({ data: { customerId: customer.id, address: 'نشانی آزمون' } });
  let serialized = JSON.stringify(fixture);
  for (const [index, catalogId] of [...new Set<string>(fixture.map((p: any) => p.productId))].entries()) {
    const product = await tx.product.create({ data: { code: `${key}-${index}`, name: key, namePersian: key,
      cuttingDimensionCode: 'qa', cuttingDimensionName: 'qa', cuttingDimensionNamePersian: 'آزمون',
      stoneTypeCode: 'qa', stoneTypeName: 'qa', stoneTypeNamePersian: 'آزمون', widthCode: 'qa', widthValue: 40, widthName: 'qa',
      thicknessCode: 'qa', thicknessValue: 2, thicknessName: 'qa', mineCode: 'qa', mineName: 'qa', mineNamePersian: 'آزمون',
      finishCode: 'qa', finishName: 'qa', finishNamePersian: 'آزمون', colorCode: 'qa', colorName: 'qa', colorNamePersian: 'آزمون',
      qualityCode: 'qa', qualityName: 'qa', qualityNamePersian: 'آزمون', images: [] } });
    serialized = serialized.split(catalogId).join(product.id);
  }
  const products = JSON.parse(serialized);
  const contractData = { customerId: customer.id, customer, projectId: project.id, project, products, discount: null };
  const relations = { items: products.map((p: any) => ({ productId: p.productId, productRowId: p.rowId,
    productType: p.productType, quantity: p.quantity, unitPrice: p.pricePerSquareMeter ?? 0, totalPrice: p.totalPrice,
    originalTotalPrice: p.originalTotalPrice, isMandatory: p.isMandatory, mandatoryPercentage: p.mandatoryPercentage })) };
  return { title: key, titlePersian: key, content: [customer.firstName, customer.lastName].filter(Boolean).join(' '), customerId: customer.id, departmentId,
    totalAmount: 23071875, currency: 'تومان', contractData, _relations: relations };
}
