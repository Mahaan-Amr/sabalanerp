import { longitudinalMetres } from '@sabalanerp/contract-product-graph';
import type { ContractProduct, ContractServiceRow, ContractWizardData, DeliveryProductItem, DeliverySchedule } from '../types/contract.types';
import { getPreparedQuantity, getPreparedUnitDeliveryValue, isPreparedProductType } from './preparedProductUtils';

export const roundDeliveryMetres = (value: number) =>
  Number.isFinite(value) ? Number(longitudinalMetres(value)) : value;

export const normalizeDeliveryMetres = (deliveries: DeliverySchedule[]) => deliveries.map(delivery => ({
  ...delivery,
  products: (delivery.products || []).map(item => {
    if (item.rowType === 'service' || item.unit !== 'meter') return item;
    const quantity = roundDeliveryMetres(item.amount ?? item.quantity);
    return { ...item, amount: quantity, quantity };
  }),
}));

export type DeliveryUnit = NonNullable<DeliveryProductItem['unit']>;

export type DeliveryProductReferenceConflictCode =
  | 'missing-product-index'
  | 'missing-product-row'
  | 'duplicate-product-row-id'
  | 'legacy-product-mismatch'
  | 'non-deliverable-product';

export interface DeliveryProductReferenceConflict {
  code: DeliveryProductReferenceConflictCode;
  deliveryIndex: number;
  productItemIndex: number;
  productRowId?: string;
  productIndex?: number;
  productId?: string;
  quantity: number;
  unit?: DeliveryUnit;
  message: string;
}

export interface DeliveryProductReferenceReconciliation {
  deliveries: DeliverySchedule[];
  conflicts: DeliveryProductReferenceConflict[];
}

export const getDefaultProjectManagerName = (wizardData: ContractWizardData): string =>
  wizardData.project?.projectManagerName || wizardData.customer?.projectManagerName || '';

export const getDefaultDeliveryAddress = (wizardData: ContractWizardData): string =>
  wizardData.project?.address || wizardData.customer?.projectAddresses?.[0]?.address || '';

export const createDeliveryDraft = (wizardData: ContractWizardData): DeliverySchedule => {
  const projectManagerName = getDefaultProjectManagerName(wizardData);

  return {
    deliveryDate: '',
    projectManagerName,
    receiverName: projectManagerName,
    deliveryAddress: getDefaultDeliveryAddress(wizardData),
    driver: '',
    vehicle: '',
    notes: '',
    products: []
  };
};

export const syncDeliveryDefaults = (
  deliveries: DeliverySchedule[],
  wizardData: ContractWizardData
): DeliverySchedule[] => {
  const projectManagerName = getDefaultProjectManagerName(wizardData);
  const deliveryAddress = getDefaultDeliveryAddress(wizardData);

  const withDefaultText = (value: string | undefined, fallback: string): string =>
    value === undefined || value.trim() === '' ? fallback : value;

  return deliveries.map((delivery) => ({
    ...delivery,
    projectManagerName: withDefaultText(delivery.projectManagerName, projectManagerName),
    receiverName: withDefaultText(delivery.receiverName, projectManagerName),
    deliveryAddress: withDefaultText(delivery.deliveryAddress, deliveryAddress)
  }));
};

export const isDeliverableContractProduct = (product: ContractProduct | undefined): boolean => {
  if (!product) return false;
  // Stair layers are manufactured, loaded, and delivered as part of their
  // exact parent stair row. They must never create an independent cargo balance.
  if ((product.meta as any)?.isLayer) return false;
  return !['service', 'standalone-service'].includes(String(product.productType));
};

export const getDeliverableProductEntries = (products: ContractProduct[]): Array<{ product: ContractProduct; productIndex: number }> =>
  products
    .map((product, productIndex) => ({ product, productIndex }))
    .filter(({ product }) => isDeliverableContractProduct(product));

export const isDeliveryItemForProduct = (
  item: DeliveryProductItem,
  product: ContractProduct,
  productIndex: number
): boolean => {
  if (item.rowType === 'service') return false;
  if (item.productRowId) return item.productRowId === product.rowId;
  return item.productIndex === productIndex && item.productId === product.productId;
};

export const reconcileDeliveryProductReferences = (
  products: ContractProduct[],
  deliveries: DeliverySchedule[] = [],
  previousProducts?: ContractProduct[]
): DeliveryProductReferenceReconciliation => {
  const conflicts: DeliveryProductReferenceConflict[] = [];
  const productIndexByRowId = new Map<string, number>();
  const duplicateProductRowIds = new Set<string>();
  products.forEach((product, productIndex) => {
    if (!product.rowId) return;
    if (productIndexByRowId.has(product.rowId)) duplicateProductRowIds.add(product.rowId);
    productIndexByRowId.set(product.rowId, productIndex);
  });

  let reconciledDeliveries = deliveries.map((delivery, deliveryIndex) => ({
    ...delivery,
    products: (delivery.products || []).map((item, productItemIndex) => {
      if (item.rowType === 'service') return item;

      let productIndex: number | undefined;
      let product: ContractProduct | undefined;

      if (item.productRowId) {
        if (duplicateProductRowIds.has(item.productRowId)) {
          conflicts.push({
            code: 'duplicate-product-row-id',
            deliveryIndex,
            productItemIndex,
            productRowId: item.productRowId,
            productIndex: item.productIndex,
            productId: item.productId,
            quantity: item.amount ?? item.quantity,
            unit: item.unit,
            message: `تحویل ${deliveryIndex + 1}: شناسه پایدار محصول بین چند ردیف تکراری است و تخصیص باید بازبینی شود.`
          });
          return item;
        }
        productIndex = productIndexByRowId.get(item.productRowId);
        product = typeof productIndex === 'number' ? products[productIndex] : undefined;
        if (!product) {
          conflicts.push({
            code: 'missing-product-row',
            deliveryIndex,
            productItemIndex,
            productRowId: item.productRowId,
            productIndex: item.productIndex,
            productId: item.productId,
            quantity: item.amount ?? item.quantity,
            unit: item.unit,
            message: `تحویل ${deliveryIndex + 1}: ردیف محصول متصل به این مقدار دیگر در قرارداد وجود ندارد.`
          });
          return item;
        }
      } else {
        if (typeof item.productIndex !== 'number' || !products[item.productIndex]) {
          conflicts.push({
            code: 'missing-product-index',
            deliveryIndex,
            productItemIndex,
            productIndex: item.productIndex,
            productId: item.productId,
            quantity: item.amount ?? item.quantity,
            unit: item.unit,
            message: `تحویل ${deliveryIndex + 1}: مرجع قدیمی محصول معتبر نیست و باید بازبینی شود.`
          });
          return item;
        }

        productIndex = item.productIndex;
        product = products[productIndex];
        if (product.productId !== item.productId) {
          conflicts.push({
            code: 'legacy-product-mismatch',
            deliveryIndex,
            productItemIndex,
            productIndex,
            productId: item.productId,
            quantity: item.amount ?? item.quantity,
            unit: item.unit,
            message: `تحویل ${deliveryIndex + 1}: شناسه محصول ذخیره‌شده با ردیف فعلی قرارداد تطابق ندارد؛ تخصیص خودکار انجام نشد.`
          });
          return item;
        }
        if (!product.rowId || duplicateProductRowIds.has(product.rowId)) {
          conflicts.push({
            code: 'duplicate-product-row-id',
            deliveryIndex,
            productItemIndex,
            productRowId: product.rowId,
            productIndex,
            productId: item.productId,
            quantity: item.amount ?? item.quantity,
            unit: item.unit,
            message: `تحویل ${deliveryIndex + 1}: شناسه پایدار ردیف محصول موجود نیست یا تکراری است و مهاجرت خودکار انجام نشد.`
          });
          return item;
        }
      }

      if (!isDeliverableContractProduct(product)) {
        conflicts.push({
          code: 'non-deliverable-product',
          deliveryIndex,
          productItemIndex,
          productRowId: product.rowId,
          productIndex,
          productId: item.productId,
          quantity: item.amount ?? item.quantity,
          unit: item.unit,
          message: `تحویل ${deliveryIndex + 1}: لایه پله نباید ردیف مستقل تحویل داشته باشد و نیاز به بازبینی دارد.`
        });
        return item;
      }

      const resolvedProductRowId = product.rowId || item.productRowId;
      if (!resolvedProductRowId) {
        conflicts.push({
          code: 'missing-product-row',
          deliveryIndex,
          productItemIndex,
          productIndex,
          productId: item.productId,
          quantity: item.amount ?? item.quantity,
          unit: item.unit,
          message: `تحویل ${deliveryIndex + 1}: ردیف محصول شناسه پایدار ندارد و باید بازبینی شود.`
        });
        return item;
      }

      return {
        ...item,
        productRowId: resolvedProductRowId,
        ...(product.productType === 'longitudinal' && !item.unit ? { unit: 'meter' as const } : {}),
        productIndex,
        productId: product.productId
      };
    })
  }));

  if (previousProducts) {
    const previousProductsByRowId = new Map(
      previousProducts
        .filter((product): product is ContractProduct & { rowId: string } => Boolean(product.rowId))
        .map((product) => [product.rowId, product])
    );
    const amountsEqual = (left: number, right: number): boolean =>
      Math.abs(left - right) <= 1e-9;

    products.forEach((product) => {
      if (!product.rowId) return;
      const previousProduct = previousProductsByRowId.get(product.rowId);
      if (!previousProduct || getDeliveryUnit(previousProduct) !== getDeliveryUnit(product)) return;

      const previousTarget = getDeliveryTargetAmount(previousProduct);
      const nextTarget = getDeliveryTargetAmount(product);
      if (amountsEqual(previousTarget, nextTarget)) return;

      const assignments = reconciledDeliveries.flatMap((delivery, deliveryIndex) =>
        (delivery.products || []).flatMap((item, productItemIndex) =>
          item.rowType !== 'service' && item.productRowId === product.rowId
            ? [{ deliveryIndex, productItemIndex, amount: item.amount ?? item.quantity ?? 0 }]
            : []
        )
      );
      const assignedTotal = assignments.reduce((sum, assignment) => sum + assignment.amount, 0);
      if (!assignments.length || !amountsEqual(assignedTotal, previousTarget)) return;

      let remainingDelta = nextTarget - previousTarget;
      if (remainingDelta > 0) {
        const lastAssignment = assignments[assignments.length - 1];
        reconciledDeliveries = reconciledDeliveries.map((delivery, deliveryIndex) =>
          deliveryIndex !== lastAssignment.deliveryIndex
            ? delivery
            : {
                ...delivery,
                products: (delivery.products || []).map((item, productItemIndex) =>
                  productItemIndex !== lastAssignment.productItemIndex
                    ? item
                    : {
                        ...item,
                        quantity: lastAssignment.amount + remainingDelta,
                        amount: lastAssignment.amount + remainingDelta
                      }
                )
              }
        );
        return;
      }

      remainingDelta = Math.abs(remainingDelta);
      for (let assignmentIndex = assignments.length - 1; assignmentIndex >= 0 && remainingDelta > 0; assignmentIndex -= 1) {
        const assignment = assignments[assignmentIndex];
        const reduction = Math.min(assignment.amount, remainingDelta);
        const nextAmount = assignment.amount - reduction;
        remainingDelta -= reduction;
        reconciledDeliveries = reconciledDeliveries.map((delivery, deliveryIndex) =>
          deliveryIndex !== assignment.deliveryIndex
            ? delivery
            : {
                ...delivery,
                products: (delivery.products || []).flatMap((item, productItemIndex) => {
                  if (productItemIndex !== assignment.productItemIndex) return [item];
                  return nextAmount > 0
                    ? [{ ...item, quantity: nextAmount, amount: nextAmount }]
                    : [];
                })
              }
        );
      }
    });
  }

  return { deliveries: normalizeDeliveryMetres(reconciledDeliveries), conflicts };
};

export const removeInvalidDeliveryProductReference = (
  deliveries: DeliverySchedule[],
  deliveryIndex: number,
  productItemIndex: number
): DeliverySchedule[] => deliveries.map((delivery, currentDeliveryIndex) => {
  if (currentDeliveryIndex !== deliveryIndex) return delivery;
  return {
    ...delivery,
    products: (delivery.products || []).filter((_, currentProductItemIndex) => currentProductItemIndex !== productItemIndex)
  };
});

export const setDeliveryProductAmount = (
  delivery: DeliverySchedule,
  products: ContractProduct[],
  productIndex: number,
  quantity: number
): DeliverySchedule => {
  const product = products[productIndex];
  if (!product?.rowId) return delivery;

  const current = delivery.products || [];
  const unit = getDeliveryUnit(product);
  const normalizedQuantity = Math.max(0, unit === 'meter' ? roundDeliveryMetres(quantity) : quantity);
  const hasExisting = current.some((item) => isDeliveryItemForProduct(item, product, productIndex));
  let nextProducts: DeliveryProductItem[];

  if (normalizedQuantity <= 0) {
    nextProducts = current.filter((item) => !isDeliveryItemForProduct(item, product, productIndex));
  } else if (hasExisting) {
    nextProducts = current.map((item) => isDeliveryItemForProduct(item, product, productIndex)
      ? {
          ...item,
          productRowId: product.rowId,
          productIndex,
          productId: product.productId,
          quantity: normalizedQuantity,
          amount: normalizedQuantity,
          unit
        }
      : item);
  } else {
    nextProducts = [...current, {
      productRowId: product.rowId,
      productIndex,
      productId: product.productId,
      quantity: normalizedQuantity,
      amount: normalizedQuantity,
      unit
    }];
  }

  return { ...delivery, products: nextProducts };
};

export const getSchedulableServiceEntries = (serviceRows: ContractServiceRow[] = []): Array<{ serviceRow: ContractServiceRow; serviceIndex: number }> =>
  serviceRows.map((serviceRow, serviceIndex) => ({ serviceRow, serviceIndex }));

export const getDeliveryUnit = (product: ContractProduct | undefined): DeliveryUnit => {
  if (isPreparedProductType(product?.productType)) return getPreparedUnitDeliveryValue(product?.preparedUnit);
  if (product?.productType === 'longitudinal') return 'meter';
  if (product?.productType === 'slab') return 'squareMeter';
  return 'count';
};

export const getDeliveryUnitLabel = (unit: DeliveryUnit): string => {
  if (unit === 'meter') return 'متر طول';
  if (unit === 'squareMeter') return 'متر مربع';
  if (unit === 'ton') return 'تن';
  return 'عدد';
};

export const getStoredDeliveryUnitLabel = (unit: DeliveryUnit): string => {
  if (unit === 'meter') return 'meter';
  if (unit === 'squareMeter') return 'squareMeter';
  if (unit === 'ton') return 'ton';
  return 'count';
};

export const getDeliveryTargetAmount = (product: ContractProduct): number => {
  const unit = getDeliveryUnit(product);
  if (isPreparedProductType(product.productType)) return getPreparedQuantity(product);
  if (unit === 'meter') {
    if (product.smartCutDerivedQuantity && product.smartCutPlan?.totalRequestedLengthM) {
      return roundDeliveryMetres(product.smartCutPlan.totalRequestedLengthM);
    }
    const count = Number(product.quantity) || 1;
    const length = Number(product.length) || 0;
    const original = product.originalLength;
    if (product.lengthUnit === 'cm' && typeof original === 'number' && original * 100 === length) {
      return Number(longitudinalMetres(original, count > 0 ? count : 1));
    }
    return Number(longitudinalMetres(length, count > 0 ? count : 1, product.lengthUnit === 'm' ? 'm' : 'cm'));
  }
  if (unit === 'squareMeter') return product.squareMeters || 0;
  return product.quantity || 0;
};

// Compare allocations by row, including repeated catalogue products. The final
// check runs after normalization so an old split schedule cannot silently drift.
export function deliveryMetreConflict(products: ContractProduct[], deliveries: DeliverySchedule[]) {
  const totals = new Map<string, number>();
  for (const delivery of deliveries) {
    for (const item of delivery.products) {
      if (item.rowType === 'service' || !item.productRowId || item.unit !== 'meter') continue;
      const amount = roundDeliveryMetres(item.amount ?? item.quantity);
      if (!(amount > 0)) return 'متراژ هر تحویل باید دست‌کم یک سانتی‌متر باشد.';
      totals.set(item.productRowId, roundDeliveryMetres((totals.get(item.productRowId) ?? 0) + amount));
    }
  }
  for (const { product, productIndex } of getDeliverableProductEntries(products)) {
    if (product.productType !== 'longitudinal' || !product.rowId) continue;
    const target = getDeliveryTargetAmount(product);
    const total = totals.get(product.rowId) ?? 0;
    if (total !== target) {
      return `متراژ ردیف ${(productIndex + 1).toLocaleString('fa-IR')} (${product.stoneName}) ${target.toLocaleString('fa-IR')} متر است. جمع تحویل‌ها ${total.toLocaleString('fa-IR')} متر است. برنامهٔ تحویل را اصلاح کنید.`;
    }
  }
}

export const getServiceDeliveryTargetAmount = (serviceRow: ContractServiceRow): number =>
  serviceRow.quantity || 0;
