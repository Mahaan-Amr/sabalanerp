import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

export async function createDispatchInvoiceProduct(tx: Prisma.TransactionClient) {
  const department = await tx.department.create({ data: { name: randomUUID(), namePersian: randomUUID() } });
  const product = await tx.product.create({ data: {
    code: randomUUID(), name: "test", namePersian: "آزمایشی", cuttingDimensionCode: "1",
    cuttingDimensionName: "test", cuttingDimensionNamePersian: "آزمایشی",
    stoneTypeCode: "1", stoneTypeName: "test", stoneTypeNamePersian: "آزمایشی",
    widthCode: "1", widthValue: 40, widthName: "40", thicknessCode: "1", thicknessValue: 2, thicknessName: "2",
    mineCode: "1", mineName: "test", mineNamePersian: "آزمایشی", finishCode: "1",
    finishName: "test", finishNamePersian: "آزمایشی", colorCode: "1", colorName: "test", colorNamePersian: "آزمایشی",
    qualityCode: "1", qualityName: "test", qualityNamePersian: "آزمایشی", images: [],
  } });
  return { department, product };
}
