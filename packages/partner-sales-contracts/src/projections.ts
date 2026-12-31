import { BillingServicesSchema, WholesalePricingBreakdownSchema } from './wholesale-pricing';
import { z } from 'zod';
import { CaseStateSchema, CustomerPaymentPlanSchema, DateSchema, DecimalSchema, DeliverySchema, DisplayPartySchema, CustomerDisplayPartySchema, HashSchema, IdSchema, InstantSchema, MoneySchema, PartnerCustomerConfirmationStateSchema, PartnerPricingStateSchema, PaymentPlanSchema, ProductDisplaySchema, RevisionRefSchema, RevisionSchema, SignedDecimalSchema, TextSchema, TotalsSchema } from './primitives';

// Positive, recursively strict DTOs. Never spread a Prisma entity into these views.
// The internal Case hash is intentionally absent from the public output.
export const CustomerContractOutputSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('CUSTOMER_OUTPUT'),
  contractNumber: IdSchema, revision: RevisionSchema, outputHash: HashSchema,
  status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SIGNED', 'PRINTED', 'CANCELLED']),
  contractDate: DateSchema, seller: DisplayPartySchema, customer: CustomerDisplayPartySchema,
  products: z.array(ProductDisplaySchema.extend({ retailUnitPrice: DecimalSchema,
    productCode: TextSchema.optional(), productType: TextSchema.optional(),
    lengthMeters: DecimalSchema.optional(), widthMeters: DecimalSchema.optional(),
    areaSquareMeters: DecimalSchema.optional(), count: DecimalSchema.optional(),
    retailMaterialAmount: DecimalSchema.optional(), retailServices: BillingServicesSchema.optional(), retailLineTotal: DecimalSchema.optional() }).strict()).min(1),
  project: z.object({ title: TextSchema, address: TextSchema.optional(), managerName: TextSchema.optional() }).strict().optional(),
  totals: TotalsSchema, customerPaymentPlan: CustomerPaymentPlanSchema, deliveries: z.array(DeliverySchema),
  legalText: TextSchema, signatures: z.array(z.object({ name: TextSchema, signedAt: TextSchema }).strict()),
  confirmation: z.enum(['NOT_SENT', 'PENDING', 'VERIFIED', 'INVALIDATED']),
}).strict();
export type CustomerContractOutput = z.infer<typeof CustomerContractOutputSchema>;

// INTERNAL session evidence. Public/PDF consumers receive content only, not this wrapper.
export const CustomerOutputSnapshotSchema = z.object({
  schemaVersion: z.literal(1), snapshotId: IdSchema, owner: RevisionRefSchema,
  normalizedRecipient: z.string().regex(/^\+[1-9]\d{7,14}$/), createdAt: InstantSchema, expiresAt: InstantSchema,
  content: CustomerContractOutputSchema,
}).strict().refine(snapshot => snapshot.owner.revision === snapshot.content.revision && snapshot.createdAt < snapshot.expiresAt);

export const PartnerCaseViewSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('PARTNER_CASE'), owner: RevisionRefSchema,
  caseNumber: IdSchema, trackingNumber: z.number().int().positive().optional(),
  customerContractNumber: IdSchema.optional(), state: CaseStateSchema,
  pricingState: PartnerPricingStateSchema.default('READY_TO_FINALIZE'),
  preparationCompleted: z.boolean().optional(),
  commercialFlowVersion: z.literal(1).optional(),
  customerConfirmationState: PartnerCustomerConfirmationStateSchema.default('NOT_SENT'),
  catalogLayerRates: z.array(z.object({ parentProductRowId: IdSchema, layerTitle: TextSchema,
    layerUnit: z.enum(['set', 'physicalPiece', 'meter', 'squareMeter']),
    rateToman: DecimalSchema }).strict()).optional(),
  products: z.array(ProductDisplaySchema.extend({ wholesaleUnitPrice: DecimalSchema.optional(), wholesalePricing: WholesalePricingBreakdownSchema.optional(), retailUnitPrice: DecimalSchema }).strict()),
  retailTotals: TotalsSchema, sabalanTotals: TotalsSchema.optional(), resaleDifference: SignedDecimalSchema.optional(),
  customerPaymentPlan: CustomerPaymentPlanSchema, sabalanPaymentPlan: PaymentPlanSchema.optional(), deliveries: z.array(DeliverySchema),
}).strict().superRefine((value, context) => {
  const hasCompletePricing = value.products.every(product => product.wholesaleUnitPrice !== undefined) &&
    value.sabalanTotals !== undefined && value.resaleDifference !== undefined && value.sabalanPaymentPlan !== undefined;
  if ((value.pricingState === 'READY_TO_FINALIZE') !== hasCompletePricing) context.addIssue({ code: z.ZodIssueCode.custom,
    message: 'Ready Partner pricing requires complete Sabalan economics; unpriced drafts must not expose them' });
});
export const SabalanInternalRecordViewSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('ACCOUNTING'), sourceKind: z.literal('SABALAN_TO_PARTNER'),
  owner: RevisionRefSchema, recordId: IdSchema, recordNumber: IdSchema, caseNumber: IdSchema, customerContractNumber: IdSchema,
  commercialAccountId: IdSchema, debtor: DisplayPartySchema, state: CaseStateSchema,
  products: z.array(ProductDisplaySchema.extend({ wholesaleUnitPrice: DecimalSchema, wholesaleLineTotal: DecimalSchema.optional(), wholesalePricing: WholesalePricingBreakdownSchema.optional(), approvalEvidenceId: IdSchema.optional(), serviceRateEvidenceId: HashSchema.optional(), productType: TextSchema.optional() }).strict().refine(row => row.productType === 'service'
    ? Boolean(row.serviceRateEvidenceId) && !row.approvalEvidenceId
    : Boolean(row.approvalEvidenceId) && !row.serviceRateEvidenceId, 'Stone rows require approval; independent services require catalog rate evidence')),
  totals: TotalsSchema, sabalanPaymentPlan: PaymentPlanSchema,
}).strict();
export const FulfillmentViewSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('FULFILLMENT'), sourceKind: z.literal('SABALAN_TO_PARTNER'),
  owner: RevisionRefSchema, recordId: IdSchema, mode: z.literal('DIRECT_TO_CUSTOMER'),
  products: z.array(ProductDisplaySchema), deliveries: z.array(DeliverySchema),
}).strict();
export const PartnerAccountViewSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('PARTNER_ACCOUNT'), partnerSellerId: IdSchema,
  purchases: z.array(z.object({ owner: RevisionRefSchema, caseNumber: IdSchema,
    trackingNumber: z.number().int().positive().optional(), amount: MoneySchema,
    sabalanPaymentPlan: PaymentPlanSchema, received: MoneySchema, balance: MoneySchema,
    status: z.enum(['AWAITING_REVIEW', 'PAYABLE', 'PARTIALLY_PAID', 'SETTLED', 'VOIDED']),
  }).strict()),
}).strict();
export const DuplicateCustomerMatchSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('DUPLICATE_MATCH'), matchReference: IdSchema,
  displayName: TextSchema, personType: z.enum(['NATURAL', 'LEGAL']), city: TextSchema,
  // Administrative transfers may originate from a customer with no phone witness.
  maskedWitness: z.union([z.string().regex(/^\*{4,}\d{4}$/), z.literal('ثبت‌نشده')]),
}).strict();
export type DuplicateCustomerMatch = z.infer<typeof DuplicateCustomerMatchSchema>;
export const PartnerProfileViewSchema = z.object({
  schemaVersion: z.literal(1), purpose: z.literal('ONBOARDING'), profileId: IdSchema, revision: RevisionSchema,
  partnerSellerId: IdSchema, status: z.enum(['PENDING', 'ACTIVE', 'SUSPENDED', 'TERMINATED']),
  identityVerified: z.boolean(), commercialTermsReady: z.boolean(), creditTermsReady: z.boolean(), responderReady: z.boolean(),
  conversionCleared: z.boolean(), cohortReady: z.boolean(),
}).strict();
export type PartnerCaseView = z.infer<typeof PartnerCaseViewSchema>;
export type SabalanInternalRecordView = z.infer<typeof SabalanInternalRecordViewSchema>;
export type FulfillmentView = z.infer<typeof FulfillmentViewSchema>;
export type PartnerAccountView = z.infer<typeof PartnerAccountViewSchema>;
export type PartnerProfileView = z.infer<typeof PartnerProfileViewSchema>;
