import type { Prisma, Product } from "@prisma/client";

type SearchableProduct = {
  rowNumber: string;
  name: string;
  description?: string | null;
  listPrice?: number | null;
  finalPrice?: number | null;
  discountAvailability?: string | null;
  lastDiscountPercent?: number | null;
};

const persianDigits = "۰۱۲۳۴۵۶۷۸۹";
const arabicDigits = "٠١٢٣٤٥٦٧٨٩";

function toAsciiDigit(digit: string) {
  const persianIndex = persianDigits.indexOf(digit);
  if (persianIndex >= 0) {
    return String(persianIndex);
  }

  const arabicIndex = arabicDigits.indexOf(digit);
  return arabicIndex >= 0 ? String(arabicIndex) : digit;
}

export function normalizeProductSearchText(value: string | number | null | undefined) {
  return String(value ?? "")
    .normalize("NFKC")
    .replace(/[۰-۹٠-٩]/g, toAsciiDigit)
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[ۀة]/g, "ه")
    .replace(/ؤ/g, "و")
    .replace(/إ|أ|آ/g, "ا")
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\u200C\u200D]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLocaleLowerCase("fa-IR");
}

function compact(value: string) {
  return value.replace(/\s+/g, "");
}

function productSearchText(product: SearchableProduct) {
  return [
    product.rowNumber,
    product.name,
    product.description,
    product.finalPrice,
    product.listPrice,
    product.discountAvailability,
    product.lastDiscountPercent,
  ]
    .filter((value) => value !== null && value !== undefined)
    .join(" ");
}

function matchesQuery(query: string) {
  const compactQuery = compact(query);
  const terms = query.split(" ");
  return (product: SearchableProduct) => {
    const text = normalizeProductSearchText(productSearchText(product));
    const compactText = compact(text);
    return text.includes(query) || compactText.includes(compactQuery)
      || terms.every(term => text.includes(term) || compactText.includes(term));
  };
}

type CatalogRequest =
  | { audience: "public"; query: string; minPrice?: number; maxPrice?: number }
  | { audience: "admin"; query: string; after?: string; before?: string };

export async function readProductPage(db: Pick<Prisma.TransactionClient, "product">, request: CatalogRequest) {
  const admin = request.audience === "admin";
  const backwards = admin && Boolean(request.before);
  const ascending = backwards ? "desc" : "asc";
  const orderBy: Prisma.ProductOrderByWithRelationInput[] = admin
    ? [{ updatedAt: backwards ? "asc" : "desc" }, { name: ascending }, { id: ascending }]
    : [{ rowNumber: "asc" }, { name: "asc" }];
  const where: Prisma.ProductWhereInput = {};
  if (!admin && (request.minPrice !== undefined || request.maxPrice !== undefined)) {
    where.finalPrice = { gte: request.minPrice, lte: request.maxPrice };
  }
  const normalized = normalizeProductSearchText(request.query);
  const match = normalized ? matchesQuery(normalized) : undefined;
  const limit = admin ? 51 : 50;
  const take = match ? 100 : limit;
  let cursor = admin ? request.before || request.after : undefined;
  const products: Product[] = [];
  while (products.length < limit) {
    const batch = await db.product.findMany({
      where, orderBy, take, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
    });
    for (const product of batch) {
      if (!match || match(product)) products.push(product);
      if (products.length === limit) break;
    }
    if (batch.length < take) break;
    cursor = batch[batch.length - 1].id;
  }
  const more = products.length > 50;
  if (more) products.pop();
  if (backwards) products.reverse();
  return {
    products,
    previous: admin && (backwards ? more : request.after) ? products[0]?.id : undefined,
    next: admin && (backwards || more) ? products[products.length - 1]?.id : undefined,
  };
}
