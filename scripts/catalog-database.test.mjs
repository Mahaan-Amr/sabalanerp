import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { PrismaClient } from "@prisma/client";
import { readProductPage } from "../lib/productSearch.ts";

test("admin navigation preserves matching rows, ordering and public price filters", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "inquiry-page-"));
  const file = path.join(dir, "catalog.db");
  const fixture = new DatabaseSync(file);
  fixture.exec(`CREATE TABLE Product (
    id TEXT PRIMARY KEY, rowNumber TEXT NOT NULL UNIQUE, name TEXT NOT NULL,
    description TEXT NOT NULL, listPrice INTEGER, finalPrice INTEGER, discountAvailability TEXT NOT NULL,
    lastDiscountPercent REAL, createdAt DATETIME NOT NULL, updatedAt DATETIME NOT NULL)`);
  const insert = fixture.prepare("INSERT INTO Product VALUES (?, ?, ?, '', NULL, ?, '', NULL, 0, 0)");
  for (let i = 0; i < 215; i++) {
    const id = String(i).padStart(3, "0");
    insert.run(id, id, i % 2 ? "سنگ كرم ۱۲" : "مرمر", i);
  }
  fixture.close();
  const client = new PrismaClient({ datasourceUrl: "file:" + file.replaceAll("\\", "/") });
  try {
    const q = { audience: "admin", query: "12 کرم" };
    const first = await readProductPage(client, q);
    const second = await readProductPage(client, { ...q, after: first.next });
    const third = await readProductPage(client, { ...q, after: second.next });
    const back = await readProductPage(client, { ...q, before: third.previous });
    assert.equal(first.previous, undefined);
    assert.equal(third.next, undefined);
    assert.deepEqual(back.products, second.products);
    assert.deepEqual([...first.products, ...second.products, ...third.products].map(p => Number(p.id)),
      Array.from({ length: 107 }, (_, i) => 2 * i + 1));
    const priced = await readProductPage(client, { audience: "public", query: "کرم۱۲", minPrice: 70, maxPrice: 76 });
    assert.deepEqual(priced.products.map(p => p.id), ["071", "073", "075"]);
  } finally {
    await client.$disconnect();
    rmSync(dir, { recursive: true, force: true });
  }
});
