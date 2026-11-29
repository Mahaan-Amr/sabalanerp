import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { persistProductImport } from "../lib/product-import.ts";

test("large imports preserve row IDs, replay unchanged rows and roll back earlier batches", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "inquiry-import-"));
  const file = path.join(directory, "inquiry.db");
  const fixture = new DatabaseSync(file);
  fixture.exec(`CREATE TABLE "Product" (
    "id" TEXT PRIMARY KEY, "rowNumber" TEXT NOT NULL UNIQUE, "name" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '', "listPrice" INTEGER, "finalPrice" INTEGER,
    "discountAvailability" TEXT NOT NULL DEFAULT '', "lastDiscountPercent" REAL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" DATETIME NOT NULL)`);
  fixture.close();
  const client = new PrismaClient({ datasourceUrl: "file:" + file.replaceAll("\\", "/") });
  try {
    const products = Array.from({ length: 225 }, (_, index) => ({
      rowNumber: String(index), name: "product-" + index, description: "", listPrice: 10, finalPrice: 15,
      discountAvailability: "ندارد", lastDiscountPercent: null,
    }));
    assert.deepEqual(await persistProductImport(client, products), { created: 225, updated: 0, unchanged: 0 });
    const untouched = await client.product.findUniqueOrThrow({ where: { rowNumber: "1" } });
    const original = await client.product.findUniqueOrThrow({ where: { rowNumber: "0" } });
    products[0].listPrice = 123;
    assert.deepEqual(await persistProductImport(client, products), { created: 0, updated: 1, unchanged: 224 });
    assert.deepEqual(await client.product.findUniqueOrThrow({ where: { rowNumber: "1" } }), untouched);
    const edited = await client.product.findUniqueOrThrow({ where: { rowNumber: "0" } });
    assert.equal(edited.id, original.id);
    assert.equal(edited.listPrice, 123);
    const extra = Array.from({ length: 100 }, (_, index) => ({ ...products[0], rowNumber: "new-" + index }));
    const duplicate = { ...products[0], rowNumber: "conflict" };
    await assert.rejects(persistProductImport(client, [...extra, duplicate, duplicate]));
    assert.equal(await client.product.count(), 225);
  } finally {
    await client.$disconnect();
    rmSync(directory, { recursive: true, force: true });
  }
});
