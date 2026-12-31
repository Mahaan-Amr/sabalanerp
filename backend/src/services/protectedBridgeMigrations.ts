import { isDeepStrictEqual } from 'node:util';
import { verifiedQaCatalogOrigin } from './restoredQaCatalog';
import { syntheticIdentity, seedDigest } from './syntheticMaintenanceIdentity';
import { nativeAccountingAuthority } from './nativeAccountingAuthority';
import fs from 'node:fs';
import { protectedMigrationDirectory } from './protectedMigrationDirectory';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { configuredProtectedDatabaseRoleRecovery } from './protectedDatabaseRoleRecovery';
import { assertRuntimeControlOwnership } from './runtimeControlOwnership';
import {
  type CatalogDatabaseIdentity, type CatalogProjection, type ProtectedCatalogSource,
  LEGACY_CATALOG_RECEIPT, LOGICAL_CATALOG_RECEIPT, catalogHash,
  isCatalogDatabaseIdentity, legacyRestoredCatalogHash, logicalCatalogHash, physicalColumnMap,
  readProtectedCatalogRestore, sameCatalogDatabase,
} from './protectedCatalogPortability';

const known = {
  '20261014120000_hr_vehicle_assignment_plans': {
    sha256: 'c0dea142d206b5538fd81c98961aaf86926c999cdd8fb722e0aab3d72ab23289', statements: 4,
    tables: ['driver_vehicle_assignment_plans'], functions: [] as string[],
  },
} as const;
export const protectedBridgeMigrationNames: readonly string[] = Object.freeze(Object.keys(known));
const pickupSourceName = '20261116100000_customer_pickup_driver_source';
const pickupDispatchName = '20261116100100_customer_pickup_dispatch';
const personalPickupSourceName = '20261118120000_personal_pickup_source';
const personalPickupDispatchName = '20261118120100_personal_pickup_dispatch';
const customerCardInsertName = '20261120120000_grant_runtime_customer_card_insert';
const retireAttachmentScanStatusName = '20261117120000_retire_attachment_scan_status';
const partnerReadinessProjectionName = '20261117160000_partner_release_readiness_completed_projection';
const allocationControllerTransitionName = '20261116133000_customer_allocation_controller_transition';
const protectPartnerNumberReservationName = '20261120121000_protect_partner_number_reservation';
const runtimeDisclosureRevisionName = '20261120122000_protect_runtime_disclosure_revision';
const runtimeReferenceRowLocksName = '20261120123000_protect_runtime_reference_row_locks';
const runtimeDispatchPermissionsName = '20261120124000_runtime_dispatch_permissions';
const runtimeDriverAssignmentName = '20261120125000_runtime_driver_assignment_permissions';
const runtimePartnerReceiptName = '20261120126000_runtime_partner_receipt_permissions';
const runtimePartnerInquiryEvidenceName = '20261120127000_runtime_partner_inquiry_evidence_locks';
const stoneReceiptName = '20261123110000_stone_return_receipts';
const stoneDraftName = '20261123111000_stone_return_allocation_drafts';
const sepidarInvoiceName = '20261123130000_sepidar_dispatch_invoices';
const excessShipmentName = '20261123130000_stone_excess_shipment_return';
const stoneFinalizationName = '20261123140000_stone_return_finalizations';
const neutralNormalSideName = '20261125110000_accounting_neutral_normal_side';
const projectReturnGuardAdmissionName = '20261125110000_project_return_guard_admission';
const sepidarOpeningAdmissionName = '20261125112000_sepidar_customer_opening_admission';
const projectReturnGuardReleaseName = '20261125140000_project_return_guard_release';
const sepidarChequeAnchorsName = '20261125142000_sepidar_opening_cheque_anchors';
const projectReturnVersionImmutabilityName = '20261125180000_project_return_version_immutability';
const sepidarChequeRuntimeName = '20261127121000_sepidar_cheque_anchor_runtime_permissions';
const sepidarChequeBatchName = '20261127120000_sepidar_cheque_batch_admission';
const projectReturnInvoicePdfName = '20261129090000_project_return_invoice_pdf';
const dashboardInvoiceLineBatchName = '20261129120000_accounting_dashboard_invoice_line_insert_batch';
const dashboardContractChildBatchName = '20261129121000_accounting_dashboard_contract_child_insert_batch';
const dashboardContractChildUpdateDeleteName = '20261129122000_accounting_dashboard_contract_child_update_delete_batch';
const partnerServicePairIdentityName = '20261129122000_partner_service_pair_identity_join';
const performanceRetentionScheduleName = '20261129123000_performance_retention_assessment_schedule';
const queueHiringInvitationSmsName = '20261129123000_queue_hiring_invitation_sms';
const invoiceBuyerConfirmationName = '20261128143000_sales_invoice_buyer_confirmation';
const dispatchContinuityName = '20261129100000_accounting_dispatch_continuity';
const partnerCustomerDispatchInvoiceName = '20261129101000_partner_customer_dispatch_invoice';
const dispatchCommercialPricingName = '20261129102000_dispatch_commercial_pricing';
const sellerDispatchDeadlineName = '20261129103000_seller_dispatch_duty_deadline';
const partnerLoadingWizardName = '20261129104000_partner_loading_wizard';
const partnerSellerDispatchGuardName = '20261129105000_partner_seller_dispatch_duty_guard';
const sellerCommitmentRevisionsName = '20261201090000_seller_commitment_revisions';
const sellerCommitmentBulkRequestsName = '20261201100000_seller_commitment_bulk_requests';
const sellerCommitmentPermissionsName = '20261201101000_seller_commitment_runtime_permissions';
const customerChequeAdmissionName = '20261206100000_customer_cheque_runtime_admission';
const configurableSellerGoalsName = '20261207120000_configurable_seller_goals';
const managerPastExitName = '20261209110000_manager_recorded_past_exit';
const salesTeamGoalsName = '20261210130000_sales_team_goals';
const deliveryReceiptsName = '20261213100000_dispatch_delivery_receipts';
const deliveryCodesName = '20261213101000_dispatch_delivery_codes';
const deliveryCodeRecoveryName = '20261213102000_dispatch_delivery_code_recovery';
const deliveryFenceName = '20261213103000_dispatch_delivery_admission_fence';
const deliveryActivationName = '20261213104000_dispatch_delivery_receipt_activation';
const crmProspectiveContactsName = '20261213105000_crm_prospective_contacts';
const crmFollowUpMediaName = '20261213106000_crm_follow_up_media';
const crmFollowUpReviewsName = '20261213107000_crm_follow_up_reviews';
const crmFirstSaleName = '20261213108000_crm_first_sale_profile';
const deliveryAndTeamRuntimeName = '20261213109000_dispatch_and_team_goal_runtime_permissions';
const performanceErpReleaseIdentityName = '20261214090000_performance_erp_release_identity';
const historicalBuyerConfirmationName = '20261214120000_historical_buyer_confirmation';
const advanceMovementsName = '20261221155300_customer_advance_movements';
const dispatchTripName = '20261221155600_dispatch_invoice_trip';
const tripReservationsName = '20261221155700_trip_reservations';
const dispatchSettlementName = '20261221155800_dispatch_settlement';
const projectReturnDeliveryName = '20261221156300_project_return_delivery';
const projectReturnPostingsName = '20261221160000_project_return_postings';
const projectReturnRuntimeName = '20261221160100_project_return_posting_runtime_permission';
const advanceMovementsTable = 'accounting_customer_advance_movements';
const returnPostingTables = ['project_return_postings', 'project_return_credit_reversals'];
const reusableAllocationPricingName = '20261217120000_reuse_partner_approved_allocation_pricing';
const customerAllocationPlanName = '20261215120000_customer_allocation_confirmed_plan';
const historicalBuyerConfirmationRuntimeName = '20261214121000_historical_buyer_confirmation_runtime_read';
const historicalBuyerConfirmationTable = 'historical_movement_buyer_confirmations';
const sellerCommitmentTables = ['seller_commitment_revisions', 'seller_commitment_bulk_requests'];
const sepidarAdmissionTables = ['sepidar_customer_opening_manifests', 'sepidar_customer_opening_admissions'];
const sepidarAdmissionFunctions = ['protect_sepidar_customer_opening_admission', 'sepidar_customer_opening_lock',
  'sepidar_customer_opening_register_manifest', 'sepidar_customer_opening_runtime_admitted',
  'verify_sepidar_customer_opening_review'];
const sepidarChequeBatchTables = ['sepidar_cheque_batch_admissions'];
const sepidarChequeBatchFunctions = ['sepidar_cheque_batch_register', 'sepidar_opening_cheques_runtime_admitted'];
const nextReleaseCatalog = {
  [advanceMovementsName]: { tables: [advanceMovementsTable],
    functions: ['bind_customer_advance_owner', 'verify_customer_advance_designation', 'reject_advance_change'] },
  [dispatchTripName]: { tables: ['sales_dispatch_invoices'], functions: ['check_sales_invoice_scope'] },
  [tripReservationsName]: { tables: [advanceMovementsTable], functions: [] },
  [dispatchSettlementName]: { tables: ['accounting_commercial_customer_invoices'], functions: [] },
  [projectReturnDeliveryName]: { tables: ['shipment_quantity_evidence'], functions: [] },
  [projectReturnPostingsName]: { tables: [...returnPostingTables], functions: ['accounting_reject_immutable_change'] },
  [projectReturnRuntimeName]: { tables: [...returnPostingTables], functions: [] },
  // The native catalog receipt binds both identity columns and the topology constraint.
  [performanceErpReleaseIdentityName]: { tables: ['performance_promotion_evidence'], functions: [] },
  [historicalBuyerConfirmationName]: { tables: ['dispatch_delivery_receipts', historicalBuyerConfirmationTable], functions: [] },
  [reusableAllocationPricingName]: { tables: ['partner_allocation_revision_pricing'], functions: [] },
  [customerAllocationPlanName]: { tables: ['accounting_settlement_allocations', 'accounting_customer_allocation_intents'], functions: ['require_active_grouped_allocation_child'] },
  [historicalBuyerConfirmationRuntimeName]: { tables: [historicalBuyerConfirmationTable], functions: [] },
  [crmProspectiveContactsName]: {
    tables: ['crm_customers', 'sales_contracts'], functions: ['require_completed_prospective_contract_customer'],
  },
  [deliveryFenceName]: {
    tables: ['dispatch_delivery_admission_fences', 'dispatch_delivery_receipts'], functions: ['mark_dispatch_delivery_admission_block'],
  },
  [configurableSellerGoalsName]: {
    tables: ['seller_goal_indicators', 'seller_goal_indicator_versions', 'seller_goals', 'seller_goal_revisions'],
    functions: [],
  },
  [customerChequeAdmissionName]: { tables: ['deployment_operations'], functions: ['customer_cheque_scope_runtime_admitted',
    'customer_cheque_receipt_runtime_admitted', 'customer_cheque_lifecycle_runtime_admitted'] },
  [projectReturnInvoicePdfName]: { tables: ['project_return_invoice_pdfs'], functions: [] },
  [dashboardInvoiceLineBatchName]: {
    tables: ['accounting_invoice_candidate_items', 'accounting_dashboard_change_versions'],
    functions: ['mark_accounting_dashboard_invoice_item_batch'],
  },
  [dashboardContractChildBatchName]: {
    tables: ['contract_items', 'payments', 'payment_installments', 'accounting_dashboard_change_versions'],
    functions: ['mark_accounting_dashboard_contract_child_inserts', 'mark_accounting_dashboard_installment_inserts'],
  },
  [dashboardContractChildUpdateDeleteName]: {
    tables: ['contract_items', 'payments', 'payment_installments', 'accounting_dashboard_change_versions'],
    functions: ['accounting_dashboard_contract_child_owner', 'mark_accounting_dashboard_contract_child_updates',
      'mark_accounting_dashboard_contract_child_deletes'],
  },
  [partnerServicePairIdentityName]: { tables: [], functions: ['partner_check_pair'] },
  [performanceRetentionScheduleName]: { tables: ['performance_retention_assessment_schedule'], functions: [] },
  [queueHiringInvitationSmsName]: { tables: ['hr_candidate_sms_attempts'], functions: [] },
  [invoiceBuyerConfirmationName]: { tables: ['sales_invoice_buyer_confirmations'], functions: [] },
  [dispatchContinuityName]: {
    tables: ['accounting_dispatch_continuity', 'dispatch_confirmation_sessions', 'sales_contracts'],
    functions: ['suspend_new_financial_registration_deadline'],
  },
  [partnerCustomerDispatchInvoiceName]: {
    tables: ['partner_dispatch_invoice_sequences', 'partner_customer_dispatch_invoices'], functions: [],
  },
  [dispatchCommercialPricingName]: {
    tables: ['dispatch_commercial_pricing', 'dispatch_financial_followup_sources'], functions: [],
  },
  [sellerDispatchDeadlineName]: { tables: ['hr_duties'], functions: [] },
  [partnerLoadingWizardName]: { tables: ['logistics_loadings'], functions: [] },
  [partnerSellerDispatchGuardName]: { tables: [], functions: ['partner_reject_incompatible_persona'] },
  [sellerCommitmentPermissionsName]: { tables: sellerCommitmentTables, functions: [] },
  [sepidarChequeRuntimeName]: { tables: ['accounting_sepidar_opening_cheques'], functions: [] },
  [sepidarChequeBatchName]: { tables: sepidarChequeBatchTables, functions: sepidarChequeBatchFunctions },
  [neutralNormalSideName]: { tables: [], functions: [] },
  [projectReturnGuardAdmissionName]: { tables: ['guard_driver_queue_turns'], functions: [] },
  [sepidarOpeningAdmissionName]: {
    tables: [...sepidarAdmissionTables, 'accounting_customer_opening_reviews'], functions: sepidarAdmissionFunctions,
  },
  [sepidarChequeAnchorsName]: {
    tables: ['accounting_sepidar_opening_cheques'], functions: ['sepidar_opening_cheques_runtime_admitted'],
  },
  [projectReturnVersionImmutabilityName]: {
    tables: ['project_return_cases', 'project_return_versions', 'project_return_version_projects',
      'project_return_version_items', 'project_return_operations'],
    functions: ['project_return_preserve_case_origin', 'accounting_reject_immutable_change'],
  },
  [stoneReceiptName]: { tables: ['stone_return_receipts'], functions: ['accounting_guard_supply_chain_append_only'] },
  [stoneDraftName]: { tables: ['stone_return_allocation_drafts', 'stone_return_allocation_draft_rows'], functions: [] },
  [sepidarInvoiceName]: { tables: ['sepidar_dispatch_invoices', 'logistics_loadings'], functions: [] },
  [excessShipmentName]: { tables: ['shipment_quantity_evidence', 'shipment_quantity_projections'], functions: [] },
  [stoneFinalizationName]: { tables: ['stone_return_finalizations'], functions: [] },
  '20261116120000_customer_allocation_intents': {
    tables: ['accounting_customer_allocation_intents'],
    functions: ['protect_allocation_intent_evidence'],
  },
  '20261116121000_bind_allocation_intent_result': {
    tables: ['accounting_customer_commands', 'accounting_customer_allocation_intents'],
    functions: ['bind_customer_allocation_intent_result', 'verify_customer_allocation_intent_result'],
  },
  '20261116122000_serialize_customer_allocation_reservations': {
    tables: ['accounting_customer_allocation_fences'], functions: [],
  },
  '20261116123000_cancel_unreceived_allocation_intents': {
    tables: ['accounting_customer_commands'], functions: ['serialize_customer_allocation_parent'],
  },
  '20261116124000_serialize_allocation_command_keys': {
    tables: ['accounting_customer_command_key_fences', 'accounting_customer_allocation_intents'],
    functions: ['serialize_customer_command_key_within', 'serialize_customer_allocation_intent_insert'],
  },
  '20261116130000_grouped_allocation_child_lineage': {
    tables: ['accounting_settlement_allocations'], functions: ['verify_grouped_allocation_child'],
  },
  '20261116131000_customer_allocation_closed_control': {
    tables: ['customer_allocation_release_control'], functions: ['keep_customer_allocation_control_closed'],
  },
  '20261116132000_close_grouped_allocation_child_backstop': {
    tables: ['accounting_settlement_allocations'], functions: ['require_active_grouped_allocation_child'],
  },
  [allocationControllerTransitionName]: {
    tables: ['customer_allocation_release_control', 'customer_allocation_release_audit'],
    functions: ['guard_customer_allocation_control', 'guard_customer_allocation_audit',
      'customer_allocation_controller_lock', 'customer_allocation_controller_activate'],
  },
  [retireAttachmentScanStatusName]: {
    tables: ['support_ticket_attachments', 'accounting_archive_evidence', 'hr_employment_contract_documents', 'purchasing_attachments'],
    functions: [],
  },
  '20261117130000_store_dispatch_exit_otp_code': {
    tables: ['dispatch_otp_challenges'], functions: [],
  },
  '20261117140000_customer_allocation_controller_closure': {
    tables: ['customer_allocation_release_control', 'customer_allocation_release_audit'],
    functions: ['customer_allocation_controller_close'],
  },
  '20261117150000_customer_allocation_runtime_admission': {
    tables: ['customer_allocation_release_control', 'accounting_settlement_allocations'],
    functions: ['customer_allocation_runtime_admitted'],
  },
  [partnerReadinessProjectionName]: { tables: [], functions: [] },
  [protectPartnerNumberReservationName]: {
    tables: ['partner_commercial_numbers', 'partner_sale_cases', 'sabalan_to_partner_sale_records', 'sales_contracts'],
    functions: ['partner_reserve_number'],
  },
  [customerCardInsertName]: {
    tables: ['crm_customer_cards', 'crm_customers'], functions: ['guard_customer_card_membership', 'init_customer_card'],
  },
  [runtimeDisclosureRevisionName]: {
    tables: ['performance_disclosure_revision', 'performance_policy_versions', 'performance_criterion_versions',
      'performance_template_versions', 'performance_cycles', 'performance_evaluations', 'performance_evaluation_sections',
      'performance_drafts', 'performance_submissions', 'performance_reviews', 'performance_accepted_results',
      'performance_export_receipts', 'performance_consequence_handoffs', 'performance_privacy_cases'],
    functions: ['performance_guard_canonical_write', 'performance_preserve_first_write'],
  },
  [runtimeReferenceRowLocksName]: {
    tables: ['external_driver_documents', 'external_vehicle_documents', 'partner_commercial_accounts', 'partner_commercial_numbers', 'partner_duplicate_customer_matches', 'partner_identity_evidence', 'partner_terms_policies', 'simple_performance_profiles'],
    functions: ['protect_runtime_reference_row'],
  },
  [runtimeDispatchPermissionsName]: {
    tables: ['logistics_loading_lines', 'shipment_quantity_evidence'],
    functions: ['protect_runtime_loading_line_write', 'prevent_shipment_quantity_evidence_mutation'],
  },
  [runtimeDriverAssignmentName]: {
    tables: ['driver_vehicle_assignments', 'external_driver_vehicle_assignments'],
    functions: ['protect_runtime_driver_assignment_identity'],
  },
  [runtimePartnerReceiptName]: {
    tables: ['partner_case_events', 'partner_payment_installments', 'partner_payment_plans', 'partner_retail_receipt_allocations', 'partner_retail_receipts'],
    functions: ['protect_runtime_partner_receipt_assembly'],
  },
  [runtimePartnerInquiryEvidenceName]: {
    tables: ['partner_conversion_dispositions', 'partner_inquiry_approvals', 'partner_inquiry_assignments',
      'partner_profile_responder_assignments', 'sales_contract_draft_audits', 'sales_contract_seller_audits'],
    functions: ['protect_runtime_reference_row'],
  },
};
// This is the exact source delta from the retained 2026-11-12 production
// release. It is intentionally separate from the frozen historical bootstrap.
const currentRelease = {
  '20261021120000_attendance_effective_rest_windows': ['5f01ad2761a2464e85ad1f4827e7613dda22db8a8f3d9112492aea4914fb4700', 4],
  '20261025120000_preserve_exact_fulfillment_quantities': ['07086e6738ba752d96358e8491b00528827cb5c8af1544f4fc34fe7828974955', 34],
  '20261028090000_sales_dispatch_invoices': ['7ae25295e7ad168a8481dc350a8bd6cc677fc2a869ad4c934503fc7b41821c66', 8],
  '20261028093000_sales_invoice_evidence_constraints': ['7f02ab81a3c9aeee1f04455ff7a8e7d223f3de9fb4dd472036871e121685a719', 1],
  '20261028100000_sales_invoice_correction_evidence': ['351034a7c0584e26ee149567f57f9e86bdaeeeba0325ff870a2ffaacf46dfbec', 3],
  '20261031130000_purchasing_operational_workspace': ['16f16342572d47dee3627a27609666008619e9b748843b63d8bfb14a7e2689c5', 30],
  '20261101160000_supply_chain_exact_purchase_quantities': ['3060d9534e03fbfa4191fe7755bc4121c207b0f43cae051e942414d945dc1dad', 8],
  '20261101170000_purchasing_private_attachments': ['6c564dffad127a402ca6bbec87e57695d501b4f2b7b87427d6fd16e3e7ee84a9', 4],
  '20261102120000_accounting_financial_approval_receipts': ['d8ee324f20554891f7b276725326f07ac22658cf8180af0d70baf95f9e54f378', 1],
  '20261104150000_purchasing_duty_optional_deadline': ['54fd7acd7a0cd15dc15a77a1f03a6c25534eefc2202ff6d59d1d9769320e1646', 2],
  '20261107000100_restart_dispatch_waybill_sequence_at_zero': ['0e50811c771006cb5142c9f5430942d0e360f2d976232925bbf2ff1600802541', 4],
  '20261107120000_legacy_waybill_reconstructions': ['4bd5fa92a5693fc8690ee99e490db239792377ebdb9e84eb7f7a7b5f31496972', 2],
  '20261108000100_start_new_waybill_numbers_at_one': ['0919aa0d52d804324e5754d2f4b31291567778bb35aa77e6b50ca0fb7281e637', 2],
  '20261115120000_accounting_dashboard_change_versions': ['ac3aa99a189dc8f3b0d7d60875c4417c9b4aa0492985de56087fa0ab2b6bb1af', 17],
  '20261115121000_accounting_dashboard_partner_sources': ['fa27471c48917f3a5284810f239e36c20e1139b200fd80062a92205ad949c1ad', 4],
  '20261115122000_accounting_dashboard_partner_revision_key': ['d6b7bdf78d40fb3184c84770c0b89f8c055e908f20e7a8427aff792c4188e66c', 1],
  '20261115123000_accounting_dashboard_presentation_sources': ['80da646e392176c2a03511155481bd9f72f56cb080297ecbd79fa2b0e43b06cf', 6],
  '20261115124000_accounting_dashboard_private_owner_scope': ['7be715e823f3cb4f8732b4abc5ad9f35d5f898dd4b66782302f886f629bf3169', 3],
  '20261115125000_accounting_dashboard_mixed_financial_owner': ['3bd0372a0b6991016767d740571486a85584821f21941c777a0d44c4bd1ceeee', 4],
  '20261115130000_accounting_dashboard_user_name_scope': ['a5cbaa020f79977ed303de19641d65a011eef69e7f3e7cf96cde9f4beadaf374', 3],
  '20261115130000_loading_cancellation_duty': ['d65885e6ab6881153b1547d0ba6c9cadc06db67e82afa8b01f8362bd871a6ecc', 3],
  '20261115131000_accounting_private_marker_index': ['31ab2f1cd447819b9f1863337c230fe1c23959eb01e260232f54e044d0bdba30', 1],
  [pickupSourceName]: ['37ebbfab7f1c7dde67450e9117bcc54ea186835e9cc1b448f0e8c97a3229122a', 1],
  [pickupDispatchName]: ['1ae2687716e07ecdc08b4c89aa2dd21c3399ed3853d4e7a1124b4932131268a9', 6],
  [retireAttachmentScanStatusName]: ['9fad9a9544c0c5da8fe58b4f636c2b35ad420fd871c3a7392e12911c5fd4ab91', 5],
  '20261116120000_customer_allocation_intents': ['b6213e3838399149f6c61da9ae079abb0a6eb1afcbba7bd46e247a9bd0d225ea', 6],
  '20261116121000_bind_allocation_intent_result': ['04c84e72ee82adc229bc1c5c2fe131998058d5357f0efaa17f958afcb77dac08', 4],
  '20261116122000_serialize_customer_allocation_reservations': ['a21cc1a12f8bfae622302c39d258ca881c0be2847e1329cae70f9baa5d272670', 1],
  '20261116123000_cancel_unreceived_allocation_intents': ['f46bae03614df7d3dfca3e611bedc91f597f87571bc94142e251a7763340ff12', 3],
  '20261116124000_serialize_allocation_command_keys': ['2f2f1742ea48a8e11bb8b9db4829532278af27356af4308df03264b9248d6e99', 5],
  '20261116130000_grouped_allocation_child_lineage': ['64b0e0bae723c37775e9d67b36dc607c156fa9d02476d132f925e1011fb64135', 5],
  '20261116131000_customer_allocation_closed_control': ['a2d5edfe312f2e85d2a17e0deb26c6d7838534cf40713a741349b1e65bf2131c', 4],
  '20261116132000_close_grouped_allocation_child_backstop': ['bc83e4c5dbf13051374ebaaab5bb1a5b75682b6044eb179ac03e94a971c18c90', 2],
  [allocationControllerTransitionName]: ['8f8389793094eb9ea72abb292a419e0ac547412c44559c6a2c03e00b06bc5cdc', 18],
  '20261117130000_store_dispatch_exit_otp_code': ['375715f6a9930906e9cfae9b5bfbd59c4e4371d5d70587ec651de81afb7e2353', 1],
  '20261117140000_customer_allocation_controller_closure': ['3f063d8699ce903cecab90eb22dc1fa9f4bf3aeda8bd37176f9e2ea602efcb72', 6],
  '20261117150000_customer_allocation_runtime_admission': ['bf469b3fa2d29be6f5bc3cfa5a34c0851a6f14ec546d9560039aa52cc682e0b4', 6],
  [partnerReadinessProjectionName]: ['76c5f34dc094e9c15b879cb6eda417e347fd1118864c5c6207070cc78c190fe0', 3],
  '20261118100000_sepidar_loading_reference': ['a117dd1bbb05c3d4ad96edc5204864f36b4617328ff68d671b9a4b0d7360e757', 2],
  [personalPickupSourceName]: ['02d234097b5a2d70cbfeebbf36a9bc0dedbfe3a316ef936c38d0160eca15286f', 1],
  [personalPickupDispatchName]: ['acbf6c974b30a77cfb0131d30fd3d960e0523053ee21a7d777ca759ea7539a3d', 5],
  [customerCardInsertName]: ['2123e56ded01fbe3f01e046e3425dcba4f4cc96d1a01fcfcb78070d944f97baa', 1],
  [protectPartnerNumberReservationName]: ['3719c6d5f57a69ade6fa88310068943bc945e075a504463eecef08a81c82b02d', 3],
  [runtimeDisclosureRevisionName]: ['79e5cd2c01edbfd88c56d671e73cd7eec80961b38f9ccb343c38f61451eacfc2', 4],

  [runtimeReferenceRowLocksName]: ['85364edd5944addeb6606ba5ad6209e0f0d4bd5bcd71a492715469b91c1d1688', 2],
  [runtimeDispatchPermissionsName]: ['9b895b031f0a369ac65cd1011afd6e8a9b53294d5d3034b2f55ad8929df18dbb', 4],
  [runtimeDriverAssignmentName]: ['3a1329ef8fb845b5ac18f03224e4b0d596a414918f29a0dfaa62c00fe443eb6b', 1],
  [runtimePartnerReceiptName]: ['7983529ea9ea7995598e300bb99f35dbfd6959a278488bc4b230898ea04d1257', 3],
  [runtimePartnerInquiryEvidenceName]: ['c31b8cc6d35b468d0165fb4ab676213ba0b1c3d1aa32f94dfe51ec25e776e2e4', 1],
  [stoneReceiptName]: ['ebc500523992eb9dfc7e67e03e48fcebbf72b862ac0bdad848fc60b4917fdb34', 13],
  [stoneDraftName]: ['84da00b73be0ae7451de1c4341895dfa2d3422bfdb2e024dd01b22d573fdad4b', 8],
  [sepidarInvoiceName]: ['25baa74bd56d1eb91ca61762f3bc1adb3b80c777227c11274cbfe48ad55770b7', 4],
  [excessShipmentName]: ['7ecdf5832b9fff8ebfbf75efc50d99e2c8f09bccb56a0d6d472d902318d8c7d1', 3],
  [stoneFinalizationName]: ['bbfc6766644d09496ba4c7d3863678bd3b25099f152add64e777ef9458467749', 5],
  [neutralNormalSideName]: ['34bceddc44844c0d9fafd04283443b8760eff45b04352c6cb541b2412f43017c', 1],
  [projectReturnGuardAdmissionName]: ['171b85f08d2c108a4f92f26db55a9ab4a7e5c9f314ad3456845b0e9321a36368', 6],
  [sepidarOpeningAdmissionName]: ['0a2af7b9a23bb3cc59317a217e7a0ac70c5f1fb31d6d5874637e06238090d02c', 22],
  '20261125120000_project_return_receipts': ['a038e89a2de227dae5618127442b3021c0fb5086f598b9e788515830e42887c5', 21],
  '20261125130000_project_return_item_intake': ['ecb28278ed9d81207c4431dae18c4d8e882664ab65cc13f1c334f65adad460f5', 2],
  [projectReturnGuardReleaseName]: ['b866c9423f4bbad519039752934a1b99efc2e93a10c027e99757a1c16bd46fa9', 3],
  [sepidarChequeAnchorsName]: ['22df33edac5450c16418e9cb172ba2dda02a30cf6d80af99b98ee6f15431c0f5', 5],
  '20261125150000_project_return_allocation_draft': ['b836609df21d5e56e8db516ea5a95aabc9a7cdccb91aa4c7d74b958935403fde', 3],
  '20261125160000_project_return_operational_rework': ['fe2004b04ac269cd139c89f6ecb0f441fda7c61ab56b771976136be545234f84', 5],
  '20261125170000_project_return_finalized_correction': ['18a57ef4b04b5f102cf3fce199a9f4e1551f958b8e57b5427219042d43f64285', 3],
  [projectReturnVersionImmutabilityName]: ['7f4969f2669c87e127b0604b09a4a2cad0623335abfab9649283b35eface7176', 10],
  '20261126090000_project_return_item_area': ['0d56e8b36ca807c5d07cc65ad10aded838c0a20aa47d0ab352e5624c62a9bc96', 1],
  '20261126100000_project_return_sepidar_revisions': ['085560fc59159493457236ac7822a70880fc08ccf99ccb31dac3456003e8a8a3', 2],
  [sepidarChequeBatchName]: ['a8749d73a0a48d272a7c47fb663c0b3580f59fc9ff1f9a895e9a335423972185', 10],
  [sepidarChequeRuntimeName]: ['4d7ded44bbb6319e9df0fa8bfae431ab8cb13f4f24ab961a1c9efac886b48e5c', 2],
  [projectReturnInvoicePdfName]: ['b356bff6c02634336a037d6a5347ed6bf00567947ff55e77df5c0c17446089fa', 1],
  [dashboardInvoiceLineBatchName]: ['36a546a005749b03713965e8db4ab813310a23cd4d3f6e2ab69e98fa0626a497', 2],
  [dashboardContractChildBatchName]: ['eca95f5733e8ff5fb3a9dab53a85f7a6aeba8591949e43e71ad041dc6827af21', 3],
  [dashboardContractChildUpdateDeleteName]: ['ef99bda07f903dee4abcfa82638954b282022fcdcf587891a794a2ae327b2c28', 7],
  [partnerServicePairIdentityName]: ['463dfc050f817e7a8dafec117dbc44c916ced05c3ee84b56a2637db63caac052', 1],
  [performanceRetentionScheduleName]: ['34f66a225dbfa203ec2494568fc31369e77a184bc25aa70d2c83930c32412244', 4],
  [queueHiringInvitationSmsName]: ['6cfc22e5c557b30b4f2245dc4ff1f650c1c7d61bc57126e216a3895b156062d8', 2],
  // These source timestamps predate the last deployment. Append them to preserve its receipts.
  [invoiceBuyerConfirmationName]: ['f4d2d48da29dbb91b6e8af234ad119b71389f1a68d4d25f1d935cd3d7612da3a', 6],
  [dispatchContinuityName]: ['32e93f1e41d10d4565c9bfec8658889e4917a9e7c80faff2dca9760ed0cfad16', 6],
  [partnerCustomerDispatchInvoiceName]: ['54656aaaa656e003724581b2ced46e6bbf05968ef104db8cc76a9eda0ef9e823', 3],
  [dispatchCommercialPricingName]: ['5682e91518b1a255ed441fd4daa0b287106f193e7a7b6707d6ceca4db399d192', 5],
  [sellerDispatchDeadlineName]: ['6fa6bb56a7f3eff1abe5e6ef5c89c882e53f016b969a52b68b17c652d711bd54', 3],
  [partnerLoadingWizardName]: ['793b236fcbdf3b46a0c5542b0971d632e715a91c48291ce76d2f615af8332b65', 1],
  [partnerSellerDispatchGuardName]: ['88b94543e237711e76d8b66323bcc47743dd0b8ff2aa601bd1d366113fe4e0ff', 1],
  [sellerCommitmentRevisionsName]: ['72b6e7fcc220317c6120bb86ca28fa6550cbb9d774ac1ee327f4a442ee9f0579', 2],
  [sellerCommitmentBulkRequestsName]: ['3e2b23dab88ca718371f8800269d146db81f3454d37ea2f9be0fad10e45a8880', 1],
  [sellerCommitmentPermissionsName]: ['ebbc8b30c057857da3612171fa526eb57d520a35eecbf9913aae7d4867f239d5', 2],
  '20261201120000_project_return_product_details': ['2e3d869e4a8c844fd5bdc6b374d6730e5f099e029299a58d7b24101a5cdaf967', 3],
  '20261202100000_project_return_invoice_total': ['bf18a8af0fdaae373c8c0b6eecfecffd9c1dba755d37b5cd58ab8d5962773009', 1],
  '20261202113000_project_return_invoice_serial': ['41e726a857027ca34480708873554fc47e4e80a2375a0bc7fa674e6ca1432363', 4],
  '20261202114000_project_return_invoice_serial_runtime_permission': ['6bb2e2adf8df730ec9a6d5c23da91b4df3f88efdc480c2911f2bbe2f6c122447', 1],
  [customerChequeAdmissionName]: ['a18e34e5ac17025d5708d10e20a640d68ec605681126be4a196d23c88c196fb5', 9],
  [configurableSellerGoalsName]: ['9c3b900514c7a7c13d216f030889f81da7c4a2a6968f2de67cea536a8b6175d4', 23],
  [managerPastExitName]: ['62b47cd9de9706d08ba52bcd831f328b3ce669731adeb24939a40cfe4abf707a', 1],
  [salesTeamGoalsName]: ['b28dcc2070f5a00d6fd48078f126715c058dd4cd1b9116f44db1143388354b91', 15],
  [deliveryReceiptsName]: ['a9937398745029f9d7fac340be27e4ac264c96e58996b76bb89e42292d90a95b', 5],
  [deliveryCodesName]: ['9b7d509d0f9620346832df6e756f9b92875bc424c50a372d9e023cb715365c97', 6],
  [deliveryCodeRecoveryName]: ['712106baad31483b41a944c395912a3fdc55f4f4f149ae7d07a85e4e1ad88203', 2],
  [deliveryFenceName]: ['262e6d2ee7e002e025d01777c088705c52f0a0d2353f5127a6b87752167f05b4', 3],
  [deliveryActivationName]: ['38be4dddb1229004d68530271ab1530a8f5f493f72ef33487c4d54efb3748c77', 1],
  [crmProspectiveContactsName]: ['f474a463ff47214fc6a0a5b98ee390989494bbe11873a5c83114476e156b31d4', 4],
  [crmFollowUpMediaName]: ['23d7eae7ee6b2e87e962779e69888cf6e0f4f7d138e006179d98b221336ecd2f', 7],
  [crmFollowUpReviewsName]: ['b22fb943372445ee12d6aa8aa48522d2fb44c5ba965fb01d18f5c9474adce0c3', 12],
  [crmFirstSaleName]: ['85a44f5f4a43cc882cdec044429e7a9a6957ec85cba44f2b8849801b85459c6b', 4],
  [deliveryAndTeamRuntimeName]: ['1d5b386a0c973386d04b59aeab0ea66cb4f965524a4d85977a14b82fd4823ac4', 1],
  [performanceErpReleaseIdentityName]: ['ea1761bf05e1f96e8d7a3a9f74f9e7b54ffdaafda10b35b59da03e2a89fab56a', 1],
  [historicalBuyerConfirmationName]: ['7000c420306d80b4fe8a4f180348659e0e0cd2e8c9475c6212f5897f78aea7f9', 2],
  [historicalBuyerConfirmationRuntimeName]: ['314b7253d339126dc097d03672c198fb2a2e509d058bdc0dd0b0cd42a657f5b1', 1],
  [customerAllocationPlanName]: ['749b8f5036a9961b56abbaade7fd1158caf34f686fd2971de2a5c278119fa151', 1],
  [reusableAllocationPricingName]: ['45e0b852b88e8371cdac455e8311741c86e285302cb19ac526c1ebe8accbeda9', 1],
} as const;

// Keep the seven changes out of the generic planner. Only the dedicated
// native Maintenance command can admit them as a single transaction.
const offlineAccountingRelease = {
  [advanceMovementsName]: ['e36ce844dc1acff3c7659f7381f86315d4df5219625865021c419f1e4d9ec5e2', 14],
  [dispatchTripName]: ['01a1a99063f9b241ed9d5c9b3810db449e7d7f2d850d0d7f5b3ea784a9038139', 6],
  [tripReservationsName]: ['a7fe924d858e218be20e3c9c5e6036ae105669cf7a69621020486390143c18f4', 2],
  [dispatchSettlementName]: ['6f74c90513bb5c96cf984ee0c147cc11c76b60f59ee207e37aeea95bb9dff44a', 3],
  [projectReturnDeliveryName]: ['3ad0e01d54d79859894e825f1a5f981ee3601f27c03c3959cac6d78ab024d5cc', 1],
  [projectReturnPostingsName]: ['9257a9255420fa89db7b996bf23c4e558fd527c71646b1425dde1a65e69b614e', 4],
  [projectReturnRuntimeName]: ['68ee73184a2ee3ce9f54f11bee1ec0fcde39b0359cdf18efa6af47de8b590d9f', 1],
} as const;
export const protectedCurrentReleaseNames: readonly string[] = Object.freeze(Object.keys(currentRelease));
// Each release extends the ledger while preserving the prior release-set hashes.
const protectedReleaseEpochEnds = Object.freeze([12, 22, 24, 25, 35, 36, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48, 49, 54, 65, 67, 69, 72, 76, 83, 86, 87, 90, 91, 92, 104, 105, 107, 108, 109]);
const wrappedCurrentReleaseMigrations = new Set([
  '20261108000100_start_new_waybill_numbers_at_one', retireAttachmentScanStatusName,
  protectPartnerNumberReservationName, sepidarInvoiceName, projectReturnGuardAdmissionName,
  projectReturnGuardReleaseName, projectReturnVersionImmutabilityName,
  deliveryReceiptsName, deliveryCodesName, deliveryFenceName, crmProspectiveContactsName,
  crmFollowUpReviewsName, crmFirstSaleName, dispatchTripName,
]);
const dayName = '20261227090000_attendance_day_completion';
const dayHash = '70751c377ddefd4457a093ad35c7d38de994afcb7bbf2a1dc42fa37be609174e';
function dayFile(bytes: Buffer | undefined) {
  if (!bytes) failure('DAY_SOURCE_MISSING');
  return compileReleaseFiles([[dayName, bytes]], [dayName], { [dayName]: [dayHash, 3] })[0];
}

export function planDayCompletion(sources: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const prior = new Map(sources);
  const day = dayFile(prior.get(dayName));
  prior.delete(dayName);
  const installed = new Set(applied);
  const done = installed.delete(dayName);
  if (prior.size !== 556 || installed.size !== 556 || [...prior.keys()].some(name => !installed.has(name))
      || sha([...prior.keys()].sort().map(name => name + ':' + sha(prior.get(name)!)).join('\n')) !==
        'd800ed4ee218927668218adc39f6a23d78f73525ccb740c51449023a2b449616') failure('DAY_PREDECESSOR_INVALID');
  return { pending: done ? [] : [dayName], files: [...readerRelease(prior, installed), day] };
}

const paperName = '20261227100000_paper_delivery_receipt';
const paperHash = '1e7d8668b3c91d453817f782f470dae7960f56664b0a68ee1f5edbc5b671ad6a';
function paperFile(bytes: Buffer | undefined) {
  if (!bytes) failure('PAPER_SOURCE_MISSING');
  return compileReleaseFiles([[paperName, bytes]], [paperName], { [paperName]: [paperHash, 1] })[0];
}

export function planPaperReceipt(sources: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const prior = new Map(sources);
  const paper = paperFile(prior.get(paperName));
  prior.delete(paperName);
  const installed = new Set(applied);
  const done = installed.delete(paperName);
  const day = planDayCompletion(prior, installed);
  if (day.pending.length) failure('PAPER_PREDECESSOR_INVALID');
  return { pending: done ? [] : [paperName], files: [...day.files, paper] };
}

const readerName = '20261223080000_attendance_reader_diagnostics';
const readerHash = '34c90df54747ea75225774c571792e1ebbe7aba27506de9feb96aaf07b761370';
function readerFile(bytes: Buffer | undefined) {
  if (!bytes) failure('DIRECT_READER_SOURCE_MISSING');
  return compileReleaseFiles([[readerName, bytes]], [readerName], { [readerName]: [readerHash, 1] })[0];
}
const releaseSetSha256 = (files: CurrentFile[], index: number) => {
  const end = protectedReleaseEpochEnds.find(bound => index < bound);
  if (end !== undefined) return sha(files.slice(0, end).map(file => file.sha256).join('\n'));
  const names = Object.keys(offlineAccountingRelease);
  const start = protectedReleaseEpochEnds.at(-1)!;
  const accountingEnd = start + names.length;
  const paper = files.length === accountingEnd + 3 && files[accountingEnd + 2].name === paperName
    && files[accountingEnd + 2].sha256 === paperHash;
  const day = (paper || files.length === accountingEnd + 2) && files[accountingEnd + 1].name === dayName
    && files[accountingEnd + 1].sha256 === dayHash;
  const reader = (day || files.length === accountingEnd + 1) && files[accountingEnd].name === readerName
    && files[accountingEnd].sha256 === readerHash;
  if ((!reader && files.length !== accountingEnd) || index >= files.length
    || names.some((name, offset) => files[start + offset].name !== name)) {
    return failure('PROTECTED_CURRENT_RELEASE_EPOCH_UNPROVEN');
  }
  return sha(files.slice(0, index < accountingEnd ? accountingEnd : index + 1).map(file => file.sha256).join('\n'));
};

/** Split only byte-pinned PostgreSQL source, respecting quoted bodies. */
function splitCurrentReleaseSql(sql: string) {
  const statements: string[] = [];
  let start = 0, mode: 'plain' | 'single' | 'double' | 'line' | 'block' | 'dollar' = 'plain', tag = '';
  for (let i = 0; i < sql.length; i++) {
    const here = sql[i], next = sql[i + 1];
    if (mode === 'line') { if (here === '\n') mode = 'plain'; continue; }
    if (mode === 'block') { if (here === '*' && next === '/') { mode = 'plain'; i++; } continue; }
    if (mode === 'single') { if (here === "'" && next === "'") i++; else if (here === "'") mode = 'plain'; continue; }
    if (mode === 'double') { if (here === '"' && next === '"') i++; else if (here === '"') mode = 'plain'; continue; }
    if (mode === 'dollar') { if (sql.startsWith(tag, i)) { i += tag.length - 1; mode = 'plain'; } continue; }
    if (here === '-' && next === '-') { mode = 'line'; i++; continue; }
    if (here === '/' && next === '*') { mode = 'block'; i++; continue; }
    if (here === "'") { mode = 'single'; continue; }
    if (here === '"') { mode = 'double'; continue; }
    if (here === '$') {
      const match = /^\$[A-Za-z_][A-Za-z_0-9]*\$|^\$\$/.exec(sql.slice(i));
      if (match) { tag = match[0]; mode = 'dollar'; i += tag.length - 1; continue; }
    }
    if (here === ';') { const statement = sql.slice(start, i + 1).trim(); if (statement) statements.push(statement); start = i + 1; }
  }
  if (mode !== 'plain' && mode !== 'line') failure('PROTECTED_CURRENT_RELEASE_SQL_UNPARSEABLE');
  if (sql.slice(start).replace(/(?:--[^\r\n]*[\r\n]?|\s)+/g, '') !== '') failure('PROTECTED_CURRENT_RELEASE_SQL_UNTERMINATED');
  return statements;
}

export function compileProtectedCurrentRelease(files: ReadonlyArray<readonly [string, Buffer]>) {
  const names = protectedCurrentReleaseNames;
  if (names.length !== protectedReleaseEpochEnds.at(-1)) failure('PROTECTED_CURRENT_RELEASE_EPOCH_UNPROVEN');
  return compileReleaseFiles(files, names, currentRelease);
}

function compileReleaseFiles(files: ReadonlyArray<readonly [string, Buffer]>, names: readonly string[],
  manifest: Readonly<Record<string, readonly [string, number]>>) {
  if (files.length !== names.length || files.some(([name], index) => name !== names[index])) failure('PROTECTED_CURRENT_RELEASE_SET_UNPROVEN');
  return files.map(([name, bytes]) => {
    const [sha256, expectedCount] = manifest[name];
    if (!Buffer.isBuffer(bytes) || sha(bytes) !== sha256) failure('PROTECTED_CURRENT_RELEASE_SQL_IDENTITY_MISMATCH');
    const sql = bytes.toString('utf8');
    let statements = splitCurrentReleaseSql(sql);
    if (wrappedCurrentReleaseMigrations.has(name)) {
      const opening = statements[0]?.replace(/^(?:--[^\r\n]*\r?\n\s*)+/, '');
      if (statements.length !== expectedCount + 2 || opening !== 'BEGIN;' || statements.at(-1) !== 'COMMIT;') {
        failure('PROTECTED_CURRENT_RELEASE_TRANSACTION_WRAPPER_UNPROVEN');
      }
      // The byte-pinned source wraps its statements in a transaction;
      // this runner supplies that transaction together with its history receipt.
      statements = statements.slice(1, -1);
    }
    if (statements.length !== expectedCount || statements.some(statement => /^\s*(BEGIN|COMMIT|ROLLBACK)\s*;/i.test(statement))) {
      failure('PROTECTED_CURRENT_RELEASE_STATEMENTS_UNPROVEN');
    }
    const reviewedScope = nextReleaseCatalog[name as keyof typeof nextReleaseCatalog];
    if (reviewedScope) return { name, sha256, statements, ...reviewedScope };
    const tables = [...new Set([
      ...[...sql.matchAll(/\b(?:CREATE|ALTER)\s+TABLE\s+"?([A-Za-z_][A-Za-z_0-9]*)"?/gi)].map(match => match[1]),
      ...(names.indexOf(name) >= protectedReleaseEpochEnds[0]
        ? [...sql.matchAll(/\bCREATE\s+(?:UNIQUE\s+)?INDEX\s+"?[A-Za-z_][A-Za-z_0-9]*"?\s+ON\s+"?([A-Za-z_][A-Za-z_0-9]*)"?/gi)].map(match => match[1])
        : []),
    ])];
    const functions = [...new Set([...sql.matchAll(/\bCREATE\s+FUNCTION\s+"?([A-Za-z_][A-Za-z_0-9]*)"?/gi)].map(match => match[1]))];
    return { name, sha256, statements, tables, functions };
  });
}

// The ordinary planner rejects this pending set. The native command must
// additionally bind its exact SQL to the live host and checkpoint.
export function planOfflineAccountingRelease(files: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const names = Object.keys(offlineAccountingRelease);
  const historicalFiles = new Map(files);
  const accounting = compileReleaseFiles(names.map(name => {
    const bytes = files.get(name);
    if (!bytes) failure('PROTECTED_CURRENT_RELEASE_SET_UNPROVEN');
    historicalFiles.delete(name);
    return [name, bytes] as const;
  }), names, offlineAccountingRelease);
  const historical = planProtectedCurrentRelease(historicalFiles, applied);
  return {
    pending: [...historical.pending, ...names.filter(name => !applied.has(name))],
    release: [...historical.release, ...accounting],
  };
}

export function hasPendingAccountingMigration(files: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  return Object.keys(offlineAccountingRelease).some(name => files.has(name) && !applied.has(name));
}

export function planProtectedCurrentRelease(files: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const pending = [...files.keys()].filter(name => !applied.has(name)).sort((a, b) => a.localeCompare(b));
  if (pending.some(name => !protectedCurrentReleaseNames.includes(name))) failure('PROTECTED_CURRENT_RELEASE_SET_UNPROVEN');
  const release = compileProtectedCurrentRelease(protectedCurrentReleaseNames.map(name => {
    const bytes = files.get(name);
    if (!bytes) failure('PROTECTED_CURRENT_RELEASE_SET_UNPROVEN');
    return [name, bytes] as const;
  }));
  return { pending, release };
}

function failure(code: string): never { throw Object.assign(new Error(code), { code }); }
const sha = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');
const canonical = (value: any): any => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
type Owner = { deploymentId: string; leaseToken: string; releaseId: string };

export function assertBootstrapNativeCompletion(directory: string) {
  const file = path.join(directory, 'deployment-bootstrap-native.json');
  let fd: number;
  try { fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error: any) { if (error?.code === 'ENOENT') return null; throw error; }
  try {
    const before = fs.fstatSync(fd, { bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.uid !== BigInt(process.getuid!()) || (before.mode & 0o022n) !== 0n
      || before.size < 1n || before.size > 16384n || fs.realpathSync(file) !== file) failure('BOOTSTRAP_NATIVE_COMPLETION_UNPROVEN');
    const state = JSON.parse(fs.readFileSync(fd, 'utf8'));
    const after = fs.fstatSync(fd, { bigint: true }), named = fs.lstatSync(file, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || before.ctimeNs !== after.ctimeNs || named.dev !== before.dev || named.ino !== before.ino || after.nlink !== 1n
      || state.format !== 'sabalan-bootstrap-native/v1' || state.phase !== 'QUIESCENT'
      || state.nativeReaped !== true || state.databaseQuiet !== true) failure('BOOTSTRAP_NATIVE_COMPLETION_UNPROVEN');
    return state;
  } finally { fs.closeSync(fd); }
}

/** Only this byte-exact, reviewed additive bootstrap file. The splitter
 * is deliberately NOT an arbitrary SQL parser: the complete SHA is checked
 * first, and its exact statement count is frozen. Dollar-quoted function
 * bodies in these files contain no CREATE/ALTER statement boundary.
 */
export function compileProtectedBridgeMigration(name: string, bytes: Buffer) {
  if (!Object.prototype.hasOwnProperty.call(known, name)) failure('PROTECTED_BRIDGE_MIGRATION_UNSUPPORTED');
  const definition = known[name as keyof typeof known];
  if (!Buffer.isBuffer(bytes) || sha(bytes) !== definition.sha256) failure('PROTECTED_BRIDGE_SQL_IDENTITY_MISMATCH');
  const statements = bytes.toString('utf8').split(/;\s*(?=(?:--[^\r\n]*[\r\n]\s*)*(?:CREATE|ALTER)\s)/);
  if (statements.length !== definition.statements) failure('PROTECTED_BRIDGE_STATEMENTS_UNPROVEN');
  return { name, sha256: definition.sha256, statements, tables: [...definition.tables], functions: [...definition.functions] };
}

export function protectedBoundary(owner: Owner) {
  const environment = { ...process.env };
  const directory = environment.RECOVERY_COORDINATION_DIR || '/app/recovery-coordination';
  const file = path.join(directory, 'deployment-maintenance.json');
  if (!path.isAbsolute(directory) || [owner.deploymentId, owner.leaseToken, owner.releaseId].some(value =>
    typeof value !== 'string' || !value || value.length > 256)) failure('PROTECTED_BRIDGE_OWNER_INVALID');
  return () => {
    assertRuntimeControlOwnership(environment);
    assertBootstrapNativeCompletion(directory);
    const descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const before = fs.fstatSync(descriptor, { bigint: true });
      if (!before.isFile() || before.nlink !== 1n || before.size < 1n || before.size > 8192n
        || before.uid !== BigInt(process.getuid!()) || (before.mode & 0o022n) !== 0n
        || fs.realpathSync(file) !== file) failure('PROTECTED_BRIDGE_MAINTENANCE_UNPROVEN');
      const state = JSON.parse(fs.readFileSync(descriptor, 'utf8'));
      const after = fs.fstatSync(descriptor, { bigint: true }), named = fs.lstatSync(file, { bigint: true });
      if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
        || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs
        || named.dev !== before.dev || named.ino !== before.ino || after.nlink !== 1n
        || state.deploymentId !== owner.deploymentId || state.releaseId !== owner.releaseId) {
        failure('PROTECTED_BRIDGE_MAINTENANCE_UNPROVEN');
      }
    } finally { fs.closeSync(descriptor); }
  };
}

async function assertLease(tx: Prisma.TransactionClient, owner: Owner, shareLock = true) {
  const rows = await tx.$queryRaw<Array<{ id: string; checkpoint: unknown }>>`SELECT id, "checkpointJson" AS checkpoint
    FROM deployment_operations WHERE id=${owner.deploymentId} AND "leaseToken"=${owner.leaseToken}
      AND "releaseId"=${owner.releaseId} AND "activeKey"='production' AND phase='MUTATION_STARTED'
      AND "leaseExpiresAt">clock_timestamp()+interval '20 seconds' ${shareLock ? Prisma.sql`FOR SHARE` : Prisma.empty}`;
  const checkpoint = rows[0]?.checkpoint as Record<string, unknown> | undefined;
  if (rows.length !== 1 || !checkpoint || checkpoint.deploymentId !== owner.deploymentId || checkpoint.releaseId !== owner.releaseId
    || checkpoint.localVerified !== true || checkpoint.remoteVerified !== true || checkpoint.restoreVerified !== true
    || checkpoint.manifestReadable !== true || typeof checkpoint.checksum !== 'string' || !/^[a-f0-9]{64}$/.test(checkpoint.checksum)) {
    failure('PROTECTED_BRIDGE_CHECKPOINT_LEASE_UNPROVEN');
  }
  return checkpoint;
}

export async function catalogProjection(tx: Prisma.TransactionClient, input: {
  tables: string[]; functions: string[]; pickupSource?: boolean; personalPickupSource?: boolean; partnerReadinessProjection?: boolean;
  appliedNames?: ReadonlySet<string>;
}, environment = process.env): Promise<CatalogProjection> {
  const tables = await tx.$queryRaw<CatalogProjection['tables']>(Prisma.sql`
    SELECT c.relname AS name, jsonb_build_object('kind',c.relkind,'persistence',c.relpersistence,'owner',pg_get_userbyid(c.relowner),
      'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity,'replicaIdentity',c.relreplident,
      'columns',(SELECT jsonb_agg(jsonb_build_object('name',a.attname,'number',a.attnum,'type',format_type(a.atttypid,a.atttypmod),
        'notNull',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,'collation',a.attcollation::regcollation::text,
        'default',pg_get_expr(d.adbin,d.adrelid)) ORDER BY a.attnum)
        FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid=a.attrelid AND d.adnum=a.attnum
        WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped),
      'constraints',(SELECT jsonb_agg(jsonb_build_object('name',k.conname,'definition',pg_get_constraintdef(k.oid),
        'validated',k.convalidated) ORDER BY k.conname) FROM pg_constraint k WHERE k.conrelid=c.oid),
      'indexes',(SELECT jsonb_agg(jsonb_build_object('definition',pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,
        'ready',i.indisready) ORDER BY pg_get_indexdef(i.indexrelid)) FROM pg_index i WHERE i.indrelid=c.oid),
      'triggers',(SELECT jsonb_agg(jsonb_build_object('name',t.tgname,'definition',pg_get_triggerdef(t.oid),'enabled',t.tgenabled)
        ORDER BY t.tgname) FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal),
      -- Internal RI trigger names embed OIDs and change on logical restore.
      -- Preserve each enforcement trigger's complete stable semantics instead.
      'foreignKeyEnforcement',(SELECT jsonb_agg(e.details ORDER BY e.details::text) FROM (
        SELECT jsonb_build_object('constraint',k.conname,'table',r.relname,'schema',s.nspname,
          'function',p.proname,'functionSchema',pn.nspname,'functionArguments',pg_get_function_identity_arguments(p.oid),
          'type',t.tgtype,'arguments',encode(t.tgargs,'hex'),'columns',t.tgattr::text,'when',pg_get_expr(t.tgqual,t.tgrelid),
          'internal',t.tgisinternal,'enabled',t.tgenabled,'deferrable',t.tgdeferrable,'initiallyDeferred',t.tginitdeferred,
          'oldTransition',t.tgoldtable,'newTransition',t.tgnewtable) AS details
        FROM pg_constraint k JOIN pg_trigger t ON t.tgconstraint=k.oid JOIN pg_class r ON r.oid=t.tgrelid
          JOIN pg_namespace s ON s.oid=r.relnamespace JOIN pg_proc p ON p.oid=t.tgfoid JOIN pg_namespace pn ON pn.oid=p.pronamespace
        WHERE k.conrelid=c.oid AND k.contype='f') e),
      'policies',(SELECT jsonb_agg(p.polname ORDER BY p.polname) FROM pg_policy p WHERE p.polrelid=c.oid),
      'inheritance',(SELECT count(*) FROM pg_inherits i WHERE i.inhrelid=c.oid OR i.inhparent=c.oid)) AS details
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public'
      AND c.relname IN (${Prisma.join(input.tables)}) ORDER BY c.relname`);
  const functions = input.functions.length ? await tx.$queryRaw<Array<{ name: string; definition: string; owner: string }>>(Prisma.sql`
    SELECT p.proname AS name, pg_get_functiondef(p.oid) AS definition, pg_get_userbyid(p.proowner) AS owner
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
      AND p.proname IN (${Prisma.join(input.functions)}) ORDER BY p.proname`) : [];
  if (tables.length !== input.tables.length || functions.length !== input.functions.length) failure('PROTECTED_BRIDGE_SCHEMA_UNPROVEN');
  const pickupSource = input.pickupSource
    ? { pickupSource: await pickupSourceProof(tx, input.personalPickupSource ? 'PERSONAL_PICKUP' : 'CUSTOMER_PICKUP') } : {};
  const partnerReadinessProjection = input.partnerReadinessProjection
    ? { partnerReadinessProjection: await partnerReadinessProjectionProof(tx) } : {};
  const runtimeAcl = input.appliedNames ? await protectedCurrentReleaseRuntimeAclProof(tx, input.appliedNames, environment) : undefined;
  const shipmentEvidence = input.appliedNames?.has(excessShipmentName)
    ? { shipmentEvidenceKinds: await shipmentEvidenceKinds(tx) } : {};
  const newEnums = {
    ...(input.appliedNames?.has(deliveryReceiptsName) && {
      deliveryReceiptStatus: await proveReleaseEnum(tx, 'DispatchDeliveryReceiptStatus', ['PENDING', 'CONFIRMED', 'RETURNED']),
    }),
    ...(input.appliedNames?.has(crmProspectiveContactsName) && {
      crmRelationshipStage: await proveReleaseEnum(tx, 'CrmRelationshipStage',
        ['IDENTIFIED', 'POTENTIAL', 'NEGOTIATING', 'READY_TO_BUY', 'ACTUAL_CUSTOMER']),
    }),
    ...(input.appliedNames?.has(neutralNormalSideName) && {
      normalSide: await proveReleaseEnum(tx, 'AccountingNormalSide', ['DEBIT', 'CREDIT', 'NEUTRAL']),
    }),
    ...(input.appliedNames?.has(projectReturnGuardAdmissionName) && {
      guardProjectReturnStatus: await proveReleaseEnum(tx, 'GuardProjectReturnStatus',
        ['AWAITING_RECEIPT', 'CANCELLED_WITHOUT_DELIVERY', 'RECEIVED']),
    }),
    ...(input.appliedNames?.has('20261125160000_project_return_operational_rework') && {
      projectReturnOperationStatus: await proveReleaseEnum(tx, 'ProjectReturnOperationStatus',
        ['ACTIVE', 'REWORK_REQUESTED', 'RETURNED_TO_LOGISTICS', 'CANCELLED']),
      projectReturnOperationKind: await proveReleaseEnum(tx, 'ProjectReturnOperationKind',
        ['EDITED', 'CANCELLED', 'REWORK_REQUESTED', 'RETURNED_TO_LOGISTICS']),
    }),
  };
  // Existing receipts bind the original catalog proof. Extend it only after the new migration.
  const sepidarOpening = input.appliedNames?.has(sepidarChequeBatchName)
    ? await protectedSepidarOpeningProof(tx, input.appliedNames)
    : input.appliedNames?.has(sepidarOpeningAdmissionName)
      ? { sepidarOpening: await proveClosedSepidarOpening(tx) } : {};
  return { tables, functions, ...pickupSource, ...partnerReadinessProjection,
    ...runtimeAcl, ...shipmentEvidence, ...newEnums, ...sepidarOpening };
}

async function catalog(tx: Prisma.TransactionClient, input: Parameters<typeof catalogProjection>[1]) {
  return catalogHash(await catalogProjection(tx, input));
}

async function proveReleaseEnum(tx: Prisma.TransactionClient, name: string, expected: string[]) {
  const rows = await tx.$queryRaw<Array<{ label: string }>>`
    SELECT enumlabel::text AS label FROM pg_enum
    WHERE enumtypid = to_regtype(format('public.%I', ${name}::text)) ORDER BY enumsortorder`;
  const labels = rows.map(row => row.label);
  if (JSON.stringify(labels) !== JSON.stringify(expected)) failure('PROTECTED_CURRENT_RELEASE_ENUM_DRIFT');
  return labels;
}

async function proveClosedSepidarOpening(tx: Prisma.TransactionClient) {
  const [proof] = await tx.$queryRaw<Array<{ closed: boolean; routines: bigint; grants: bigint }>>`
    WITH controller AS (
      SELECT r.oid FROM pg_roles r JOIN pg_authid a USING (oid)
      WHERE r.rolname = 'sabalan_sepidar_opening_controller'
        AND NOT (r.rolcanlogin OR r.rolsuper OR r.rolcreatedb OR r.rolcreaterole
          OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
        AND a.rolpassword IS NULL AND r.rolconfig IS NULL
        AND NOT EXISTS (SELECT FROM pg_auth_members WHERE roleid = r.oid OR member = r.oid)
        AND NOT EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = r.oid)
        AND NOT EXISTS (SELECT FROM pg_shdepend
          WHERE refclassid = 'pg_authid'::regclass AND refobjid = r.oid AND deptype = 'o')
    ), expected(name, grantee) AS (VALUES
      ('protect_sepidar_customer_opening_admission', NULL),
      ('sepidar_customer_opening_lock', 'sabalan_sepidar_opening_controller'),
      ('sepidar_customer_opening_register_manifest', 'sabalan_sepidar_opening_controller'),
      ('sepidar_customer_opening_runtime_admitted', 'sabalan_application_runtime'),
      ('verify_sepidar_customer_opening_review', NULL)
    ), routines AS (
      SELECT p.*, expected.grantee FROM pg_proc p JOIN expected ON name = p.proname
      WHERE p.pronamespace = 'public'::regnamespace AND p.proowner = current_user::regrole
    ), grants AS (
      SELECT r.grantee AS expected, a.*, pg_get_userbyid(a.grantee) AS recipient
      FROM routines r CROSS JOIN LATERAL aclexplode(COALESCE(r.proacl, acldefault('f', r.proowner))) a
      WHERE a.grantee <> r.proowner OR a.grantor <> r.proowner OR a.is_grantable
    )
    SELECT EXISTS (SELECT FROM controller)
      AND NOT EXISTS (SELECT FROM public.sepidar_customer_opening_manifests)
      AND NOT EXISTS (SELECT FROM public.sepidar_customer_opening_admissions)
      AND NOT EXISTS (SELECT FROM grants WHERE grantee = 0 OR recipient IS DISTINCT FROM expected
        OR privilege_type <> 'EXECUTE' OR grantor <> current_user::regrole OR is_grantable) AS closed,
      (SELECT count(*) FROM routines) AS routines, (SELECT count(*) FROM grants) AS grants`;
  if (!proof?.closed || proof.routines !== 5n || proof.grants !== 3n) {
    failure('PROTECTED_CURRENT_RELEASE_SEPIDAR_OPENING_CLOSED_UNPROVEN');
  }
  return 'CLOSED';
}

export async function protectedSepidarOpeningProof(tx: Prisma.TransactionClient, applied?: ReadonlySet<string>) {
  if (!applied?.has(neutralNormalSideName)) return {};
  const enumRows = await tx.$queryRaw<Array<{ label: string }>>`
    SELECT enumlabel::text AS label FROM pg_catalog.pg_enum
    WHERE enumtypid = 'public."AccountingNormalSide"'::regtype ORDER BY enumsortorder
  `;
  const normalSides = enumRows.map(row => row.label);
  if (normalSides.join(',') !== 'DEBIT,CREDIT,NEUTRAL') failure('PROTECTED_SEPIDAR_OPENING_NORMAL_SIDE_DRIFT');
  if (!applied.has(sepidarOpeningAdmissionName)) return { normalSides };

  const [role] = await tx.$queryRaw<Array<{ admitted: boolean }>>`
    SELECT NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolinherit OR r.rolreplication OR r.rolbypassrls)
      AND r.rolconfig IS NULL AND (r.rolcanlogin OR a.rolpassword IS NULL)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members m WHERE m.member = r.oid OR m.roleid = r.oid)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_db_role_setting s WHERE s.setrole = r.oid)
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_shdepend d
        WHERE d.refclassid = 'pg_catalog.pg_authid'::regclass AND d.refobjid = r.oid AND d.deptype = 'o') AS admitted
    FROM pg_catalog.pg_roles r JOIN pg_catalog.pg_authid a USING (oid)
    WHERE r.rolname = 'sabalan_sepidar_opening_controller'
  `;
  if (!role?.admitted) failure('PROTECTED_SEPIDAR_OPENING_CONTROLLER_UNPROVEN');
  const chequeBatchApplied = applied.has(sepidarChequeBatchName);
  const chequeAnchorAccessApplied = applied.has(sepidarChequeRuntimeName);
  const admissionTables = [...sepidarAdmissionTables,
    ...(chequeBatchApplied ? sepidarChequeBatchTables : []),
    ...(chequeAnchorAccessApplied ? ['accounting_sepidar_opening_cheques'] : [])];
  const admissionFunctions = chequeBatchApplied ? [...sepidarAdmissionFunctions, ...sepidarChequeBatchFunctions] : sepidarAdmissionFunctions;

  const objects = await tx.$queryRaw<Array<{ name: string; owner: string; columnAcl: boolean; grants: CatalogGrant[] }>>(Prisma.sql`
    WITH scoped AS (
      SELECT c.relname AS name, c.relowner AS owner, c.relacl AS acl, 'r'::"char" AS code,
        EXISTS (SELECT FROM pg_catalog.pg_attribute a WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL) AS column_acl
      FROM pg_catalog.pg_class c WHERE c.relnamespace = 'public'::regnamespace
        AND c.relname IN (${Prisma.join(admissionTables)})
      UNION ALL
      SELECT p.proname, p.proowner, p.proacl, 'f'::"char", false
      FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname IN (${Prisma.join(admissionFunctions)})
    )
    SELECT s.name, pg_catalog.pg_get_userbyid(s.owner) AS owner, s.column_acl AS "columnAcl",
      COALESCE((SELECT jsonb_agg(jsonb_build_object('grantee', CASE WHEN a.grantee = 0 THEN '' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
        'privilege', a.privilege_type, 'grantable', a.is_grantable, 'grantor', pg_catalog.pg_get_userbyid(a.grantor)))
        FROM pg_catalog.aclexplode(COALESCE(s.acl, pg_catalog.acldefault(s.code,s.owner))) a WHERE a.grantee <> s.owner), '[]'::jsonb) AS grants
    FROM scoped s
  `);
  const allowed: Record<string, string> = {
    sepidar_customer_opening_lock: 'sabalan_sepidar_opening_controller',
    sepidar_customer_opening_register_manifest: 'sabalan_sepidar_opening_controller',
    sepidar_customer_opening_runtime_admitted: 'sabalan_application_runtime',
    ...(chequeBatchApplied ? { sepidar_cheque_batch_register: 'sabalan_sepidar_opening_controller',
      sepidar_opening_cheques_runtime_admitted: 'sabalan_application_runtime' } : {}),
  };
  const [identity] = await tx.$queryRaw<Array<{ owner: string }>>`SELECT current_user AS owner`;
  if (objects.length !== admissionTables.length + admissionFunctions.length
    || new Set(objects.map(object => object.name)).size !== objects.length
    || objects.some(object => object.columnAcl || object.owner !== identity?.owner
      || JSON.stringify(canonical(object.grants)) !== JSON.stringify(canonical(object.name === 'accounting_sepidar_opening_cheques'
        ? ['INSERT', 'SELECT'].map(privilege => ({ privilege, grantee: 'sabalan_application_runtime', grantable: false, grantor: identity?.owner }))
        : allowed[object.name] ? [{ grantee: allowed[object.name], privilege: 'EXECUTE', grantable: false, grantor: identity?.owner }] : [])))) {
    failure('PROTECTED_SEPIDAR_OPENING_ACL_DRIFT');
  }
  return { normalSides, sepidarOpeningGrants: allowed };
}

/** Also required when discovery finds no pending work. A successful no-op
 * cannot stand in for ownership of the protected deployment operation. */
export async function assertProtectedBridgeMigrationAuthority(database: PrismaClient, inputOwner: Owner) {
  const owner = Object.freeze({ ...inputOwner }), assertBoundary = protectedBoundary(owner);
  assertBoundary();
  await database.$transaction(async tx => { await assertLease(tx, owner); assertBoundary(); }, { maxWait: 1000, timeout: 5000 });
}

/** Protected bridge only; no online/public entry point. The existing
 * coordinated checkpoint flow must first own the native control lock and have
 * advanced its exact lease through remote verification to MUTATION_STARTED.
 * This checks that authority again inside the atomic DDL/native-history TX.
 * A checkpoint flag supplied by a caller is never an admission argument.
 */
export async function applyProtectedBridgeMigration(database: PrismaClient, inputOwner: Owner, name: string, bytes: Buffer) {
  const owner = Object.freeze({ ...inputOwner });
  const input = compileProtectedBridgeMigration(name, bytes), assertBoundary = protectedBoundary(owner);
  assertBoundary();
  return database.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('lock_timeout','250ms',true), set_config('statement_timeout','10000ms',true),
      set_config('search_path','public',true)`;
    const [lock] = await tx.$queryRaw<Array<{ owned: boolean }>>`SELECT pg_try_advisory_xact_lock(741936426::bigint) AS owned`;
    if (!lock?.owned) failure('PROTECTED_BRIDGE_ALREADY_RUNNING');
    await assertLease(tx, owner); assertBoundary();
    const history = await tx.$queryRaw<Array<{ checksum: string; finished: Date | null; logs: string | null }>>`
      SELECT checksum, finished_at AS finished, logs FROM public._prisma_migrations
      WHERE migration_name=${input.name} AND rolled_back_at IS NULL`;
    if (history.length) {
      const logs = history[0].logs;
      if (history.length !== 1 || !history[0].finished || history[0].checksum !== input.sha256 || !logs) {
        failure('PROTECTED_BRIDGE_HISTORY_REQUIRES_INSPECTION');
      }
      let receipt: any;
      try { receipt = JSON.parse(logs); } catch { failure('PROTECTED_BRIDGE_HISTORY_REQUIRES_INSPECTION'); }
      if (receipt?.format !== 'sabalan-protected-bridge/v1' || receipt.sqlSha256 !== input.sha256
        || receipt.catalogSha256 !== await catalog(tx, input)) failure('PROTECTED_BRIDGE_SCHEMA_DRIFT');
      await assertLease(tx, owner); assertBoundary();
      return { applied: false, checksum: input.sha256 };
    }
    for (const statement of input.statements) { assertBoundary(); await tx.$executeRawUnsafe(statement); }
    const catalogSha256 = await catalog(tx, input);
    await assertLease(tx, owner); assertBoundary();
    const receipt = JSON.stringify({ format: 'sabalan-protected-bridge/v1', sqlSha256: input.sha256, catalogSha256 });
    await tx.$executeRaw`INSERT INTO public._prisma_migrations (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
      VALUES (${randomUUID()},${input.sha256},clock_timestamp(),${input.name},${receipt},clock_timestamp(),1)`;
    assertBoundary();
    return { applied: true, checksum: input.sha256 };
  }, { maxWait: 1000, timeout: 15000 });
}

type CurrentFile = ReturnType<typeof compileProtectedCurrentRelease>[number];
const quantityNames = new Set([protectedCurrentReleaseNames[1], protectedCurrentReleaseNames[6]]);
const dutyName = protectedCurrentReleaseNames[9], waybillName = protectedCurrentReleaseNames[10];
function currentCatalogScope(files: CurrentFile[], through: number) {
  const applied = files.slice(0, through + 1);
  const appliedNames = new Set(applied.map(file => file.name));
  const functions = new Set(applied.flatMap(file => file.functions));
  if (applied.some(file => file.name === allocationControllerTransitionName)) {
    functions.delete('keep_customer_allocation_control_closed');
  }
  return { appliedNames, tables: [...new Set(applied.flatMap(file => file.tables))].sort(),
    functions: [...functions].sort(),
    pickupSource: applied.some(file => file.name === pickupSourceName),
    personalPickupSource: applied.some(file => file.name === personalPickupSourceName),
    partnerReadinessProjection: applied.some(file => file.name === partnerReadinessProjectionName) };
}

type ReceiptOwner = Pick<Owner, 'deploymentId' | 'releaseId'>;
type CatalogReceipt = ReceiptOwner & { catalogSha256: string } & (
  { format: typeof LEGACY_CATALOG_RECEIPT; catalogDatabase?: undefined } |
  { format: typeof LOGICAL_CATALOG_RECEIPT; catalogDatabase: CatalogDatabaseIdentity }
);
type CatalogReceiptRow = { checksum: string; finished: boolean | Date | null; logs: string | null };
type LatestCatalogReceipt = { migrationName: string; logs: string; receipt: CatalogReceipt; index: number; files: CurrentFile[] };

function hasReceiptOwner(value: Partial<ReceiptOwner> | null | undefined): value is ReceiptOwner {
  return typeof value?.deploymentId === 'string' && value.deploymentId.length > 0
    && typeof value.releaseId === 'string' && value.releaseId.length > 0;
}

export function parseProtectedCurrentReleaseReceipt(row: CatalogReceiptRow | undefined, files: CurrentFile[], index: number) {
  const file = files[index];
  if (!file || !row?.finished || row.checksum !== file.sha256 || !row.logs) {
    failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN');
  }
  const logs = row.logs;
  let receipt: any;
  try { receipt = JSON.parse(logs); } catch { failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN'); }
  if (![LEGACY_CATALOG_RECEIPT, LOGICAL_CATALOG_RECEIPT].includes(receipt?.format)
    || (file.name === paperName && receipt.format !== LOGICAL_CATALOG_RECEIPT)
    || receipt.sqlSha256 !== file.sha256 || receipt.order !== index || receipt.releaseSetSha256 !== releaseSetSha256(files, index)
    || typeof receipt.catalogSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(receipt.catalogSha256)
    || (receipt.format === LOGICAL_CATALOG_RECEIPT && !isCatalogDatabaseIdentity(receipt.catalogDatabase))
    || (accountingMigration(file.name) && (typeof receipt.accountingRowsSha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(receipt.accountingRowsSha256)))
    || (file.name === sepidarInvoiceName && (typeof receipt.sepidarSeedSha256 !== 'string'
      || !/^[a-f0-9]{64}$/.test(receipt.sepidarSeedSha256)))
    || (file.name === pickupDispatchName && (typeof receipt.pickupDispatchRows !== 'string'
      || !/^\d+:\d+$/.test(receipt.pickupDispatchRows)))
    || (file.name === personalPickupDispatchName && (typeof receipt.personalPickupDispatchRows !== 'string'
      || !/^\d+:\d+$/.test(receipt.personalPickupDispatchRows)))
    || !hasReceiptOwner(receipt)) failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN');
  return { logs, receipt: receipt as CatalogReceipt & Partial<RetryProof> };
}

async function catalogDatabaseIdentity(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRaw<CatalogDatabaseIdentity[]>`SELECT current_database() AS name,
    (SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid,
    (SELECT system_identifier::text FROM pg_control_system()) AS "systemIdentifier"`;
  if (rows.length !== 1) failure('PROTECTED_CATALOG_RESTORE_UNPROVEN');
  return rows[0];
}

// Recovery must see the entire last committed group even before this
// binary can execute a new group. No DDL authority comes from this reader.
function accountingReceiptGroup() {
  let first: CatalogReceipt | undefined;
  return (name: string, receipt: CatalogReceipt) => {
    if (!accountingMigration(name)) return;
    if (receipt.format !== LOGICAL_CATALOG_RECEIPT
      || receipt.deploymentId !== 'deploy-' + receipt.releaseId
      || (first && (first.format !== LOGICAL_CATALOG_RECEIPT
        || first.deploymentId !== receipt.deploymentId || first.releaseId !== receipt.releaseId
        || !sameCatalogDatabase(first.catalogDatabase, receipt.catalogDatabase)))) {
      failure('PROTECTED_ACCOUNTING_RECEIPT_GROUP_UNPROVEN');
    }
    first ??= receipt;
  };
}

async function reviewedLatestCatalogReceipt(tx: Prisma.TransactionClient): Promise<LatestCatalogReceipt | undefined> {
  const accounting = Object.keys(offlineAccountingRelease);
  const names = [...new Set([...protectedCurrentReleaseNames, ...accounting])];
  const rows = await tx.$queryRaw<Array<CatalogReceiptRow & { migrationName: string }>>(Prisma.sql`
    SELECT migration_name AS "migrationName", checksum, finished_at IS NOT NULL AS finished, logs
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL
      AND migration_name IN (${Prisma.join([...names, readerName, dayName, paperName])})`);
  if (!rows.length) return undefined;
  const read = (name: string) => [name, fs.readFileSync(path.join(protectedMigrationDirectory, name, 'migration.sql'))] as const;
  const files = compileProtectedCurrentRelease(protectedCurrentReleaseNames.map(read));
  const group = rows.filter(row => accountingMigration(row.migrationName));
  if (group.length) {
    if (group.length !== accounting.length || rows.length < names.length) failure('PROTECTED_ACCOUNTING_PARTIAL_EPOCH');
    if (!protectedCurrentReleaseNames.includes(accounting[0])) {
      files.push(...compileReleaseFiles(accounting.map(read), accounting, offlineAccountingRelease));
    }
  }
  const hasPaper = rows.some(row => row.migrationName === paperName);
  const hasDay = rows.some(row => row.migrationName === dayName);
  if (hasPaper && !hasDay) failure('PAPER_PREDECESSOR_INVALID');
  if (hasDay || rows.some(row => row.migrationName === readerName)) {
    if (rows.length !== names.length + 1 + Number(hasDay) + Number(hasPaper)
      || group.length !== accounting.length) failure('DIRECT_READER_HISTORY_INVALID');
    files.push(readerFile(read(readerName)[1]));
    if (hasDay) files.push(dayFile(read(dayName)[1]));
    if (hasPaper) files.push(paperFile(read(paperName)[1]));
  }
  const checkGroup = accountingReceiptGroup();
  const index = rows.length - 1;
  const readback = new Map(rows.map(row => [row.migrationName, row]));
  if (readback.size !== rows.length || !files[index]) failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN');
  let latest: LatestCatalogReceipt | undefined;
  for (const [position, file] of files.slice(0, rows.length).entries()) {
    const parsed = parseProtectedCurrentReleaseReceipt(readback.get(file.name), files, position);
    checkGroup(file.name, parsed.receipt);
    if (position === index) latest = { migrationName: file.name, ...parsed, index, files };
  }
  return latest;
}

async function verifyCatalogReceipt(tx: Prisma.TransactionClient, input: Parameters<typeof catalogProjection>[1],
  receipt: CatalogReceipt, migrationName: string, logs: string) {
  await tx.$queryRaw`SELECT set_config('search_path','public',true)`;
  const projection = await catalogProjection(tx, input);
  if (receipt.format === LOGICAL_CATALOG_RECEIPT) {
    if (!isCatalogDatabaseIdentity(receipt.catalogDatabase) || logicalCatalogHash(projection) !== receipt.catalogSha256) {
      failure('PROTECTED_CURRENT_RELEASE_SCHEMA_DRIFT');
    }
    const live = await catalogDatabaseIdentity(tx);
    if (sameCatalogDatabase(receipt.catalogDatabase, live)) return null;
    if (await verifiedQaCatalogOrigin(tx, migrationName, logs, receipt.catalogDatabase, live)) return null;
  } else if (catalogHash(projection) === receipt.catalogSha256) {
    return physicalColumnMap(projection);
  }
  const restored = readProtectedCatalogRestore(process.env.RECOVERY_COORDINATION_DIR || '/app/recovery-coordination');
  const source = restored?.source;
  if (!restored || !source || source.migrationName !== migrationName || source.receiptSha256 !== catalogHash(logs)
    || !sameCatalogDatabase(restored.database, await catalogDatabaseIdentity(tx))) {
    failure('PROTECTED_CURRENT_RELEASE_SCHEMA_DRIFT');
  }
  if (receipt.format === LEGACY_CATALOG_RECEIPT
    ? !source.physicalColumns || legacyRestoredCatalogHash(projection, source.physicalColumns) !== receipt.catalogSha256
    : source.physicalColumns !== null || (restored.database.systemIdentifier !== receipt.catalogDatabase?.systemIdentifier
      && !await verifiedQaCatalogOrigin(tx, migrationName, logs, receipt.catalogDatabase, restored.database, source.database))) {
    failure('PROTECTED_CURRENT_RELEASE_SCHEMA_DRIFT');
  }
  const finalized = await tx.recoveryOperation.findUnique({
    where: { id: restored.operationId }, select: { source: true, status: true, encryptedSha256: true },
  });
  if (finalized?.source !== 'RESTORED' || finalized.status !== 'COMPLETED'
    || finalized.encryptedSha256 !== restored.checkpointSha256) failure('PROTECTED_CATALOG_RESTORE_UNPROVEN');
  return source.physicalColumns;
}

type CatalogVerification = {
  independentDrill?: boolean;
  smsTarget?: import('./deploymentDrillRoleTarget').RoleDrillTarget;
};

async function checkpointCatalog(tx: Prisma.TransactionClient, options: CatalogVerification = {}, source?: ProtectedCatalogSource) {
  const latest = await reviewedLatestCatalogReceipt(tx);
  const marker = await tx.$queryRaw<Array<{ present: boolean }>>`SELECT EXISTS (
    SELECT FROM public._prisma_migrations WHERE migration_name='20261228170000_sms_tracking') AS present`;
  if (marker.length !== 1 || typeof marker[0].present !== 'boolean') failure('SMS_MIGRATION_HISTORY_INVALID');
  if (!marker[0].present) {
    if (process.env.DEPLOYMENT_SMS_INSTALLATION_SHA256 !== undefined) failure('SMS_RECEIPT_CHANGED');
    if (!latest) return undefined;
    if (latest.migrationName === paperName) {
      const { assertSmsBaseline } = await import('./protectedSmsMigration');
      await assertSmsBaseline(tx, latest.logs);
    }
    return { ...latest, scope: currentCatalogScope(latest.files, latest.index), smsInstallation: undefined };
  }
  if (!latest || latest.migrationName !== paperName) failure('SMS_PAPER_HISTORY_REQUIRED');
  let original;
  if (options.independentDrill) {
    const plan = options.smsTarget;
    if (!plan || !source?.smsInstallation || plan.checkpointId !== source.deploymentId
      || !sameCatalogDatabase(plan.sourceDatabase, source.database)) failure('DRILL_SMS_SOURCE_UNPROVEN');
    const { assertDrillSmsInstallation } = await import('./deploymentDrillRoleTarget');
    const installation = Object.freeze({ ...source.smsInstallation });
    assertDrillSmsInstallation(plan, installation);
    original = { database: plan.sourceDatabase, installation };
  } else {
    if (options.smsTarget) failure('DRILL_SMS_SOURCE_UNPROVEN');
    original = (await import('./nativeSmsAuthority')).originalSmsInstallation();
  }
  const { packagedSmsSources } = await import('./directMaintenanceCatalog');
  const { readInstalledSmsReceipt } = await import('./protectedSmsMigration');
  const sms = await readInstalledSmsReceipt(tx, packagedSmsSources(), latest.logs, latest.files, original.installation);
  if (!sameCatalogDatabase(original.database, sms.receipt.catalogDatabase)) failure('SMS_RECEIPT_CHANGED');
  const scope = currentCatalogScope(latest.files, latest.index);
  if (sms.measurementName) scope.appliedNames.add(sms.measurementName);
  scope.appliedNames.add(sms.migrationName);
  if (sms.loadingsName) scope.appliedNames.add(sms.loadingsName);
  scope.tables = [...new Set([...scope.tables, 'sms_tracking_activation', 'sms_delivery_records'])].sort();
  return { ...sms, scope, smsInstallation: original.installation };
}

// A current-ledger check must verify the installed epoch, not feed the
// successor into the Paper-only planner. This path cannot execute DDL.
export async function verifyInstalledSmsCatalog(database: PrismaClient) {
  await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    const latest = await checkpointCatalog(tx);
    if (!latest?.smsInstallation) failure('SMS_RECEIPT_REQUIRED');
    await verifyCatalogReceipt(tx, latest.scope, latest.receipt, latest.migrationName, latest.logs);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 30000 });
}

export async function captureProtectedCatalogSource(database: PrismaClient, deploymentId: string): Promise<ProtectedCatalogSource | undefined> {
  return database.$transaction(async tx => {
    const latest = await checkpointCatalog(tx);
    if (!latest) return undefined;
    const physicalColumns = await verifyCatalogReceipt(tx, latest.scope,
      latest.receipt, latest.migrationName, latest.logs);
    return { format: 'sabalan-protected-catalog-source/v1', deploymentId, database: await catalogDatabaseIdentity(tx),
      migrationName: latest.migrationName, receiptSha256: catalogHash(latest.logs), physicalColumns,
      ...(latest.smsInstallation && { smsInstallation: latest.smsInstallation }),
      ...(latest.migrationName === reusableAllocationPricingName && {
        accountingRowsSha256: await accountingCheckpointDigest(tx, false),
      }) };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 30000 });
}

export async function verifyProtectedCatalogCheckpointDatabase(database: PrismaClient, source: ProtectedCatalogSource,
  environment: NodeJS.ProcessEnv, options: CatalogVerification = {}): Promise<CatalogDatabaseIdentity> {
  return database.$transaction(async tx => {
    const latest = await checkpointCatalog(tx, options, source);
    if (!latest || latest.migrationName !== source.migrationName || catalogHash(latest.logs) !== source.receiptSha256
      || !isDeepStrictEqual(latest.smsInstallation, source.smsInstallation)) {
      failure('PROTECTED_CATALOG_RESTORE_UNPROVEN');
    }
    await tx.$queryRaw`SELECT set_config('search_path','public',true)`;
    const projection = await catalogProjection(tx, latest.scope, environment);
    const actual = latest.receipt.format === LEGACY_CATALOG_RECEIPT && source.physicalColumns
      ? legacyRestoredCatalogHash(projection, source.physicalColumns)
      : latest.receipt.format === LOGICAL_CATALOG_RECEIPT && source.physicalColumns === null
        && (latest.receipt.catalogDatabase?.systemIdentifier === source.database.systemIdentifier
          || (!options.independentDrill && await verifiedQaCatalogOrigin(tx, latest.migrationName, latest.logs,
            latest.receipt.catalogDatabase, await catalogDatabaseIdentity(tx), source.database)))
        ? logicalCatalogHash(projection) : failure('PROTECTED_CATALOG_RESTORE_UNPROVEN');
    if (actual !== latest.receipt.catalogSha256) failure('PROTECTED_CURRENT_RELEASE_SCHEMA_DRIFT');
    // Older checkpoints predate the row digest. New accounting writes always
    // require one, and every restore carrying one must match before promotion.
    if (source.accountingRowsSha256 !== undefined && (latest.migrationName !== reusableAllocationPricingName
      || source.accountingRowsSha256 !== await accountingCheckpointDigest(tx, false))) {
      failure('PROTECTED_ACCOUNTING_CHECKPOINT_ROWS_CHANGED');
    }
    const identity = await catalogDatabaseIdentity(tx);
    if (options.smsTarget && (!latest.smsInstallation || !options.independentDrill
      || identity.systemIdentifier !== options.smsTarget.targetDatabase.systemIdentifier
      || identity.oid === options.smsTarget.targetDatabase.oid)) failure('DRILL_SMS_TARGET_CHANGED');
    if (!options.independentDrill && identity.systemIdentifier !== source.database.systemIdentifier) failure('PROTECTED_CATALOG_RESTORE_UNPROVEN');
    return identity;
  }, { maxWait: 1000, timeout: 30000 });
}

type CatalogGrant = { grantee: string; privilege: string; grantable: boolean; grantor: string };
type RuntimeAclObject = {
  kind: 'table' | 'function'; name: string; owner: string; securityDefiner: boolean;
  columnAcl: boolean; ownerPrivileges: string[]; grants: CatalogGrant[];
};
type RuntimeAclCatalog = {
  $queryRaw<T>(query: TemplateStringsArray | Prisma.Sql, ...values: unknown[]): Promise<T>;
};

/** Check the live ACL before committing a receipt, and again when proving a retry.
 * The protected role cutover can legally change these exact table grants once.
 * Both admitted states commit to the same reviewed policy. */
export async function protectedCurrentReleaseRuntimeAclProof(tx: RuntimeAclCatalog,
  appliedNames: ReadonlySet<string>, env: NodeJS.ProcessEnv = process.env) {
  if (!appliedNames.has(customerCardInsertName)) return undefined;

  const tableGrants: Record<string, string[]> = { crm_customer_cards: ['DELETE', 'INSERT', 'SELECT'] };
  const routineDefiners: Record<string, boolean> = { guard_customer_card_membership: false, init_customer_card: false };
  if (appliedNames.has(protectPartnerNumberReservationName)) {
    tableGrants.partner_commercial_numbers = ['SELECT'];
    routineDefiners.partner_reserve_number = true;
  }
  if (appliedNames.has(runtimeDisclosureRevisionName)) {
    tableGrants.performance_disclosure_revision = ['SELECT', 'UPDATE'];
    routineDefiners.performance_guard_canonical_write = true;
    routineDefiners.performance_preserve_first_write = false;
  }
  if (appliedNames.has(runtimeReferenceRowLocksName)) {
    Object.assign(tableGrants, {
      external_driver_documents: ['INSERT', 'SELECT', 'UPDATE'],
      external_vehicle_documents: ['INSERT', 'SELECT', 'UPDATE'],
      partner_commercial_accounts: ['INSERT', 'SELECT', 'UPDATE'],
      partner_commercial_numbers: ['SELECT', 'UPDATE'],
      partner_duplicate_customer_matches: ['INSERT', 'SELECT', 'UPDATE'],
      partner_identity_evidence: ['SELECT', 'UPDATE'],
      partner_terms_policies: ['SELECT', 'UPDATE'],
      simple_performance_profiles: ['INSERT', 'SELECT', 'UPDATE'],
    });
    routineDefiners.protect_runtime_reference_row = false;
  }

  if (appliedNames.has(runtimeDispatchPermissionsName)) {
    Object.assign(tableGrants, {
      logistics_loading_lines: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
      shipment_quantity_evidence: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
    });
    routineDefiners.protect_runtime_loading_line_write = false;
    routineDefiners.prevent_shipment_quantity_evidence_mutation = false;
  }
  if (appliedNames.has(runtimeDriverAssignmentName)) {
    Object.assign(tableGrants, {
      driver_vehicle_assignments: ['INSERT', 'SELECT', 'UPDATE'],
      external_driver_vehicle_assignments: ['INSERT', 'SELECT', 'UPDATE'],
    });
    routineDefiners.protect_runtime_driver_assignment_identity = false;
  }
  if (appliedNames.has(runtimePartnerReceiptName)) {
    Object.assign(tableGrants, {
      partner_case_events: ['INSERT', 'SELECT', 'UPDATE'],
      partner_payment_installments: ['INSERT', 'SELECT', 'UPDATE'],
      partner_payment_plans: ['INSERT', 'SELECT', 'UPDATE'],
      partner_retail_receipt_allocations: ['INSERT', 'SELECT', 'UPDATE'],
      partner_retail_receipts: ['INSERT', 'SELECT', 'UPDATE'],
    });
    routineDefiners.protect_runtime_partner_receipt_assembly = false;
  }

  if (appliedNames.has(runtimePartnerInquiryEvidenceName)) {
    Object.assign(tableGrants, {
      partner_conversion_dispositions: ['INSERT', 'SELECT', 'UPDATE'],
      partner_inquiry_approvals: ['INSERT', 'SELECT', 'UPDATE'],
      partner_inquiry_assignments: ['INSERT', 'SELECT', 'UPDATE'],
      partner_profile_responder_assignments: ['INSERT', 'SELECT', 'UPDATE'],
      sales_contract_draft_audits: ['INSERT', 'SELECT', 'UPDATE'],
      sales_contract_seller_audits: ['INSERT', 'SELECT', 'UPDATE'],
    });
    routineDefiners.protect_runtime_reference_row = false;
  }

  // These migrations grant privileges even when the verified role is dormant.
  const appendOnlyTables = [
    ...(appliedNames.has(advanceMovementsName) ? [advanceMovementsTable] : []),
    ...(appliedNames.has(stoneReceiptName) ? ['stone_return_receipts'] : []),
    ...(appliedNames.has(stoneDraftName) ? ['stone_return_allocation_drafts', 'stone_return_allocation_draft_rows'] : []),
    ...(appliedNames.has(stoneFinalizationName) ? ['stone_return_finalizations'] : []),
    ...(appliedNames.has(sellerCommitmentPermissionsName) ? sellerCommitmentTables : []),
  ];
  for (const table of appendOnlyTables) tableGrants[table] = ['INSERT', 'SELECT'];
  const dormantGrantTables = new Set(appendOnlyTables);
  if (appliedNames.has(advanceMovementsName)) {
    routineDefiners.bind_customer_advance_owner = false;
    routineDefiners.verify_customer_advance_designation = false;
    routineDefiners.reject_advance_change = false;
  }
  if (appliedNames.has(dispatchTripName)) routineDefiners.check_sales_invoice_scope = false;
  if (appliedNames.has(projectReturnPostingsName)) {
    routineDefiners.accounting_reject_immutable_change = false;
    const granted = appliedNames.has(projectReturnRuntimeName);
    for (const table of returnPostingTables) {
      tableGrants[table] = granted ? ['INSERT', 'SELECT'] : [];
      if (granted) dormantGrantTables.add(table);
    }
  }
  if (appliedNames.has(historicalBuyerConfirmationName)) {
    const runtimeRead = appliedNames.has(historicalBuyerConfirmationRuntimeName);
    tableGrants[historicalBuyerConfirmationTable] = runtimeRead ? ['SELECT'] : [];
    if (runtimeRead) dormantGrantTables.add(historicalBuyerConfirmationTable);
  }
  if (appliedNames.has(sepidarInvoiceName)) tableGrants.sepidar_dispatch_invoices = ['DELETE', 'INSERT', 'SELECT'];
  const split = configuredProtectedDatabaseRoleRecovery(env);
  const runtime = split?.roles.runtime ?? 'sabalan_application_runtime';
  const [identity] = await tx.$queryRaw<Array<{ admitted: boolean; owner: string; database: string; login: boolean }>>`
    SELECT current_user AS owner, current_database() AS database, runtime.rolcanlogin AS login,
      (current_user = session_user AND control.rolname = session_user AND control.rolsuper AND control.rolcanlogin
        AND NOT (runtime.rolsuper OR runtime.rolcreatedb OR runtime.rolcreaterole OR runtime.rolinherit
          OR runtime.rolreplication OR runtime.rolbypassrls)
        AND runtime.rolconfig IS NULL AND (runtime.rolcanlogin OR auth.rolpassword IS NULL)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE member = runtime.oid OR roleid = runtime.oid)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_db_role_setting WHERE setrole = runtime.oid)
        AND NOT EXISTS (SELECT FROM pg_catalog.pg_shdepend
          WHERE refclassid = 'pg_catalog.pg_authid'::regclass AND refobjid = runtime.oid AND deptype = 'o')) AS admitted
    FROM pg_catalog.pg_roles runtime JOIN pg_catalog.pg_authid auth USING (oid)
    JOIN pg_catalog.pg_database db ON db.datname = current_database()
    JOIN pg_catalog.pg_roles control ON control.oid = db.datdba
    WHERE runtime.rolname = ${runtime}
  `;
  if (!identity?.admitted || identity.login !== Boolean(split) || (split && identity.database !== split.source)) {
    failure('PROTECTED_CURRENT_RELEASE_RUNTIME_ROLE_UNPROVEN');
  }

  const objects = await tx.$queryRaw<RuntimeAclObject[]>(Prisma.sql`
    WITH objects AS (
      SELECT 'table' AS kind, c.relname AS name, c.relowner AS owner, c.relacl AS acl, 'r'::"char" AS code,
        false AS security_definer, EXISTS (SELECT FROM pg_catalog.pg_attribute a
          WHERE a.attrelid = c.oid AND a.attacl IS NOT NULL) AS column_acl
      FROM pg_catalog.pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')
        AND c.relname IN (${Prisma.join(Object.keys(tableGrants))})
      UNION ALL
      SELECT 'function', p.proname, p.proowner, p.proacl, 'f'::"char", p.prosecdef, false
      FROM pg_catalog.pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
        AND p.pronargs = 0 AND p.proname IN (${Prisma.join(Object.keys(routineDefiners))})
    )
    SELECT kind, name, pg_catalog.pg_get_userbyid(owner) AS owner, security_definer AS "securityDefiner",
      column_acl AS "columnAcl", ARRAY(SELECT d.privilege_type
        FROM pg_catalog.aclexplode(pg_catalog.acldefault(code, owner)) d WHERE d.grantee = owner) AS "ownerPrivileges",
      COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'grantee', CASE WHEN a.grantee = 0 THEN '' ELSE pg_catalog.pg_get_userbyid(a.grantee) END,
        'privilege', a.privilege_type, 'grantable', a.is_grantable, 'grantor', pg_catalog.pg_get_userbyid(a.grantor)))
        FROM pg_catalog.aclexplode(COALESCE(acl, pg_catalog.acldefault(code, owner))) a), '[]'::jsonb) AS grants
    FROM objects
  `);
  const grantKey = (grant: CatalogGrant) => JSON.stringify([grant.grantee, grant.privilege, grant.grantable, grant.grantor]);
  if (objects.length !== Object.keys(tableGrants).length + Object.keys(routineDefiners).length) {
    failure('PROTECTED_CURRENT_RELEASE_RUNTIME_ACL_DRIFT');
  }
  for (const object of objects) {
    const expected: CatalogGrant[] = object.ownerPrivileges.map(privilege =>
      ({ grantee: identity.owner, privilege, grantable: false, grantor: identity.owner }));
    if (object.kind === 'table' && (split || dormantGrantTables.has(object.name))) {
      expected.push(...tableGrants[object.name].map(privilege =>
        ({ grantee: runtime, privilege, grantable: false, grantor: identity.owner })));
    }
    if (object.kind === 'function' && !routineDefiners[object.name]) {
      expected.push({ grantee: '', privilege: 'EXECUTE', grantable: false, grantor: identity.owner });
    }
    if (object.owner !== identity.owner || object.columnAcl
      || object.securityDefiner !== (object.kind === 'function' && routineDefiners[object.name])
      || JSON.stringify(object.grants.map(grantKey).sort()) !== JSON.stringify(expected.map(grantKey).sort())) {
      failure('PROTECTED_CURRENT_RELEASE_RUNTIME_ACL_DRIFT');
    }
  }
  return { runtimeAcl: { tableGrants, routineDefiners } };
}

async function shipmentEvidenceKinds(tx: Prisma.TransactionClient) {
  const rows = await tx.$queryRaw<Array<{ label: string }>>`
    SELECT enumlabel::text AS label FROM pg_enum
    WHERE enumtypid = 'public."ShipmentQuantityEvidenceKind"'::regtype ORDER BY enumsortorder`;
  const labels = rows.map(row => row.label);
  const expected = ['CONTRACTED_SET', 'ALLOCATION_FINALIZED', 'ALLOCATION_RELEASED', 'PHYSICAL_EXIT', 'MANUAL_OUTAGE_EXIT',
    'DISPATCH_CORRECTION_DRAFT', 'DISPATCH_CORRECTION_POSTED', 'LEGACY_UNRECONCILED_RESERVED', 'LEGACY_DISPATCHED',
    'LEGACY_RELEASED', 'LEGACY_STILL_RESERVED', 'PROJECTION_STALE', 'EVIDENCE_CONFLICT', 'GUARD_RETURN_VERIFIED', 'EXCESS_RETURN_FINALIZED'];
  if (JSON.stringify(labels) !== JSON.stringify(expected)) failure('PROTECTED_CURRENT_RELEASE_SHIPMENT_ENUM_DRIFT');
  return labels;
}

async function sepidarSeedProof(tx: Prisma.TransactionClient, source: 'legacy' | 'invoices') {
  const rows = source === 'legacy'
    ? Prisma.sql`SELECT id, "sepidarLoadingReference" AS number, NULL::numeric AS amount FROM public.logistics_loadings
        WHERE "sepidarLoadingReference" IS NOT NULL`
    : Prisma.sql`SELECT "loadingId" AS id, number, "amountRial" AS amount FROM public.sepidar_dispatch_invoices`;
  const [result] = await tx.$queryRaw<Array<{ digest: string }>>(Prisma.sql`
    SELECT encode(sha256(convert_to(coalesce(jsonb_agg(jsonb_build_array(id, number, amount)
      ORDER BY id COLLATE "C", number COLLATE "C")::text, '[]'), 'UTF8')), 'hex') AS digest FROM (${rows}) seed`);
  return result.digest;
}

async function partnerReadinessProjectionProof(tx: Prisma.TransactionClient) {
  const [view] = await tx.$queryRaw<Array<{ definition: string; owner: string; options: string[] }>>`
    SELECT pg_get_viewdef(relation.oid, false) AS definition, pg_get_userbyid(relation.relowner) AS owner,
      relation.reloptions AS options
    FROM pg_class relation
    JOIN pg_namespace namespace ON namespace.oid = relation.relnamespace
    WHERE namespace.nspname = 'public' AND relation.relname = 'partner_release_readiness_completed'
      AND relation.relkind = 'v' AND relation.relowner = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND relation.reloptions = ARRAY['security_barrier=true']
  `;
  if (!view?.definition) failure('PROTECTED_CURRENT_RELEASE_PARTNER_READINESS_VIEW_UNPROVEN');
  return view;
}

async function pickupSourceProof(tx: Prisma.TransactionClient, lastLabel: 'EXTERNAL' | 'CUSTOMER_PICKUP' | 'PERSONAL_PICKUP') {
  const rows = await tx.$queryRaw<Array<{ label: string }>>`
    SELECT e.enumlabel::text AS label FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid
    JOIN pg_namespace n ON n.oid=t.typnamespace
    WHERE n.nspname='public' AND t.typname='GuardDriverSource' ORDER BY e.enumsortorder`;
  const labels = rows.map(row => row.label);
  const orderedLabels = ['INTERNAL', 'EXTERNAL', 'CUSTOMER_PICKUP', 'PERSONAL_PICKUP'];
  const expected = orderedLabels.slice(0, orderedLabels.indexOf(lastLabel) + 1);
  if (labels.length !== expected.length || labels.some((label, index) => label !== expected[index])) {
    failure('PROTECTED_CURRENT_RELEASE_PICKUP_SOURCE_UNPROVEN');
  }
  return labels;
}

async function pickupDispatchRows(tx: Prisma.TransactionClient) {
  const [rows] = await tx.$queryRaw<Array<{ turns: string; sessions: string }>>`
    SELECT (SELECT COUNT(*)::text FROM public.guard_driver_queue_turns) AS turns,
      (SELECT COUNT(*)::text FROM public.dispatch_confirmation_sessions) AS sessions`;
  return [rows.turns, rows.sessions].join(':');
}

async function assertPickupDispatchSchema(tx: Prisma.TransactionClient) {
  const [proof] = await tx.$queryRaw<Array<{ checks: bigint; plateIndex: boolean; verificationEmpty: boolean }>>`
    SELECT (SELECT COUNT(*) FROM pg_constraint
      WHERE contype='c' AND convalidated AND (
        (conrelid='public.guard_driver_queue_turns'::regclass AND conname='guard_driver_queue_source_shape'
          AND strpos(pg_get_constraintdef(oid), '''CUSTOMER_PICKUP''') > 0)
        OR (conrelid='public.dispatch_confirmation_sessions'::regclass AND conname='dispatch_confirmation_sessions_method_check'
          AND strpos(pg_get_constraintdef(oid), '''CUSTOMER_PICKUP_OTP''') > 0))) AS checks,
      EXISTS (SELECT FROM pg_index
        WHERE indexrelid='public.guard_driver_queue_one_open_customer_pickup_plate'::regclass
          AND indrelid='public.guard_driver_queue_turns'::regclass AND indisunique AND indisready AND indisvalid
          AND indexprs IS NOT NULL AND indpred IS NOT NULL) AS "plateIndex",
      NOT EXISTS (SELECT FROM public.dispatch_pickup_verifications) AS "verificationEmpty"`;
  if (proof?.checks !== 2n || !proof.plateIndex || !proof.verificationEmpty) {
    failure('PROTECTED_CURRENT_RELEASE_PICKUP_DISPATCH_UNPROVEN');
  }
}
function quantityColumns(file: CurrentFile) {
  return file.statements.map(statement => {
    const match = /^\s*(?:--[^\n]*\n\s*)*ALTER TABLE\s+"([a-z_]+)"\s+ALTER COLUMN\s+"([A-Za-z]+)"\s+TYPE DECIMAL\(65,30\);\s*$/i.exec(statement);
    if (!match) failure('PROTECTED_CURRENT_RELEASE_QUANTITY_SQL_UNPROVEN');
    return { table: match[1], column: match[2] };
  });
}
async function quantityProof(tx: Prisma.TransactionClient, file: CurrentFile, before: boolean) {
  const columns = quantityColumns(file), records: unknown[] = [];
  for (const { table, column } of columns) {
    const catalogRows = await tx.$queryRawUnsafe<Array<{ type: string }>>(`SELECT format_type(a.atttypid,a.atttypmod) AS type
      FROM pg_attribute a WHERE a.attrelid='public."${table}"'::regclass AND a.attname='${column}' AND NOT a.attisdropped`);
    if (catalogRows.length !== 1 || !/^numeric(?:\(\d+,\d+\))?$/.test(catalogRows[0].type)
      || (!before && catalogRows[0].type !== 'numeric(65,30)')) failure('PROTECTED_CURRENT_RELEASE_QUANTITY_TYPE_UNPROVEN');
    const rows = await tx.$queryRawUnsafe<Array<{ total: string; nonnull: string; digest: string }>>(`SELECT COUNT(*)::text AS total,
      COUNT("${column}")::text AS nonnull,
      md5(COALESCE(string_agg(trim_scale("${column}")::text, '|' ORDER BY trim_scale("${column}")::text),'')) AS digest
      FROM public."${table}"`);
    if (rows.length !== 1) failure('PROTECTED_CURRENT_RELEASE_QUANTITY_PROOF_UNPROVEN');
    records.push({ table, column, ...rows[0] });
  }
  return sha(JSON.stringify(records));
}
async function dutyProof(tx: Prisma.TransactionClient, after: boolean) {
  const rows = await tx.$queryRaw<Array<{ definition: string; validated: boolean; count: string }>>`
    SELECT pg_get_constraintdef(c.oid) AS definition,c.convalidated AS validated,
      (SELECT COUNT(*)::text FROM public.hr_duties) AS count
    FROM pg_constraint c WHERE c.conrelid='public.hr_duties'::regclass
      AND c.conname='duty_deadline_required_for_other_sources'`;
  const row = rows[0];
  if (rows.length !== 1 || !row.validated || !row.definition.includes('CONTRACT_DISPATCH')
    || row.definition.includes('PURCHASING_INQUIRY') !== after) failure('PROTECTED_CURRENT_RELEASE_DUTY_CONSTRAINT_UNPROVEN');
  return row.count;
}
async function sequenceProof(tx: Prisma.TransactionClient, after: boolean) {
  const rows = await tx.$queryRaw<Array<{ minimum: bigint; start: bigint }>>`
    SELECT min_value AS minimum,start_value AS start FROM pg_sequences
    WHERE schemaname='public' AND sequencename='accounting_dispatch_waybill_number_seq'`;
  if (rows.length !== 1 || rows[0].minimum !== BigInt(after ? 0 : 1)
    || rows[0].start !== 1000000001n) failure('PROTECTED_CURRENT_RELEASE_SEQUENCE_UNPROVEN');
  let stateProof: string | null = null;
  if (after) {
    const state = await tx.$queryRaw<Array<{ last_value: bigint; is_called: boolean }>>`
      SELECT last_value,is_called FROM public.accounting_dispatch_waybill_number_seq`;
    if (state.length !== 1 || state[0].last_value !== 0n || state[0].is_called) failure('PROTECTED_CURRENT_RELEASE_SEQUENCE_UNPROVEN');
    stateProof = sha(JSON.stringify({ minimum: rows[0].minimum.toString(), start: rows[0].start.toString(),
      last: state[0].last_value.toString(), called: state[0].is_called }));
  }
  return stateProof;
}

// The accounting epoch is schema-only. Compare complete legacy rows inside
// the DDL transaction, ignoring only newly added, still-null columns. Keep
// payloads in PostgreSQL and aggregate fixed-size row digests in stable order.
const accountingMigration = (name: string) => Object.prototype.hasOwnProperty.call(offlineAccountingRelease, name);
async function accountingRows(tx: Prisma.TransactionClient, name: string, after: boolean): Promise<string> {
  const empty = sha(name + ':empty');
  if (name === advanceMovementsName || name === tripReservationsName) {
    if (after || name === tripReservationsName) {
      const [row] = await tx.$queryRaw<{ clear: boolean }[]>`SELECT NOT EXISTS
        (SELECT FROM public.accounting_customer_advance_movements) AS clear`;
      if (!row?.clear) failure('PROTECTED_ADVANCE_HISTORY_NOT_EMPTY');
    }
    return empty;
  }
  if (name === projectReturnPostingsName || name === projectReturnRuntimeName) {
    if (after || name === projectReturnRuntimeName) {
      const [row] = await tx.$queryRaw<{ clear: boolean }[]>`SELECT
        NOT EXISTS (SELECT FROM public.project_return_postings) AND
        NOT EXISTS (SELECT FROM public.project_return_credit_reversals) AS clear`;
      if (!row?.clear) failure('PROTECTED_RETURN_HISTORY_NOT_EMPTY');
    }
    return empty;
  }
  let source: Prisma.Sql;
  if (name === dispatchTripName) {
    source = after ? Prisma.sql`SELECT to_jsonb(t) - 'splitFromId' - 'queueTurnId' AS payload,
      ("splitFromId" IS NULL AND "queueTurnId" IS NULL) AS valid FROM public.sales_dispatch_invoices t`
      : Prisma.sql`SELECT to_jsonb(t) AS payload, true AS valid FROM public.sales_dispatch_invoices t`;
  } else if (name === dispatchSettlementName) {
    source = after ? Prisma.sql`SELECT to_jsonb(t) - 'dispatchInvoiceId' AS payload,
      "dispatchInvoiceId" IS NULL AS valid FROM public.accounting_commercial_customer_invoices t`
      : Prisma.sql`SELECT to_jsonb(t) AS payload, true AS valid FROM public.accounting_commercial_customer_invoices t`;
  } else if (name === projectReturnDeliveryName) {
    source = Prisma.sql`SELECT to_jsonb(t) AS payload, true AS valid FROM public.shipment_quantity_evidence t`;
  } else return failure('PROTECTED_ACCOUNTING_SOURCE_UNKNOWN');

  const [proof] = await tx.$queryRaw<{ digest: string; valid: boolean }[]>(Prisma.sql`
    SELECT encode(sha256(convert_to(coalesce(string_agg(h, '' ORDER BY h COLLATE "C"), ''), 'UTF8')), 'hex') AS digest,
      coalesce(bool_and(valid), true) AS valid
    FROM (SELECT encode(sha256(convert_to(payload::text,'UTF8')), 'hex') AS h, valid FROM (${source}) legacy) hashed`);
  if (!proof?.valid || !/^[a-f0-9]{64}$/.test(proof.digest)) failure('PROTECTED_ACCOUNTING_ROWS_UNPROVEN');
  return sha(name + ':' + proof.digest);
}

// The three row sets predate this epoch. Exclude only the new nullable
// columns after DDL, with their null values enforced by accountingRows.
async function accountingCheckpointDigest(tx: Prisma.TransactionClient, after: boolean) {
  const proofs: Record<string, string> = {};
  for (const name of [dispatchTripName, dispatchSettlementName, projectReturnDeliveryName]) {
    proofs[name] = await accountingRows(tx, name, after);
  }
  return sha(JSON.stringify(canonical(proofs)));
}

type RetryProof = { quantityProofSha256: string | null; dutyRows: string | null; sequenceProofSha256: string | null;
  pickupDispatchRows?: string; personalPickupDispatchRows?: string; sepidarSeedSha256?: string; accountingRowsSha256?: string };
export function assertProtectedCurrentReleaseRetryEvidence(receipt: Partial<ReceiptOwner & RetryProof> | null | undefined,
  owner: Owner | null, observed: RetryProof) {
  if (!hasReceiptOwner(receipt)) failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN');
  if (!owner || receipt.deploymentId !== owner.deploymentId || receipt.releaseId !== owner.releaseId) return;
  for (const key of ['quantityProofSha256', 'dutyRows', 'sequenceProofSha256', 'pickupDispatchRows', 'personalPickupDispatchRows', 'sepidarSeedSha256', 'accountingRowsSha256'] as const) {
    if (receipt[key] !== observed[key]) failure('PROTECTED_CURRENT_RELEASE_RETRY_DATA_DRIFT');
  }
}

function completedReleasePrefix(files: CurrentFile[], applied: ReadonlySet<string>, native = false) {
  const expected = native ? [...protectedCurrentReleaseNames, ...Object.keys(offlineAccountingRelease)] : protectedCurrentReleaseNames;
  if (files.length !== expected.length || files.some((file, index) => file.name !== expected[index])) {
    failure('PROTECTED_CURRENT_RELEASE_SET_UNPROVEN');
  }
  const firstPending = files.findIndex(file => !applied.has(file.name));
  const completed = firstPending < 0 ? files.length : firstPending;
  // A committed fraction of this schema-only epoch cannot be a legitimate retry.
  const accounting = files.filter(file => accountingMigration(file.name));
  if (accounting.length) {
    const names = Object.keys(offlineAccountingRelease);
    const start = files.findIndex(file => accountingMigration(file.name));
    if (accounting.length !== names.length || !protectedReleaseEpochEnds.includes(start)
      || !native || start !== protectedCurrentReleaseNames.length || start + names.length !== files.length || names.some((name, offset) => files[start + offset]?.name !== name)
      || (completed > start && completed < start + names.length)) failure('PROTECTED_ACCOUNTING_PARTIAL_EPOCH');
  }
  if (files.slice(completed).some(file => applied.has(file.name))) failure('PROTECTED_CURRENT_RELEASE_PARTIAL_HISTORY');
  return completed;
}

// A synthetic current operation spans the historical epoch boundary. The
// eleventh receipt proves zero at commit. The thirteenth then changes both
// the minimum and the next value. Validate each at its own boundary.
async function verifyWaybillState(tx: Prisma.TransactionClient, files: CurrentFile[], completed: number,
  owner: Owner, original: CatalogReceipt & Partial<RetryProof>) {
  const identity = syntheticIdentity();
  if (completed < 13 || !identity) return sequenceProof(tx, true);
  const atZero = 'da9bc530d2227889c496be6b731eba7130f70e56be451c7538bdd82c46ceb8b2';
  if (identity.stage !== 'current' || identity.operation !== owner.deploymentId
    || files[10].name !== '20261107000100_restart_dispatch_waybill_sequence_at_zero'
    || files[12].name !== '20261108000100_start_new_waybill_numbers_at_one'
    || files[12].sha256 !== '0919aa0d52d804324e5754d2f4b31291567778bb35aa77e6b50ca0fb7281e637'
    || original.sequenceProofSha256 !== atZero) failure('PROTECTED_CURRENT_RELEASE_SEQUENCE_UNPROVEN');
  const database = await catalogDatabaseIdentity(tx);
  if (!sameCatalogDatabase(database, { name:identity.database, oid:identity.oid, systemIdentifier:identity.system })
    || original.format !== LOGICAL_CATALOG_RECEIPT || !sameCatalogDatabase(original.catalogDatabase, database)) {
    failure('PROTECTED_CURRENT_RELEASE_SEQUENCE_UNPROVEN');
  }
  for (const index of [11,12]) {
    const rows = await tx.$queryRaw<CatalogReceiptRow[]>`
      SELECT checksum,finished_at AS finished,logs FROM public._prisma_migrations
      WHERE migration_name=${files[index].name} AND rolled_back_at IS NULL`;
    if (rows.length !== 1) failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN');
    const {receipt} = parseProtectedCurrentReleaseReceipt(rows[0],files,index);
    if (receipt.deploymentId !== owner.deploymentId || receipt.releaseId !== owner.releaseId
      || receipt.format !== LOGICAL_CATALOG_RECEIPT || !sameCatalogDatabase(receipt.catalogDatabase,database)
      || receipt.sequenceProofSha256 !== null) failure('PROTECTED_CURRENT_RELEASE_SEQUENCE_UNPROVEN');
  }
  await verifyWaybillOne(tx);
  return atZero;
}

async function verifyWaybillOne(tx: Prisma.TransactionClient) {
  const [state] = await tx.$queryRaw<{valid:boolean}[]>`
    SELECT s.min_value=1 AND s.start_value=1000000001 AND v.last_value=1 AND NOT v.is_called
      AND NOT EXISTS(SELECT FROM public.accounting_dispatch_waybills WHERE number=1) AS valid
    FROM pg_catalog.pg_sequences s CROSS JOIN public.accounting_dispatch_waybill_number_seq v
    WHERE s.schemaname='public' AND s.sequencename='accounting_dispatch_waybill_number_seq'`;
  if (state?.valid !== true) failure('PROTECTED_CURRENT_RELEASE_SEQUENCE_UNPROVEN');
}

async function verifyReleasePrefix(tx: Prisma.TransactionClient, files: CurrentFile[], completed: number, owner: Owner | null) {
  const checkGroup = accountingReceiptGroup();
  for (const [index, file] of files.slice(0, completed).entries()) {
    const history = await tx.$queryRaw<CatalogReceiptRow[]>`
      SELECT checksum,finished_at AS finished,logs FROM public._prisma_migrations
      WHERE migration_name=${file.name} AND rolled_back_at IS NULL`;
    if (history.length !== 1) failure('PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN');
    const { logs, receipt } = parseProtectedCurrentReleaseReceipt(history[0], files, index);
    checkGroup(file.name, receipt);
    const sameOperation = owner !== null && receipt.deploymentId === owner.deploymentId && receipt.releaseId === owner.releaseId;
    const observed: RetryProof = {
      ...(sameOperation && accountingMigration(file.name) && { accountingRowsSha256: await accountingRows(tx, file.name, true) }),
      ...(sameOperation && file.name === sepidarInvoiceName && { sepidarSeedSha256: await sepidarSeedProof(tx, 'invoices') }),
      quantityProofSha256: sameOperation && quantityNames.has(file.name) ? await quantityProof(tx, file, false) : null,
      dutyRows: sameOperation && file.name === dutyName ? await dutyProof(tx, true) : null,
      sequenceProofSha256: sameOperation && file.name === waybillName ? await verifyWaybillState(tx, files, completed, owner!, receipt) : null,
    };
    if (sameOperation && file.name === pickupDispatchName) {
      observed.pickupDispatchRows = await pickupDispatchRows(tx);
      await assertPickupDispatchSchema(tx);
    }
    if (sameOperation && file.name === personalPickupDispatchName) {
      observed.personalPickupDispatchRows = await pickupDispatchRows(tx);
    }
    assertProtectedCurrentReleaseRetryEvidence(receipt, owner, observed);
    if (index === completed - 1) await verifyCatalogReceipt(tx, currentCatalogScope(files, index), receipt, file.name, logs);
  }
}

// Use the same predecessor checks for the snapshot and the locked write boundary.
async function assertAccountingPredecessor(tx: Prisma.TransactionClient) {
  const [state] = await tx.$queryRaw<{ clean: boolean }[]>`SELECT
    EXISTS (SELECT FROM pg_catalog.pg_index
      WHERE indexrelid=to_regclass('public.sales_dispatch_invoices_active_loading')
        AND indrelid='public.sales_dispatch_invoices'::regclass AND indisvalid AND indisready AND indisunique) AND
    NOT EXISTS (SELECT FROM public.sales_dispatch_invoices WHERE "voidedAt" IS NULL
      GROUP BY "loadingId" HAVING count(*) > 1) AND
    EXISTS (SELECT FROM pg_catalog.pg_constraint WHERE conrelid='public.shipment_quantity_evidence'::regclass
      AND conname='shipment_quantity_excess_return_links_check' AND contype='c' AND convalidated) AND
    NOT EXISTS (SELECT FROM public.shipment_quantity_evidence WHERE (
        "kind"::text <> 'EXCESS_RETURN_FINALIZED'
        OR (
          ("sourceKind" = 'SALES_CONTRACT' OR
            ("sourceKind" = 'PARTNER_CASE' AND coalesce(length(trim("metadata"->>'projectReturnDraftId')), 0) > 0
             AND coalesce("metadata"->>'disposition', '') IN ('FINAL', 'REDELIVERY')))
          AND "sourceType" = 'STONE_EXCESS_RETURN_ALLOCATION'
          AND "sourceVersion" = 1
          AND length(trim("sourceId")) > 0
          AND "dispatchEvidenceId" IS NOT NULL
          AND "guardReturnMovementId" IS NULL
          AND "returnEvidenceId" IS NULL
          AND "quantity" > 0
          AND "effectiveAt" <= "recordedAt"
          AND coalesce(length(trim("metadata"->>'returnCaseId')), 0) > 0
          AND coalesce(length(trim("metadata"->>'actorId')), 0) > 0
        )
      ) IS FALSE) AND
    to_regclass('public.accounting_customer_advance_movements') IS NULL AND
    to_regclass('public.project_return_postings') IS NULL AND
    to_regclass('public.project_return_credit_reversals') IS NULL AND
    NOT EXISTS (SELECT FROM pg_catalog.pg_attribute WHERE NOT attisdropped AND
      ((attrelid='public.sales_dispatch_invoices'::regclass AND attname IN ('queueTurnId','splitFromId'))
        OR (attrelid='public.accounting_commercial_customer_invoices'::regclass AND attname='dispatchInvoiceId')))
    AS clean`;
  if (!state?.clean) failure('PROTECTED_ACCOUNTING_PREDECESSOR_UNPROVEN');
}

// The operator verified this predecessor independently on both native clusters.
// Re-read under the migration transaction so a different history cannot inherit that review.
const accountingPredecessorHistory = '7826ac877fa40a456bcdb7bc0d515c9b2ca4ff47e6de9c176669607e6e516a71';
const accountingReleaseDigest = 'f24570908e300567f1f8483ab95e7ecbc58049bdb7e0e8a98c4bf5f07fa31040';
async function accountingHistory(tx: Prisma.TransactionClient, committed: boolean, reader = false, day = false, paper = false) {
  const rows = await tx.$queryRaw<Array<{ name: string; checksum: string; finished: boolean }>>`
    SELECT migration_name AS name, checksum, finished_at IS NOT NULL AS finished
    FROM public._prisma_migrations WHERE rolled_back_at IS NULL ORDER BY migration_name COLLATE "C"`;
  const diagnostics = rows.filter(row => row.name === readerName);
  if (diagnostics.length !== (reader ? 1 : 0) || diagnostics.some(row => row.checksum !== readerHash || !row.finished)) {
    failure('DIRECT_READER_HISTORY_INVALID');
  }
  const completions = rows.filter(row => row.name === dayName);
  if (completions.length !== Number(day) || completions.some(row => row.checksum !== dayHash || !row.finished)) {
    failure('DAY_HISTORY_INVALID');
  }
  const receipts = rows.filter(row => row.name === paperName);
  if (receipts.length !== Number(paper) || receipts.some(row => row.checksum !== paperHash || !row.finished)) {
    failure('PAPER_HISTORY_INVALID');
  }
  const prior = rows.filter(row => row.name !== paperName && row.name !== dayName
    && row.name !== readerName && !accountingMigration(row.name));
  const historySha256 = sha(JSON.stringify(canonical(prior)));
  if (prior.length !== 548 || historySha256 !== accountingPredecessorHistory) {
    failure('PROTECTED_ACCOUNTING_PREDECESSOR_HISTORY_CHANGED');
  }
  const expected = committed ? Object.entries(offlineAccountingRelease) : [];
  const delta = rows.filter(row => accountingMigration(row.name));
  if (delta.length !== expected.length || expected.some(([name, [checksum]], index) =>
    delta[index].name !== name || delta[index].checksum !== checksum || !delta[index].finished)) {
    failure('PROTECTED_ACCOUNTING_PARTIAL_EPOCH');
  }
  return { rows, historySha256 };
}

function assertAccountingRelease(files: CurrentFile[]) {
  if (sha(files.map(file => file.sha256).join('\n')) !== accountingReleaseDigest) {
    failure('PROTECTED_ACCOUNTING_RELEASE_CHANGED');
  }
}

async function verifyAccountingCommit(tx: Prisma.TransactionClient, files: CurrentFile[], owner: Owner) {
  assertAccountingRelease(files);
  await accountingHistory(tx, true);
  const identity = await catalogDatabaseIdentity(tx);
  const latest = await reviewedLatestCatalogReceipt(tx);
  if (!latest || latest.migrationName !== projectReturnRuntimeName
    || latest.receipt.format !== LOGICAL_CATALOG_RECEIPT
    || latest.receipt.deploymentId !== owner.deploymentId || latest.receipt.releaseId !== owner.releaseId
    || !sameCatalogDatabase(latest.receipt.catalogDatabase, identity)) {
    failure('PROTECTED_ACCOUNTING_RECEIPT_GROUP_UNPROVEN');
  }
  await verifyReleasePrefix(tx, files, files.length, owner);
  const digest = await accountingCheckpointDigest(tx, true);
  const checkpoint = await assertLease(tx, owner);
  if (checkpoint.accountingRowsSha256 !== digest || !isCatalogDatabaseIdentity(checkpoint.sourceDatabase)
    || !sameCatalogDatabase(checkpoint.sourceDatabase, identity)) {
    failure('PROTECTED_ACCOUNTING_CHECKPOINT_SOURCE_MISMATCH');
  }
}

/** Collect the actual source-state evidence without admitting any migration.
 * The controller must re-read after drain. No DDL or lease is available here. */
export async function verifyNativeAccountingPlan(database: PrismaClient, files: ReadonlyMap<string, Buffer>) {
  const source = await inspectAccountingSource(database, files);
  return { protectedMigrationPlanVerified: true, pending: source.pending,
    historySha256: source.historySha256, releaseSetSha256: source.releaseSetSha256, releaseAdmission: false };
}

export async function inspectAccountingSource(database: PrismaClient, files: ReadonlyMap<string, Buffer>) {
  return database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await tx.$executeRaw`SET LOCAL statement_timeout = '15s'`;
    const { rows, historySha256 } = await accountingHistory(tx, false);
    const applied = new Set<string>();
    for (const row of rows) {
      const bytes = files.get(row.name);
      if (!bytes || !row.finished || applied.has(row.name) || sha(bytes) !== row.checksum) {
        failure('PROTECTED_MIGRATION_HISTORY_REQUIRES_INSPECTION');
      }
      applied.add(row.name);
    }
    const { pending, release } = planOfflineAccountingRelease(files, applied);
    assertAccountingRelease(release);
    if (JSON.stringify(pending) !== JSON.stringify(Object.keys(offlineAccountingRelease))) {
      failure('PROTECTED_ACCOUNTING_PREDECESSOR_UNPROVEN');
    }
    const prefix = release.slice(0, protectedCurrentReleaseNames.length);
    if (completedReleasePrefix(prefix, applied) !== prefix.length) failure('PROTECTED_ACCOUNTING_PREDECESSOR_UNPROVEN');
    await verifyReleasePrefix(tx, prefix, prefix.length, null);
    await assertAccountingPredecessor(tx);
    const proofs: Record<string, string> = {};
    for (const name of [dispatchTripName, dispatchSettlementName, projectReturnDeliveryName]) {
      proofs[name] = await accountingRows(tx, name, false);
    }
    return { format: 'sabalan-accounting-source/v1', releaseAdmission: false,
      database: await catalogDatabaseIdentity(tx), historySha256,
      pending, accountingRowsSha256: sha(JSON.stringify(canonical(proofs))), releaseSetSha256: sha(release.map(file => file.sha256).join('\n')), proofs };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
}

// After a successful release the latest catalog is receipt 116. Comparing
// the changed schema to receipt 109 would incorrectly block later preflights.
export async function verifyCompletedAccountingRelease(database: PrismaClient,
  sources: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const {pending, release} = planOfflineAccountingRelease(sources, applied);
  assertAccountingRelease(release);
  if (pending.length || completedReleasePrefix(release, applied, true) !== release.length) {
    failure('PROTECTED_ACCOUNTING_PARTIAL_EPOCH');
  }
  await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await accountingHistory(tx, true);
    await verifyReleasePrefix(tx, release, release.length, null);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
}

/** Observe the same committed prefix while the serving application is still online. */
export async function preflightProtectedCurrentRelease(database: PrismaClient, files: CurrentFile[], applied: ReadonlySet<string>) {
  const completed = completedReleasePrefix(files, applied);
  if (completed) await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await verifyReleasePrefix(tx, files, completed, null);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 30000 });
}

/** Each file's DDL and native history commit together. The last committed
 * receipt covers the complete cumulative catalog, including later changes to
 * an earlier table, so an interrupted retry cannot adopt partial schema. */
export async function applyProtectedCurrentRelease(database: PrismaClient, inputOwner: Owner, files: CurrentFile[], applied: Set<string>) {
  const isolated = syntheticIdentity();
  const guard = isolated ? nativeAccountingAuthority(inputOwner, sha(files.map(f => f.sha256).join('\n')), false, true) : undefined;
  return executeRelease(database, inputOwner, files, applied, undefined, guard);
}

// Compile the seven files here. A caller cannot supply different statements
// with the digest of the reviewed group, or request a partial retry.
export async function applyNativeAccountingRelease(database: PrismaClient, inputOwner: Owner,
  sources: ReadonlyMap<string, Buffer>, applied: Set<string>) {
  const {pending, release} = planOfflineAccountingRelease(sources, applied);
  assertAccountingRelease(release);
  if (JSON.stringify(pending) !== JSON.stringify(Object.keys(offlineAccountingRelease))) {
    failure('PROTECTED_ACCOUNTING_PREDECESSOR_UNPROVEN');
  }
  const authority = nativeAccountingAuthority(inputOwner, accountingReleaseDigest);
  return executeRelease(database, inputOwner, release, applied, authority);
}

async function executeRelease(database: PrismaClient, inputOwner: Owner, files: CurrentFile[], applied: Set<string>,
  authority?: ReturnType<typeof nativeAccountingAuthority>,
  currentGuard?: ReturnType<typeof nativeAccountingAuthority>) {
  const completed = completedReleasePrefix(files, applied, !!authority);
  if (authority && completed !== protectedCurrentReleaseNames.length) failure('PROTECTED_ACCOUNTING_PARTIAL_EPOCH');
  const owner = Object.freeze({ ...inputOwner }), assertBoundary = protectedBoundary(owner);
  assertBoundary();
  if (completed) await database.$transaction(async tx => {
    await assertLease(tx, owner, false); assertBoundary();
    await verifyReleasePrefix(tx, files, completed, owner);
    await assertLease(tx, owner, false); assertBoundary();
  }, { maxWait: 1000, timeout: 30000 });
  const applyFile = async (tx: Prisma.TransactionClient, index: number) => {
    const file = files[index];
    await assertLease(tx, owner, false); assertBoundary();
    const existing = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM public._prisma_migrations
      WHERE migration_name=${file.name} AND rolled_back_at IS NULL`;
    if (existing.length) failure('PROTECTED_CURRENT_RELEASE_CONCURRENT_HISTORY');
    const accountingRowsSha256 = accountingMigration(file.name) ? await accountingRows(tx, file.name, false) : undefined;
    const beforeQuantity = quantityNames.has(file.name) ? await quantityProof(tx, file, true) : null;
    const beforeDuty = file.name === dutyName ? await dutyProof(tx, false) : null;
    if (file.name === waybillName) await sequenceProof(tx, false);
    // PostgreSQL permits use of an added enum label only after its DDL has
    // committed. Each pinned pickup pair uses the ordinary per-file commits.
    if (file.name === pickupSourceName) await pickupSourceProof(tx, 'EXTERNAL');
    if (file.name === personalPickupSourceName) await pickupSourceProof(tx, 'CUSTOMER_PICKUP');
    const pickupDispatch = file.name === pickupDispatchName;
    const personalPickupDispatch = file.name === personalPickupDispatchName;
    const beforePickup = pickupDispatch || personalPickupDispatch ? await pickupDispatchRows(tx) : null;
    const sepidarSeedSha256 = file.name === sepidarInvoiceName ? await sepidarSeedProof(tx, 'legacy') : undefined;
    for (const statement of file.statements) { assertBoundary(); await tx.$executeRawUnsafe(statement); }
    if (accountingRowsSha256 && accountingRowsSha256 !== await accountingRows(tx, file.name, true)) {
      failure('PROTECTED_ACCOUNTING_ROWS_CHANGED');
    }
    if (sepidarSeedSha256 && await sepidarSeedProof(tx, 'invoices') !== sepidarSeedSha256) {
      failure('PROTECTED_CURRENT_RELEASE_SEPIDAR_BACKFILL_CHANGED');
    }
    if (beforeQuantity && beforeQuantity !== await quantityProof(tx, file, false)) failure('PROTECTED_CURRENT_RELEASE_QUANTITY_CHANGED');
    if (beforeDuty !== null && beforeDuty !== await dutyProof(tx, true)) failure('PROTECTED_CURRENT_RELEASE_DUTY_ROWS_CHANGED');
    if (beforePickup !== null) {
      if (beforePickup !== await pickupDispatchRows(tx)) failure('PROTECTED_CURRENT_RELEASE_PICKUP_ROWS_CHANGED');
      if (pickupDispatch) await assertPickupDispatchSchema(tx);
    }
    const sequenceProofSha256 = file.name === waybillName ? await sequenceProof(tx, true) : null;
    if (currentGuard && file.name === '20261108000100_start_new_waybill_numbers_at_one') await verifyWaybillOne(tx);
    const catalogSha256 = logicalCatalogHash(await catalogProjection(tx, currentCatalogScope(files, index)));
    const catalogDatabase = await catalogDatabaseIdentity(tx);
    await assertLease(tx, owner, false); assertBoundary();
    const receipt = JSON.stringify({ format: LOGICAL_CATALOG_RECEIPT, sqlSha256: file.sha256,
      releaseSetSha256: releaseSetSha256(files, index), order: index, catalogSha256, catalogDatabase,
      deploymentId: owner.deploymentId, releaseId: owner.releaseId,
      quantityProofSha256: beforeQuantity, dutyRows: beforeDuty, sequenceProofSha256,
      ...(pickupDispatch && { pickupDispatchRows: beforePickup }),
      ...(personalPickupDispatch && { personalPickupDispatchRows: beforePickup }), sepidarSeedSha256, accountingRowsSha256 });
    await tx.$executeRaw`INSERT INTO public._prisma_migrations (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
      VALUES (${randomUUID()},${file.sha256},clock_timestamp(),${file.name},${receipt},clock_timestamp(),1)`;
    assertBoundary();
  };

  // Older migrations need individual commits (including enum additions).
  // This reviewed accounting group has no outside-transaction statements.
  // Keep the advisory lock through the last receipt, including all ACL changes.
  for (let start = completed; start < files.length;) {
    const accounting = accountingMigration(files[start].name);
    const end = start + (accounting ? Object.keys(offlineAccountingRelease).length : 1);
    assertBoundary();
    await database.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('lock_timeout','1000ms',true), set_config('statement_timeout','90000ms',true),
        set_config('search_path','public',true)`;
      const [lock] = await tx.$queryRaw<Array<{ owned: boolean }>>`SELECT pg_try_advisory_xact_lock(741936426::bigint) AS owned`;
      if (!lock?.owned) failure('PROTECTED_CURRENT_RELEASE_ALREADY_RUNNING');
      if (currentGuard) {
        await currentGuard(tx, await assertLease(tx, owner, false));
        await tx.$executeRaw`LOCK TABLE public._prisma_migrations IN SHARE ROW EXCLUSIVE MODE`;
        const [baseline] = await tx.$queryRaw<{ digest: string; total: bigint; valid: boolean }[]>`
          SELECT encode(sha256(convert_to(string_agg(migration_name||':'||checksum,chr(10)
            ORDER BY migration_name COLLATE "C") FILTER (WHERE migration_name COLLATE "C" <= '20261017100000_attendance_review_and_clock'),'UTF8')),'hex') AS digest,
            count(*) AS total, bool_and(finished_at IS NOT NULL AND rolled_back_at IS NULL) AS valid
          FROM public._prisma_migrations`;
        if (!baseline.valid || baseline.total !== BigInt(439 + start) || baseline.digest !== seedDigest) {
          failure('SYNTHETIC_PREFIX_INVALID');
        }
        if (start) await verifyReleasePrefix(tx, files, start, owner);
        assertBoundary();
      }
      let sourceDigest: string | undefined;
      let checkpointChecksum: string | undefined;
      if (accounting) {
        const checkpoint = await assertLease(tx, owner, false); assertBoundary();
        if (!authority) failure('PROTECTED_ACCOUNTING_HOST_REQUIRED');
        await authority(tx, checkpoint);
        assertAccountingRelease(files);
        await tx.$executeRaw`LOCK TABLE public._prisma_migrations, public.sales_dispatch_invoices, public.accounting_commercial_customer_invoices,
          public.shipment_quantity_evidence IN SHARE ROW EXCLUSIVE MODE`;
        await accountingHistory(tx, false);
        await verifyReleasePrefix(tx, files, start, owner);
        await assertAccountingPredecessor(tx);
        checkpointChecksum = checkpoint.checksum as string;
        sourceDigest = await accountingCheckpointDigest(tx, false);
        if (checkpoint.accountingRowsSha256 !== sourceDigest
          || !isCatalogDatabaseIdentity(checkpoint.sourceDatabase)
          || !sameCatalogDatabase(checkpoint.sourceDatabase, await catalogDatabaseIdentity(tx))) {
          failure('PROTECTED_ACCOUNTING_CHECKPOINT_SOURCE_MISMATCH');
        }
      }
      for (let index = start; index < end; index++) await applyFile(tx, index);
      if (currentGuard) {
        await currentGuard(tx, await assertLease(tx, owner));
        assertBoundary();
      }
      if (accounting) {
        await accountingHistory(tx, true);
        await verifyReleasePrefix(tx, files, end, owner);
        // Keep the verified owner row stable until the atomic commit.
        if (sourceDigest !== await accountingCheckpointDigest(tx, true)) failure('PROTECTED_ACCOUNTING_ROWS_CHANGED');
        const checkpoint = await assertLease(tx, owner); assertBoundary();
        await authority!(tx, checkpoint);
        if (checkpoint.accountingRowsSha256 !== sourceDigest || checkpoint.checksum !== checkpointChecksum) {
          failure('PROTECTED_ACCOUNTING_CHECKPOINT_SOURCE_MISMATCH');
        }
      }
    }, { maxWait: 1000, timeout: 180000 });
    start = end;
  }
  // A fresh database transaction must see all seven receipts and the same
  // checkpoint before the controller can advance to MIGRATIONS_APPLIED.
  if (files.some(file => accountingMigration(file.name))) {
    assertBoundary();
    await database.$transaction(async tx => {
      await assertLease(tx, owner, false); assertBoundary();
      await verifyAccountingCommit(tx, files, owner);
      await authority!(tx, await assertLease(tx, owner));
      assertBoundary();
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
  }
  return { appliedCount: files.length - completed, totalCount: files.length };
}

function readerRelease(files: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const prior = new Map(files);
  const delta = readerFile(prior.get(readerName));
  prior.delete(readerName);
  const { pending, release } = planOfflineAccountingRelease(prior, applied);
  assertAccountingRelease(release);
  if (prior.size !== 555 || pending.length || completedReleasePrefix(release, applied, true) !== release.length
    || applied.size !== (applied.has(readerName) ? 556 : 555)) failure('DIRECT_READER_PREDECESSOR_INVALID');
  return [...release, delta];
}

async function readerState(tx: Prisma.TransactionClient, files: CurrentFile[], installed: boolean, owner: Owner | null) {
  const paper = installed && files.at(-1)?.name === paperName;
  const day = installed && files.at(paper ? -2 : -1)?.name === dayName;
  await accountingHistory(tx, true, installed, day, paper);
  const [table] = await tx.$queryRaw<{ ready: boolean }[]>`
    SELECT relkind='r' AND NOT relispartition AND NOT EXISTS
      (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
      AND has_table_privilege('sabalan_application_runtime',c.oid,'SELECT')
      AND has_table_privilege('sabalan_application_runtime',c.oid,'UPDATE') AS ready
    FROM pg_class c WHERE oid='public.attendance_terminals'::regclass`;
  if (!table?.ready) failure('DIRECT_READER_TABLE_UNPROVEN');
  const columns = await tx.$queryRaw<{ name: string; type: string; optional: boolean }[]>`
    SELECT attname::text AS name, format_type(atttypid,atttypmod) AS type,
      NOT attnotnull AND NOT atthasdef AND NOT atthasmissing AND attgenerated='' AND attidentity=''
        AND has_column_privilege('sabalan_application_runtime',attrelid,attnum,'SELECT')
        AND has_column_privilege('sabalan_application_runtime',attrelid,attnum,'UPDATE') AS optional
    FROM pg_catalog.pg_attribute WHERE attrelid='public.attendance_terminals'::regclass
      AND NOT attisdropped AND attname IN ('readerPendingCount','readerClockOffsetMs','readerClockMeasuredAt')
    ORDER BY attnum`;
  const expected = ['readerPendingCount:integer','readerClockOffsetMs:double precision',
    'readerClockMeasuredAt:timestamp(3) without time zone'];
  if (columns.length !== (installed ? 3 : 0) || columns.some((c,i) => !c.optional || c.name + ':' + c.type !== expected[i])) {
    failure('DIRECT_READER_SCHEMA_INVALID');
  }
  await verifyReleasePrefix(tx, files, installed ? files.length : files.length - 1, owner);
}

export async function verifyReaderDiagnostics(database: PrismaClient, sources: ReadonlyMap<string, Buffer>,
  applied: ReadonlySet<string>) {
  const files = readerRelease(sources, applied);
  const installed = applied.has(readerName);
  await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await readerState(tx, files, installed, null);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
  return installed ? [] : [readerName];
}

export async function applyReaderDiagnostics(database: PrismaClient, owner: Owner,
  sources: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const files = readerRelease(sources, applied);
  if (applied.has(readerName)) failure('DIRECT_READER_ALREADY_APPLIED');
  const index = files.length - 1;
  const assertBoundary = protectedBoundary(owner);
  const authority = nativeAccountingAuthority(owner, readerHash, true);
  assertBoundary();
  await database.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('lock_timeout','1000ms',true), set_config('statement_timeout','90000ms',true),
      set_config('search_path','public',true)`;
    const [lock] = await tx.$queryRaw<{ owned: boolean }[]>`SELECT pg_try_advisory_xact_lock(741936426::bigint) AS owned`;
    if (!lock?.owned) failure('PROTECTED_CURRENT_RELEASE_ALREADY_RUNNING');
    const checkpoint = await assertLease(tx, owner, false);
    await authority(tx, checkpoint);
    await tx.$executeRaw`LOCK TABLE public._prisma_migrations IN SHARE ROW EXCLUSIVE MODE`;
    await tx.$executeRaw`LOCK TABLE ONLY public.attendance_terminals IN ACCESS EXCLUSIVE MODE`;
    await readerState(tx, files, false, owner);
    const catalogDatabase = await catalogDatabaseIdentity(tx);
    const [prior] = await tx.$queryRaw<{ logs: string }[]>`
      SELECT logs
      FROM public._prisma_migrations WHERE migration_name=${files[index-1].name} AND rolled_back_at IS NULL`;
    if (!prior?.logs || catalogHash(prior.logs) !== checkpoint.directCatalogReceiptSha256
      || !isCatalogDatabaseIdentity(checkpoint.sourceDatabase)
      || !sameCatalogDatabase(checkpoint.sourceDatabase, catalogDatabase)) failure('DIRECT_READER_CHECKPOINT_MISMATCH');
    await authority(tx, await assertLease(tx, owner, false));
    assertBoundary();
    // Exactly one byte-pinned ALTER. DDL and the cumulative receipt commit together.
    await tx.$executeRawUnsafe(files[index].statements[0]);
    const catalogSha256 = logicalCatalogHash(await catalogProjection(tx, currentCatalogScope(files, index)));
    const receipt = JSON.stringify({ format: LOGICAL_CATALOG_RECEIPT, sqlSha256: readerHash,
      releaseSetSha256: releaseSetSha256(files, index), order: index, catalogSha256, catalogDatabase,
      deploymentId: owner.deploymentId, releaseId: owner.releaseId,
      quantityProofSha256: null, dutyRows: null, sequenceProofSha256: null });
    await tx.$executeRaw`INSERT INTO public._prisma_migrations
      (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
      VALUES (${randomUUID()},${readerHash},clock_timestamp(),${readerName},${receipt},clock_timestamp(),1)`;
    await readerState(tx, files, true, owner);
    await authority(tx, await assertLease(tx, owner));
    assertBoundary();
  }, { maxWait: 1000, timeout: 180000 });
  await database.$transaction(async tx => {
    await readerState(tx, files, true, owner);
    await authority(tx, await assertLease(tx, owner));
    assertBoundary();
  }, { maxWait: 1000, timeout: 60000 });
}

const dayAcl = 'GRANT SELECT, INSERT ON TABLE public.attendance_day_completions TO sabalan_application_runtime';
const dayGrantDigest = sha(dayHash + '\n' + dayAcl);

async function dayState(tx: Prisma.TransactionClient, files: CurrentFile[], installed: boolean, owner: Owner | null) {
  await readerState(tx, installed ? files : files.slice(0, -1), true, owner);
  const [state] = await tx.$queryRaw<{ absent: boolean; ready: boolean }[]>`
    SELECT to_regclass('public.attendance_day_completions') IS NULL AS absent,
      EXISTS (SELECT FROM pg_class c WHERE c.oid=to_regclass('public.attendance_day_completions')
        AND c.relkind='r' AND NOT c.relispartition AND NOT c.relrowsecurity
        AND has_table_privilege('sabalan_application_runtime',c.oid,'SELECT')
        AND has_table_privilege('sabalan_application_runtime',c.oid,'INSERT')
        AND NOT has_any_column_privilege('sabalan_application_runtime',c.oid,'UPDATE')
        AND NOT has_table_privilege('sabalan_application_runtime',c.oid,'DELETE,TRUNCATE,TRIGGER,REFERENCES')
        AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
        AND NOT EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal)
        AND (SELECT count(*) FROM pg_index WHERE indrelid=c.oid AND indisvalid AND indisready)=3) AS ready`;
  if (!state || (installed ? !state.ready : !state.absent)) failure('DAY_SCHEMA_INVALID');
  if (!installed) {
    const [existing] = await tx.$queryRaw<{ present: boolean }[]>`
      SELECT EXISTS (SELECT FROM public._prisma_migrations WHERE migration_name=${dayName}) AS present`;
    if (existing?.present !== false) failure('DAY_HISTORY_INVALID');
  }
}

export async function verifyDayCompletion(database: PrismaClient, sources: ReadonlyMap<string, Buffer>,
  applied: ReadonlySet<string>) {
  const { files, pending } = planDayCompletion(sources, applied);
  await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await dayState(tx, files, pending.length === 0, null);
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
  return pending;
}

export async function applyDayCompletion(database: PrismaClient, owner: Owner, sources: ReadonlyMap<string, Buffer>,
  applied: ReadonlySet<string>) {
  const { files, pending } = planDayCompletion(sources, applied);
  if (pending.length !== 1) failure('DAY_ALREADY_INSTALLED');
  const index = files.length - 1;
  const assertBoundary = protectedBoundary(owner);
  const authority = nativeAccountingAuthority(owner, dayGrantDigest, 'day');
  assertBoundary();
  await database.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('lock_timeout','1000ms',true), set_config('statement_timeout','90000ms',true),
      set_config('search_path','public',true)`;
    const [lock] = await tx.$queryRaw<{ owned: boolean }[]>`SELECT pg_try_advisory_xact_lock(741936426::bigint) AS owned`;
    if (!lock?.owned) failure('PROTECTED_CURRENT_RELEASE_ALREADY_RUNNING');
    const checkpoint = await assertLease(tx, owner, false);
    await authority(tx, checkpoint);
    await tx.$executeRaw`LOCK TABLE public._prisma_migrations IN SHARE ROW EXCLUSIVE MODE`;
    await tx.$executeRaw`LOCK TABLE ONLY public.personnel IN SHARE ROW EXCLUSIVE MODE`;
    await dayState(tx, files, false, owner);
    const catalogDatabase = await catalogDatabaseIdentity(tx);
    const [prior] = await tx.$queryRaw<{ logs: string }[]>`
      SELECT logs
      FROM public._prisma_migrations WHERE migration_name=${files[index-1].name} AND rolled_back_at IS NULL`;
    if (!prior?.logs || catalogHash(prior.logs) !== checkpoint.directCatalogReceiptSha256
      || !isCatalogDatabaseIdentity(checkpoint.sourceDatabase)
      || !sameCatalogDatabase(checkpoint.sourceDatabase, catalogDatabase)) failure('DAY_CHECKPOINT_MISMATCH');
    await authority(tx, await assertLease(tx, owner, false));
    assertBoundary();
    // Exact table, two indexes and the two runtime privileges share one transaction.
    for (const statement of files[index].statements) await tx.$executeRawUnsafe(statement);
    await tx.$executeRawUnsafe(dayAcl);
    const catalogSha256 = logicalCatalogHash(await catalogProjection(tx, currentCatalogScope(files, index)));
    const receipt = JSON.stringify({ format: LOGICAL_CATALOG_RECEIPT, sqlSha256: dayHash,
      releaseSetSha256: releaseSetSha256(files, index), order: index, catalogSha256, catalogDatabase,
      deploymentId: owner.deploymentId, releaseId: owner.releaseId,
      quantityProofSha256: null, dutyRows: null, sequenceProofSha256: null });
    await tx.$executeRaw`INSERT INTO public._prisma_migrations
      (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
      VALUES (${randomUUID()},${dayHash},clock_timestamp(),${dayName},${receipt},clock_timestamp(),1)`;
    await dayState(tx, files, true, owner);
    await authority(tx, await assertLease(tx, owner));
    assertBoundary();
  }, { maxWait: 1000, timeout: 180000 });
  await database.$transaction(async tx => {
    await dayState(tx, files, true, owner);
    await authority(tx, await assertLease(tx, owner));
    assertBoundary();
  }, { maxWait: 1000, timeout: 60000 });
}

async function paperState(tx: Prisma.TransactionClient, files: CurrentFile[], installed: boolean, owner: Owner | null) {
  // Before ALTER the day receipt proves the cumulative catalog. Afterwards the
  // paper receipt proves it, including the changed dispatch table and trigger.
  await dayState(tx, installed ? files : files.slice(0, -1), true, owner);
  const [state] = await tx.$queryRaw<{ ready: boolean; absent: boolean; valid: boolean }[]>`
    SELECT c.relkind='r' AND NOT c.relispartition AND NOT c.relrowsecurity
      AND NOT EXISTS (SELECT FROM pg_inherits WHERE inhparent=c.oid OR inhrelid=c.oid)
      AND has_table_privilege('sabalan_application_runtime',c.oid,'SELECT')
      AND has_table_privilege('sabalan_application_runtime',c.oid,'INSERT')
      AND has_table_privilege('sabalan_application_runtime',c.oid,'UPDATE')
      AND EXISTS (SELECT FROM pg_trigger WHERE tgrelid=c.oid AND NOT tgisinternal
        AND tgname='dispatch_delivery_receipt_admission_block' AND tgenabled='O') AS ready,
      a.attnum IS NULL AND k.oid IS NULL AS absent,
      a.atttypid='boolean'::regtype AND a.attnotnull AND a.attgenerated='' AND a.attidentity=''
        AND pg_get_expr(d.adbin,d.adrelid)='false'
        AND k.contype='c' AND k.convalidated AND a.attnum=ANY(k.conkey) AS valid
    FROM pg_class c
    LEFT JOIN pg_attribute a ON a.attrelid=c.oid AND a.attname='paperConfirmed' AND NOT a.attisdropped
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    LEFT JOIN pg_constraint k ON k.conrelid=c.oid AND k.conname='dispatch_delivery_paper_confirmation_evidence'
    WHERE c.oid='public.dispatch_delivery_receipts'::regclass`;
  if (!state?.ready || (installed ? !state.valid : !state.absent)) failure('PAPER_SCHEMA_INVALID');
  const [history] = await tx.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM public._prisma_migrations WHERE migration_name=${paperName}`;
  if (history?.count !== Number(installed)) failure('PAPER_HISTORY_INVALID');
}

// Keep the Paper implementation private. SMS can only inspect a fully installed
// predecessor inside the existing protected transaction.
export async function inspectSmsPredecessor(tx: Prisma.TransactionClient, owner: Owner,
  sources: ReadonlyMap<string, Buffer>, applied: ReadonlySet<string>) {
  const boundary = protectedBoundary(owner);
  boundary();
  await assertLease(tx, owner, false);
  const { files, pending } = planPaperReceipt(sources, applied);
  if (pending.length || files.at(-1)?.name !== paperName) failure('SMS_PAPER_HISTORY_REQUIRED');
  await paperState(tx, files, true, owner);
  boundary();
  return { files, scope: currentCatalogScope(files, files.length - 1) };
}

export async function smsCheckpointUnderLease(tx: Prisma.TransactionClient, owner: Owner, final: boolean) {
  protectedBoundary(owner)();
  return assertLease(tx, owner, final);
}

export async function verifyPaperReceipt(database: PrismaClient, sources: ReadonlyMap<string, Buffer>,
  applied: ReadonlySet<string>, checkMeasurement = false) {
  const { files, pending } = planPaperReceipt(sources, applied);
  await database.$transaction(async tx => {
    await tx.$executeRaw`SET TRANSACTION READ ONLY`;
    await paperState(tx, files, pending.length === 0, null);
    if (pending.length === 0) {
      const { assertSmsBaseline } = await import('./protectedSmsMigration');
      const [paper] = await tx.$queryRaw<Array<{ logs: string }>>`
        SELECT logs FROM public._prisma_migrations WHERE migration_name=${paperName} AND rolled_back_at IS NULL`;
      if (!paper?.logs) failure('SMS_PAPER_HISTORY_REQUIRED');
      await assertSmsBaseline(tx, paper.logs);
      if (checkMeasurement) {
        // The new check retains both old alternatives verbatim. Confirm a
        // validated predecessor and reject any trace of a partial installation.
        const [prior] = await tx.$queryRaw<Array<{ valid: boolean }>>`SELECT
          count(*)=1 AND bool_and(conname='project_return_item_calculation_unit_check'
            AND contype='c' AND convalidated AND conislocal AND coninhcount=0 AND NOT connoinherit
            AND pg_get_expr(conbin,conrelid,false) COLLATE "C" =
              $old$((unit = 'meter'::text) OR (("healthyCalculation" IS NULL) AND ("damagedCalculation" IS NULL)))$old$)
          AND NOT EXISTS (SELECT FROM public._prisma_migrations WHERE migration_name IN
            ('20261228131500_project_return_measurement_modes','20261228170000_sms_tracking','20261230160000_multiple_loadings_per_admission')) AS valid
          FROM pg_catalog.pg_constraint WHERE conrelid='public.project_return_version_items'::regclass
            AND conname IN ('project_return_item_calculation_unit_check','project_return_item_calculation_basis_check')`;
        if (prior?.valid !== true) failure('MEASUREMENT_MIGRATION_PREDECESSOR_CHANGED');
      }
    }
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
  return pending;
}

export async function applyPaperReceipt(database: PrismaClient, owner: Owner, sources: ReadonlyMap<string, Buffer>,
  applied: ReadonlySet<string>) {
  const { files, pending } = planPaperReceipt(sources, applied);
  if (pending.length !== 1) failure('PAPER_ALREADY_INSTALLED');
  const index = files.length - 1;
  const assertBoundary = protectedBoundary(owner);
  const authority = nativeAccountingAuthority(owner, paperHash, 'paper');
  assertBoundary();
  const committedReceipt = await database.$transaction(async tx => {
    await tx.$queryRaw`SELECT set_config('lock_timeout','1000ms',true), set_config('statement_timeout','90000ms',true),
      set_config('search_path','public',true)`;
    const [lock] = await tx.$queryRaw<{ owned: boolean }[]>`SELECT pg_try_advisory_xact_lock(741936426::bigint) AS owned`;
    if (!lock?.owned) failure('PROTECTED_CURRENT_RELEASE_ALREADY_RUNNING');
    const checkpoint = await assertLease(tx, owner, false);
    await authority(tx, checkpoint);
    await tx.$executeRaw`LOCK TABLE public._prisma_migrations IN SHARE ROW EXCLUSIVE MODE`;
    await tx.$executeRaw`LOCK TABLE ONLY public.dispatch_delivery_receipts IN ACCESS EXCLUSIVE MODE`;
    await paperState(tx, files, false, owner);
    const catalogDatabase = await catalogDatabaseIdentity(tx);
    const [prior] = await tx.$queryRaw<{ logs: string }[]>`
      SELECT logs
      FROM public._prisma_migrations WHERE migration_name=${files[index-1].name} AND rolled_back_at IS NULL`;
    if (!prior?.logs || catalogHash(prior.logs) !== checkpoint.directCatalogReceiptSha256
      || !isCatalogDatabaseIdentity(checkpoint.sourceDatabase)
      || !sameCatalogDatabase(checkpoint.sourceDatabase, catalogDatabase)) failure('PAPER_CHECKPOINT_MISMATCH');
    await authority(tx, await assertLease(tx, owner, false));
    assertBoundary();
    // Existing runtime table privileges cover the new column. No ACL changes.
    await tx.$executeRawUnsafe(files[index].statements[0]);
    const catalogSha256 = logicalCatalogHash(await catalogProjection(tx, currentCatalogScope(files, index)));
    const receipt = JSON.stringify({ format: LOGICAL_CATALOG_RECEIPT, sqlSha256: paperHash,
      releaseSetSha256: releaseSetSha256(files, index), order: index, catalogSha256, catalogDatabase,
      deploymentId: owner.deploymentId, releaseId: owner.releaseId,
      quantityProofSha256: null, dutyRows: null, sequenceProofSha256: null });
    await tx.$executeRaw`INSERT INTO public._prisma_migrations
      (id,checksum,finished_at,migration_name,logs,started_at,applied_steps_count)
      VALUES (${randomUUID()},${paperHash},clock_timestamp(),${paperName},${receipt},clock_timestamp(),1)`;
    await paperState(tx, files, true, owner);
    await authority(tx, await assertLease(tx, owner));
    assertBoundary();
    return receipt;
  }, { maxWait: 1000, timeout: 180000 });
  await database.$transaction(async tx => {
    await paperState(tx, files, true, owner);
    const [readback] = await tx.$queryRaw<{ logs: string }[]>`
      SELECT logs FROM public._prisma_migrations WHERE migration_name=${paperName} AND rolled_back_at IS NULL`;
    if (readback?.logs !== committedReceipt) failure('PAPER_RECEIPT_MISMATCH');
    await authority(tx, await assertLease(tx, owner));
    assertBoundary();
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, maxWait: 1000, timeout: 60000 });
}
