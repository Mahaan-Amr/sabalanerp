import type { PrismaClient } from "@prisma/client";
import type { ProductInput } from "./validation";

const batchSize = 100;

function productChanged(before: ProductInput, after: ProductInput) {
  return before.name !== after.name || before.description !== after.description
    || before.listPrice !== after.listPrice || before.finalPrice !== after.finalPrice
    || before.discountAvailability !== after.discountAvailability
    || before.lastDiscountPercent !== after.lastDiscountPercent;
}

/** Each validated import applies atomically. A replay leaves unchanged rows untouched. */
export async function persistProductImport(prisma: PrismaClient, products: ProductInput[]) {
  if (!products.length) return { created: 0, updated: 0, unchanged: 0 };

  return prisma.$transaction(async (tx) => {
    let created = 0;
    let updated = 0;
    let unchanged = 0;
    for (let offset = 0; offset < products.length; offset += batchSize) {
      const batch = products.slice(offset, offset + batchSize);
      const existing = await tx.product.findMany({ where: { rowNumber: { in: batch.map(row => row.rowNumber) } } });
      const byRowNumber = new Map(existing.map(product => [product.rowNumber, product]));
      const newRows: ProductInput[] = [];
      const changedRows: (ProductInput & { id: string })[] = [];
      for (const row of batch) {
        const before = byRowNumber.get(row.rowNumber);
        if (!before) newRows.push(row);
        else if (productChanged(before, row)) changedRows.push({ ...row, id: before.id });
        else unchanged += 1;
      }
      if (newRows.length) created += (await tx.product.createMany({ data: newRows })).count;
      if (changedRows.length) {
        updated += await tx.$executeRaw`
          UPDATE "Product" AS product
          SET "name" = json_extract(import.value, '$.name'),
            "description" = json_extract(import.value, '$.description'),
            "listPrice" = json_extract(import.value, '$.listPrice'),
            "finalPrice" = json_extract(import.value, '$.finalPrice'),
            "discountAvailability" = json_extract(import.value, '$.discountAvailability'),
            "lastDiscountPercent" = json_extract(import.value, '$.lastDiscountPercent'),
            "updatedAt" = ${new Date()}
          FROM json_each(${JSON.stringify(changedRows)}) AS import
          WHERE product."id" = json_extract(import.value, '$.id')`;
      }
    }
    return { created, updated, unchanged };
  });
}
