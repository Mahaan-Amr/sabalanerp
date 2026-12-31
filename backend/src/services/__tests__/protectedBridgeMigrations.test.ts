import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import test from 'node:test';
import type { Prisma, PrismaClient } from '@prisma/client';
import { planPaperReceipt, planDayCompletion, compileProtectedBridgeMigration, compileProtectedCurrentRelease, planProtectedCurrentRelease,
  applyPaperReceipt, verifyPaperReceipt, applyProtectedCurrentRelease, planOfflineAccountingRelease, parseProtectedCurrentReleaseReceipt,
  assertProtectedCurrentReleaseRetryEvidence,
  preflightProtectedCurrentRelease,
  protectedCurrentReleaseRuntimeAclProof } from '../protectedBridgeMigrations';

const accountingMigrations = [
  '20261221155300_customer_advance_movements',
  '20261221155600_dispatch_invoice_trip',
  '20261221155700_trip_reservations',
  '20261221155800_dispatch_settlement',
  '20261221156300_project_return_delivery',
  '20261221160000_project_return_postings',
  '20261221160100_project_return_posting_runtime_permission',
];

const paper = '20261227100000_paper_delivery_receipt';
function paperLedger() {
  const directory = path.resolve(__dirname, '../../../prisma/migrations');
  const files = new Map(fs.readdirSync(directory, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(({ name }) => [name, fs.readFileSync(path.join(directory, name, 'migration.sql'))] as const));
  const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
  assert.equal(files.size, 561);
  assert.equal(hash([...files.keys()].sort().map(name => name + ':' + hash(files.get(name)!)).join('\n')),
    '9658ba17597e635e2648b6c81ce4185cf6513dbf10aeddde87b5cb77fdb0ff22');
  for (const name of ['20261228131500_project_return_measurement_modes','20261228170000_sms_tracking',
    '20261230160000_multiple_loadings_per_admission']) assert.equal(files.delete(name), true);
  assert.equal(hash([...files.keys()].sort().map(name => name + ':' + hash(files.get(name)!)).join('\n')),
    '10c11e96e950fe14640bbadd075ac51dfb1c261cf2bc2d4c01d74766df9b69d6');
  return files;
}

function migrationFiles() {
  const files = paperLedger();
  // These historical planners predate the reader. Pin the entire current
  // ledger before reconstructing their exact input, including drift checks.
  const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
  assert.equal(files.size, 558);
  assert.equal(hash(files.get(paper)!), '1e7d8668b3c91d453817f782f470dae7960f56664b0a68ee1f5edbc5b671ad6a');
  files.delete(paper);
  assert.equal(files.size, 557);
  assert.equal(hash(files.get('20261227090000_attendance_day_completion')!), '70751c377ddefd4457a093ad35c7d38de994afcb7bbf2a1dc42fa37be609174e');
  files.delete('20261227090000_attendance_day_completion');
  assert.equal(files.size, 556);
  assert.equal(hash([...files.keys()].sort().map(name => name + ':' + hash(files.get(name)!)).join('\n')),
    'd800ed4ee218927668218adc39f6a23d78f73525ccb740c51449023a2b449616');
  assert.equal(files.delete('20261223080000_attendance_reader_diagnostics'), true);
  return files;
}

test('the December 21 accounting delta is byte-pinned for offline planning only', async () => {
  const files = migrationFiles();
  const applied = new Set([...files.keys()].filter(name => name < '20261221'));
  assert.throws(() => planProtectedCurrentRelease(files, applied), /CURRENT_RELEASE_SET_UNPROVEN/);
  const { pending, release } = planOfflineAccountingRelease(files, applied);
  assert.deepEqual(pending, accountingMigrations);
  const delta = release.slice(109);
  assert.deepEqual(delta.map(file => file.statements.length), [14, 6, 2, 3, 1, 4, 1]);
  assert.ok(delta.flatMap(file => file.statements).every(sql => !/^(?:BEGIN|COMMIT);$/i.test(sql)));
  assert.deepEqual(delta.map(file => file.tables), [
    ['accounting_customer_advance_movements'], ['sales_dispatch_invoices'],
    ['accounting_customer_advance_movements'], ['accounting_commercial_customer_invoices'],
    ['shipment_quantity_evidence'], ['project_return_postings', 'project_return_credit_reversals'],
    ['project_return_postings', 'project_return_credit_reversals'],
  ]);
  assert.deepEqual(delta.map(file => file.functions), [
    ['bind_customer_advance_owner', 'verify_customer_advance_designation', 'reject_advance_change'],
    ['check_sales_invoice_scope'], [], [], [], ['accounting_reject_immutable_change'], [],
  ]);
  assert.equal(delta[1].statements[2], 'DROP INDEX sales_dispatch_invoices_active_loading;');
  for (const name of pending) {
    const changed = new Map(files).set(name, Buffer.concat([files.get(name)!, Buffer.from(' ')]));
    assert.throws(() => planOfflineAccountingRelease(changed, applied), /SQL_IDENTITY_MISMATCH/);
  }
  const checksum = release[108].sha256;
  const owner = { deploymentId: 'old', releaseId: 'old', leaseToken: 'lease' };
  const logs = JSON.stringify({ ...owner, format: 'sabalan-protected-current-release/v1',
    sqlSha256: checksum, order: 108, catalogSha256: 'a'.repeat(64),
    releaseSetSha256: '7f954e2ab03186cf9274b1032e4406b83e25b33700e5c6ef69070b638f28b137' });
  assert.equal(parseProtectedCurrentReleaseReceipt({ checksum, finished: true, logs }, release, 108).logs, logs);
  const database = {} as PrismaClient;
  await assert.rejects(preflightProtectedCurrentRelease(database, release, applied), /CURRENT_RELEASE_SET_UNPROVEN/);
  await assert.rejects(applyProtectedCurrentRelease(database, owner, release, applied), /CURRENT_RELEASE_SET_UNPROVEN/);
  files.set('20991231000000_unreviewed_migration', Buffer.from('SELECT 1;'));
  assert.throws(() => planOfflineAccountingRelease(files, applied), /CURRENT_RELEASE_SET_UNPROVEN/);
});

test('preflight rejects incomplete protected history before maintenance in a read-only snapshot', async () => {
  const files = migrationFiles();
  for (const name of accountingMigrations) files.delete(name);
  const { release } = planProtectedCurrentRelease(files, new Set(files.keys()));
  const calls: string[] = [];
  const tx = {
    $executeRaw(strings: TemplateStringsArray) { calls.push(strings.join('')); return 0; },
    $queryRaw(strings: TemplateStringsArray) {
      assert.match(strings.join('?'), /SELECT checksum,finished_at AS finished,logs FROM public\._prisma_migrations/);
      calls.push('read receipt');
      return [{ checksum: release[0].sha256, finished: new Date(), logs: null }];
    },
  };
  const database = {
    $transaction(run: (client: typeof tx) => Promise<void>, options: { isolationLevel: string }) {
      assert.equal(options.isolationLevel, 'RepeatableRead');
      return run(tx);
    },
  } as unknown as PrismaClient;
  await assert.rejects(preflightProtectedCurrentRelease(database, release, new Set([release[1].name])),
    /PROTECTED_CURRENT_RELEASE_PARTIAL_HISTORY/);
  assert.deepEqual(calls, []);
  await assert.rejects(preflightProtectedCurrentRelease(database, release, new Set([release[0].name])),
    /PROTECTED_CURRENT_RELEASE_HISTORY_UNPROVEN/);
  assert.deepEqual(calls, ['SET TRANSACTION READ ONLY', 'read receipt']);
});

test('same-operation retry rejects changed quantity, duty, waybill, or pickup evidence', () => {
  const owner = { deploymentId: 'operation-1', releaseId: 'release-1', leaseToken: 'lease-1' };
  const receipt = { deploymentId: owner.deploymentId, releaseId: owner.releaseId,
    quantityProofSha256: 'q', dutyRows: '437', sequenceProofSha256: 's', pickupDispatchRows: '19:41',
    personalPickupDispatchRows: '19:41', sepidarSeedSha256: 'digest' };
  const { deploymentId, releaseId, ...observed } = receipt;
  assert.doesNotThrow(() => assertProtectedCurrentReleaseRetryEvidence(receipt, owner, observed));
  for (const key of Object.keys(observed) as Array<keyof typeof observed>) {
    assert.throws(() => assertProtectedCurrentReleaseRetryEvidence(receipt, owner,
      { ...observed, [key]: 'changed' }), /RETRY_DATA_DRIFT/);
  }
  assert.throws(() => assertProtectedCurrentReleaseRetryEvidence({ ...receipt, deploymentId: '' }, owner, observed),
    /HISTORY_UNPROVEN/);
  assert.doesNotThrow(() => assertProtectedCurrentReleaseRetryEvidence(receipt,
    { ...owner, deploymentId: 'later-operation' }, observed));
});

test('the protected plan covers the repository migration delta from the December 8 release', () => {
  const files = migrationFiles();
  const applied = new Set([...files.keys()].filter(name => name < '20261209'));
  for (const name of accountingMigrations) files.delete(name);
  const { pending, release } = planProtectedCurrentRelease(files, applied);
  const performance = '20261214090000_performance_erp_release_identity';
  const historical = '20261214120000_historical_buyer_confirmation';
  const runtimeRead = '20261214121000_historical_buyer_confirmation_runtime_read';
  const reusable = '20261217120000_reuse_partner_approved_allocation_pricing';
  assert.deepEqual(planProtectedCurrentRelease(files, new Set([...files.keys()].filter(name => name !== reusable))).pending, [reusable]);
  assert.deepEqual(release.at(-1)?.tables, ['partner_allocation_revision_pricing']);
  assert.match(release.at(-1)!.statements[0], /DROP CONSTRAINT IF EXISTS "partner_allocation_revision_pricing_pricingIntegrityHash_key";$/);
  assert.deepEqual(pending.slice(-5), [performance, historical, runtimeRead, '20261215120000_customer_allocation_confirmed_plan', reusable]);
  assert.deepEqual(release.at(-2)?.functions, ['require_active_grouped_allocation_child']);
  assert.match(release.at(-2)!.statements[0], /GROUPED_ALLOCATION_PLAN_INCOMPLETE/);
  assert.deepEqual(release.slice(-5, -2).map(row => row.tables), [
    ['performance_promotion_evidence'],
    ['dispatch_delivery_receipts', 'historical_movement_buyer_confirmations'],
    ['historical_movement_buyer_confirmations'],
  ]);
  assert.ok(release.slice(-5, -2).every(row => row.functions.length === 0));
  assert.deepEqual(release.at(-3)?.statements, [
    'GRANT SELECT ON TABLE public.historical_movement_buyer_confirmations TO sabalan_application_runtime;',
  ]);
  assert.equal(createHash('sha256').update(release.slice(0, 105).map(row => row.sha256).join('\n')).digest('hex'),
    '32d7659f03898ca1419623a720400806480a8ce5bd9cde32e307994c8c7f20aa');
  assert.equal(createHash('sha256').update(release.slice(0, 104).map(row => row.sha256).join('\n')).digest('hex'),
    'de7f1bf981e8c7caa2ec041ba1440645c2cf4e60ffb74cd055510e1c7c0c72c1');

  files.set('20991231000000_unreviewed_migration', Buffer.from('SELECT 1;'));
  assert.throws(() => planProtectedCurrentRelease(files, applied), /CURRENT_RELEASE_SET_UNPROVEN/);
});

test('the complete current release is admitted only with its reviewed ordered SQL bytes', () => {
  const directory = path.resolve(__dirname, '../../../prisma/migrations');
  const names = [
    '20261021120000_attendance_effective_rest_windows',
    '20261025120000_preserve_exact_fulfillment_quantities',
    '20261028090000_sales_dispatch_invoices',
    '20261028093000_sales_invoice_evidence_constraints',
    '20261028100000_sales_invoice_correction_evidence',
    '20261031130000_purchasing_operational_workspace',
    '20261101160000_supply_chain_exact_purchase_quantities',
    '20261101170000_purchasing_private_attachments',
    '20261102120000_accounting_financial_approval_receipts',
    '20261104150000_purchasing_duty_optional_deadline',
    '20261107000100_restart_dispatch_waybill_sequence_at_zero',
    '20261107120000_legacy_waybill_reconstructions',
    '20261108000100_start_new_waybill_numbers_at_one',
    '20261115120000_accounting_dashboard_change_versions',
    '20261115121000_accounting_dashboard_partner_sources',
    '20261115122000_accounting_dashboard_partner_revision_key',
    '20261115123000_accounting_dashboard_presentation_sources',
    '20261115124000_accounting_dashboard_private_owner_scope',
    '20261115125000_accounting_dashboard_mixed_financial_owner',
    '20261115130000_accounting_dashboard_user_name_scope',
    '20261115130000_loading_cancellation_duty',
    '20261115131000_accounting_private_marker_index',
    '20261116100000_customer_pickup_driver_source',
    '20261116100100_customer_pickup_dispatch',
    '20261117120000_retire_attachment_scan_status',
    '20261116120000_customer_allocation_intents',
    '20261116121000_bind_allocation_intent_result',
    '20261116122000_serialize_customer_allocation_reservations',
    '20261116123000_cancel_unreceived_allocation_intents',
    '20261116124000_serialize_allocation_command_keys',
    '20261116130000_grouped_allocation_child_lineage',
    '20261116131000_customer_allocation_closed_control',
    '20261116132000_close_grouped_allocation_child_backstop',
    '20261116133000_customer_allocation_controller_transition',
    '20261117130000_store_dispatch_exit_otp_code',
    '20261117140000_customer_allocation_controller_closure',
    '20261117150000_customer_allocation_runtime_admission',
    '20261117160000_partner_release_readiness_completed_projection',
    '20261118100000_sepidar_loading_reference',
    '20261118120000_personal_pickup_source',
    '20261118120100_personal_pickup_dispatch',
    '20261120120000_grant_runtime_customer_card_insert',
    '20261120121000_protect_partner_number_reservation',
    '20261120122000_protect_runtime_disclosure_revision',
    '20261120123000_protect_runtime_reference_row_locks',
    '20261120124000_runtime_dispatch_permissions',
    '20261120125000_runtime_driver_assignment_permissions',
    '20261120126000_runtime_partner_receipt_permissions',
    '20261120127000_runtime_partner_inquiry_evidence_locks',
    '20261123110000_stone_return_receipts',
    '20261123111000_stone_return_allocation_drafts',
    '20261123130000_sepidar_dispatch_invoices',
    '20261123130000_stone_excess_shipment_return',
    '20261123140000_stone_return_finalizations',
    '20261125110000_accounting_neutral_normal_side',
    '20261125110000_project_return_guard_admission',
    '20261125112000_sepidar_customer_opening_admission',
    '20261125120000_project_return_receipts',
    '20261125130000_project_return_item_intake',
    '20261125140000_project_return_guard_release',
    '20261125142000_sepidar_opening_cheque_anchors',
    '20261125150000_project_return_allocation_draft',
    '20261125160000_project_return_operational_rework',
    '20261125170000_project_return_finalized_correction',
    '20261125180000_project_return_version_immutability',
    '20261126090000_project_return_item_area',
    '20261126100000_project_return_sepidar_revisions',
    '20261127120000_sepidar_cheque_batch_admission',
    '20261127121000_sepidar_cheque_anchor_runtime_permissions',
    '20261129090000_project_return_invoice_pdf',
    '20261129120000_accounting_dashboard_invoice_line_insert_batch',
    '20261129121000_accounting_dashboard_contract_child_insert_batch',
    '20261129122000_accounting_dashboard_contract_child_update_delete_batch',
    '20261129122000_partner_service_pair_identity_join',
    '20261129123000_performance_retention_assessment_schedule',
    '20261129123000_queue_hiring_invitation_sms',
    '20261128143000_sales_invoice_buyer_confirmation',
    '20261129100000_accounting_dispatch_continuity',
    '20261129101000_partner_customer_dispatch_invoice',
    '20261129102000_dispatch_commercial_pricing',
    '20261129103000_seller_dispatch_duty_deadline',
    '20261129104000_partner_loading_wizard',
    '20261129105000_partner_seller_dispatch_duty_guard',
    '20261201090000_seller_commitment_revisions',
    '20261201100000_seller_commitment_bulk_requests',
    '20261201101000_seller_commitment_runtime_permissions',
    '20261201120000_project_return_product_details',
    '20261202100000_project_return_invoice_total',
    '20261202113000_project_return_invoice_serial',
    '20261202114000_project_return_invoice_serial_runtime_permission',
    '20261206100000_customer_cheque_runtime_admission',
    '20261207120000_configurable_seller_goals',
    '20261209110000_manager_recorded_past_exit',
    '20261210130000_sales_team_goals',
    '20261213100000_dispatch_delivery_receipts',
    '20261213101000_dispatch_delivery_codes',
    '20261213102000_dispatch_delivery_code_recovery',
    '20261213103000_dispatch_delivery_admission_fence',
    '20261213104000_dispatch_delivery_receipt_activation',
    '20261213105000_crm_prospective_contacts',
    '20261213106000_crm_follow_up_media',
    '20261213107000_crm_follow_up_reviews',
    '20261213108000_crm_first_sale_profile',
    '20261213109000_dispatch_and_team_goal_runtime_permissions',
    '20261214090000_performance_erp_release_identity',
    '20261214120000_historical_buyer_confirmation',
    '20261214121000_historical_buyer_confirmation_runtime_read',
    '20261215120000_customer_allocation_confirmed_plan',
    '20261217120000_reuse_partner_approved_allocation_pricing',
  ];
  const files = names.map(name => [name, fs.readFileSync(path.join(directory, name, 'migration.sql'))] as const);
  const release = compileProtectedCurrentRelease(files);
  assert.deepEqual(release.map(row => row.name), names);
  assert.ok(release.every(row => row.statements.length > 0));
  assert.ok(release.flatMap(row => row.statements).every(sql => !/^\s*(?:BEGIN|COMMIT)\s*;?\s*$/i.test(sql)));
  assert.deepEqual(release.slice(54).map(row => row.statements.length),
    [1, 6, 22, 21, 2, 3, 5, 3, 5, 3, 10, 1, 2, 10, 2, 1, 2, 3, 7, 1, 4, 2, 6, 6, 3, 5, 3, 1, 1, 2, 1, 2, 3, 1, 4, 1, 9, 23, 1, 15, 5, 6, 2, 3, 1, 4, 7, 12, 4, 1, 1, 2, 1, 1, 1]);
  assert.deepEqual(release[91].tables, [
    'seller_goal_indicators', 'seller_goal_indicator_versions', 'seller_goals', 'seller_goal_revisions',
  ]);
  assert.match(release[91].statements.at(-1)!, /^DO \$\$[\s\S]+END \$\$;$/);
  assert.deepEqual(release[85].tables, ['seller_commitment_revisions', 'seller_commitment_bulk_requests']);
  assert.deepEqual(release[86].tables, ['project_return_version_items']);
  assert.deepEqual(release[87].tables, ['project_return_invoice_pdfs']);
  assert.deepEqual(release[88].tables, ['project_return_invoice_pdfs']);
  assert.match(release[89].statements[0], /GRANT USAGE ON SEQUENCE public.project_return_invoice_serial_seq TO sabalan_application_runtime/);
  assert.ok(release[56].tables.includes('accounting_customer_opening_reviews'));
  assert.ok(release[56].functions.includes('sepidar_customer_opening_runtime_admitted'));
  assert.ok(release[64].tables.includes('project_return_version_items'));
  assert.deepEqual(release[65].tables, ['project_return_version_items']);
  assert.deepEqual(release[66].tables, ['project_return_sepidar_revisions']);
  assert.equal(createHash('sha256').update(release.slice(0, 12).map(row => row.sha256).join('\n')).digest('hex'),
    'af48acb67350bc35b1ac156029d41011a9dc301cc605bce2729e978ae65e07e2');
  assert.ok(!release[10].statements.join(' ').includes('setval('));
  assert.equal(release[12].statements.length, 2);
  assert.match(release[12].statements[0], /^LOCK TABLE/);
  assert.ok(release[21].tables.includes('accounting_financial_records'));
  assert.deepEqual(release[22].statements, [`ALTER TYPE "GuardDriverSource" ADD VALUE 'CUSTOMER_PICKUP';`]);
  assert.equal(release[23].statements.length, 6);
  assert.deepEqual(release[23].tables.sort(), [
    'dispatch_confirmation_sessions', 'dispatch_pickup_verifications', 'guard_driver_queue_turns',
  ]);
  assert.throws(() => compileProtectedCurrentRelease(files.slice(1)), /CURRENT_RELEASE_SET_UNPROVEN/);
  const changed = files.map(([name, bytes], index) => index === 3 ? [name, Buffer.concat([bytes, Buffer.from('\n-- drift')])] as const : [name, bytes] as const);
  assert.throws(() => compileProtectedCurrentRelease(changed), /SQL_IDENTITY_MISMATCH/);
  assert.deepEqual(release[29].functions, ['serialize_customer_command_key_within', 'serialize_customer_allocation_intent_insert']);
  assert.deepEqual(release[32].functions, ['require_active_grouped_allocation_child']);
  assert.equal(release[24].statements.length, 5);
  assert.ok(release[24].statements.every(sql => /^ALTER TABLE/.test(sql)));
  const [sepidarReference, personalPickupSource, personalPickupDispatch, customerCardInsert, partnerNumberReservation] = release.slice(38, 43);
  assert.equal(sepidarReference.statements.length, 2);
  assert.deepEqual(sepidarReference.tables, ['logistics_loadings']);
  assert.deepEqual(personalPickupSource.statements, [`ALTER TYPE "GuardDriverSource" ADD VALUE 'PERSONAL_PICKUP';`]);
  assert.equal(personalPickupDispatch.statements.length, 5);
  assert.deepEqual(personalPickupDispatch.tables.sort(), ['dispatch_confirmation_sessions', 'guard_driver_queue_turns']);
  assert.equal(customerCardInsert.statements.length, 1);
  assert.deepEqual(customerCardInsert.tables, ['crm_customer_cards', 'crm_customers']);
  assert.deepEqual(customerCardInsert.functions, ['guard_customer_card_membership', 'init_customer_card']);
  assert.equal(partnerNumberReservation.statements.length, 3);
  assert.deepEqual(partnerNumberReservation.tables, ['partner_commercial_numbers', 'partner_sale_cases',
    'sabalan_to_partner_sale_records', 'sales_contracts']);
  assert.deepEqual(partnerNumberReservation.functions, ['partner_reserve_number']);
  assert.equal(release[43].statements.length, 4);
  assert.deepEqual(release[43].tables, ['performance_disclosure_revision', 'performance_policy_versions',
    'performance_criterion_versions', 'performance_template_versions', 'performance_cycles', 'performance_evaluations',
    'performance_evaluation_sections', 'performance_drafts', 'performance_submissions', 'performance_reviews',
    'performance_accepted_results', 'performance_export_receipts', 'performance_consequence_handoffs', 'performance_privacy_cases']);
  assert.deepEqual(release[43].functions, ['performance_guard_canonical_write', 'performance_preserve_first_write']);
  assert.equal(release[44].statements.length, 2);
  assert.deepEqual(release[44].tables, ['external_driver_documents', 'external_vehicle_documents', 'partner_commercial_accounts', 'partner_commercial_numbers', 'partner_duplicate_customer_matches', 'partner_identity_evidence', 'partner_terms_policies', 'simple_performance_profiles']);
  assert.deepEqual(release[44].functions, ['protect_runtime_reference_row']);
  for (let migrationIndex = 22; migrationIndex < files.length; migrationIndex++) {
    const changedMigration = files.map(([name, bytes], index) => index === migrationIndex
      ? [name, Buffer.concat([bytes, Buffer.from('\n-- drift')])] as const : [name, bytes] as const);
    assert.throws(() => compileProtectedCurrentRelease(changedMigration), /SQL_IDENTITY_MISMATCH/);
  }
});

test('protected migration receipts verify exact ACLs across the dormant to restricted login cutover', async () => {
  const runtime = 'sabalan_application_runtime';
  const owner = 'postgres';
  const database = 'sabalan';
  const grant = (grantee: string, privilege: string) => ({ grantee, privilege, grantable: false, grantor: owner });
  const table = (name: string, runtimePrivileges: string[]) => {
    const ownerPrivileges = ['DELETE', 'INSERT', 'REFERENCES', 'SELECT', 'TRIGGER', 'TRUNCATE', 'UPDATE'];
    return { kind: 'table', name, owner, ownerPrivileges, securityDefiner: false, columnAcl: false,
      grants: [...ownerPrivileges.map(verb => grant(owner, verb)), ...runtimePrivileges.map(verb => grant(runtime, verb))] };
  };
  const routine = (name: string, securityDefiner: boolean) => ({ kind: 'function', name, owner, securityDefiner,
    columnAcl: false, ownerPrivileges: ['EXECUTE'],
    grants: [grant(owner, 'EXECUTE'), ...(securityDefiner ? [] : [grant('', 'EXECUTE')])] });
  type ObjectAcl = ReturnType<typeof table>;
  const query = (login: boolean, objects: ObjectAcl[], admitted = true) => ({
    async $queryRaw<T>(sql: TemplateStringsArray | Prisma.Sql): Promise<T> {
      const rows = 'strings' in sql ? objects : [{ admitted, owner, database, login }];
      return rows as T;
    },
  });
  const legacy = { DEPLOYMENT_CHECKPOINT_RUNTIME_USER: owner, BACKEND_RUNTIME_ROLE: 'control',
    DATABASE_URL: `postgresql://${owner}@localhost/${database}` };
  const split = { ...legacy, DEPLOYMENT_CHECKPOINT_RUNTIME_USER: runtime };
  const names = new Set(['20261120120000_grant_runtime_customer_card_insert',
    '20261120121000_protect_partner_number_reservation']);
  const routines = [routine('guard_customer_card_membership', false), routine('init_customer_card', false),
    routine('partner_reserve_number', true)];
  const stagedTables = [table('crm_customer_cards', ['DELETE', 'INSERT', 'SELECT']), table('partner_commercial_numbers', ['SELECT'])];
  const dormantTables = [table('crm_customer_cards', []), table('partner_commercial_numbers', [])];
  const dormant = await protectedCurrentReleaseRuntimeAclProof(query(false, [...dormantTables, ...routines]), names, legacy);
  assert.ok(dormant);
  const active = await protectedCurrentReleaseRuntimeAclProof(query(true, [...stagedTables, ...routines]), names, split);
  assert.deepEqual(active, dormant);

  assert.equal(await protectedCurrentReleaseRuntimeAclProof({ $queryRaw() {
    throw new Error('Historical receipts must have no ACL query or proof fields');
  } }, new Set(['20261118120100_personal_pickup_dispatch']), legacy), undefined);
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(false, [...dormantTables, ...routines]), names, split),
    /RUNTIME_ROLE_UNPROVEN/);
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, [...stagedTables, ...routines]), names, legacy),
    /RUNTIME_ROLE_UNPROVEN/);
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, [...stagedTables, ...routines], false), names, split),
    /RUNTIME_ROLE_UNPROVEN/);
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(false, [...stagedTables, ...routines]), names, legacy),
    /RUNTIME_ACL_DRIFT/);

  const postingNames = new Set([...names, ...accountingMigrations.slice(0, 6)]);
  const accounting = [
    table('accounting_customer_advance_movements', ['SELECT', 'INSERT']),
    routine('bind_customer_advance_owner', false), routine('verify_customer_advance_designation', false),
    routine('reject_advance_change', false), routine('check_sales_invoice_scope', false),
    routine('accounting_reject_immutable_change', false),
  ];
  const postingTables = (verbs: string[]) =>
    [table('project_return_postings', verbs), table('project_return_credit_reversals', verbs)];
  const postingObjects = [...stagedTables, ...routines, ...accounting];
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(true, [...postingObjects, ...postingTables([])]), postingNames, split));
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true,
    [...postingObjects, ...postingTables(['SELECT', 'INSERT'])]), postingNames, split), /RUNTIME_ACL_DRIFT/);
  for (const changed of [
    table(accounting[0].name, ['SELECT']), table(accounting[0].name, ['SELECT', 'INSERT', 'UPDATE']),
    { ...accounting[0], owner: runtime }, { ...accounting[0], columnAcl: true },
    ...accounting.slice(1).map(fn => routine(fn.name, true)),
  ]) {
    const objects = postingObjects.map(object => object.name === changed.name ? changed : object);
    await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, [...objects, ...postingTables([])]),
      postingNames, split), /RUNTIME_ACL_DRIFT/);
  }

  const granted = new Set([...names, ...accountingMigrations]);
  const appendOnly = postingTables(['INSERT', 'SELECT']);
  const activePosting = await protectedCurrentReleaseRuntimeAclProof(query(true,
    [...postingObjects, ...appendOnly]), granted, split);
  assert.ok(activePosting);
  assert.deepEqual(await protectedCurrentReleaseRuntimeAclProof(query(false,
    [...dormantTables, ...routines, ...accounting, ...appendOnly]), granted, legacy), activePosting);
  for (const verbs of [[], ['SELECT'], ['INSERT', 'SELECT', 'DELETE']]) {
    await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, [...postingObjects, ...postingTables(verbs)]),
      granted, split), /RUNTIME_ACL_DRIFT/);
  }

  const [cards, registry] = stagedTables;
  const [membership, init, reserve] = routines;
  for (const changed of [
    [table(cards.name, ['DELETE', 'SELECT']), registry, ...routines],
    [cards, table(registry.name, ['SELECT', 'UPDATE']), ...routines],
    [{ ...cards, columnAcl: true }, registry, ...routines],
    [{ ...cards, grants: cards.grants.map(entry => ({ ...entry, grantable: entry.grantee === runtime })) }, registry, ...routines],
    [{ ...cards, grants: cards.grants.map(entry => ({ ...entry, grantor: runtime })) }, registry, ...routines],
    [cards, registry, { ...membership, grants: [grant(owner, 'EXECUTE')] }, init, reserve],
    ...['', runtime, 'sabalan_allocation_controller', 'foreign_role'].map(grantee => [
      ...stagedTables, membership, init, { ...reserve, grants: [...reserve.grants, grant(grantee, 'EXECUTE')] },
    ]),
  ]) {
    await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, changed), names, split), /RUNTIME_ACL_DRIFT/);
  }

  const fullNames = new Set([...names, '20261120122000_protect_runtime_disclosure_revision',
    '20261120123000_protect_runtime_reference_row_locks',
    '20261120124000_runtime_dispatch_permissions', '20261120125000_runtime_driver_assignment_permissions', '20261120126000_runtime_partner_receipt_permissions',
    '20261120127000_runtime_partner_inquiry_evidence_locks']);
  const fullTables = [cards, table(registry.name, ['SELECT', 'UPDATE']),
    ...['external_driver_documents', 'external_vehicle_documents', 'partner_commercial_accounts',
      'partner_duplicate_customer_matches', 'simple_performance_profiles'].map(name => table(name, ['INSERT', 'SELECT', 'UPDATE'])),
    ...['logistics_loading_lines', 'shipment_quantity_evidence']
      .map(name => table(name, ['DELETE', 'INSERT', 'SELECT', 'UPDATE'])),
    ...['driver_vehicle_assignments', 'external_driver_vehicle_assignments']
      .map(name => table(name, ['INSERT', 'SELECT', 'UPDATE'])),
    ...['partner_case_events', 'partner_payment_installments', 'partner_payment_plans', 'partner_retail_receipt_allocations', 'partner_retail_receipts']
      .map(name => table(name, ['INSERT', 'SELECT', 'UPDATE'])),
    ...['partner_conversion_dispositions', 'partner_inquiry_approvals', 'partner_inquiry_assignments',
      'partner_profile_responder_assignments', 'sales_contract_draft_audits', 'sales_contract_seller_audits']
      .map(name => table(name, ['INSERT', 'SELECT', 'UPDATE'])),
    ...['partner_identity_evidence', 'partner_terms_policies', 'performance_disclosure_revision']
      .map(name => table(name, ['SELECT', 'UPDATE']))];
  const fullRoutines = [...routines, routine('performance_guard_canonical_write', true),
    routine('performance_preserve_first_write', false), routine('protect_runtime_reference_row', false),
    routine('protect_runtime_loading_line_write', false),
    routine('prevent_shipment_quantity_evidence_mutation', false),
    routine('protect_runtime_driver_assignment_identity', false),
    routine('protect_runtime_partner_receipt_assembly', false)];
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(true, [...fullTables, ...fullRoutines]), fullNames, split));
  const novemberNames = new Set([...fullNames,
    '20261123110000_stone_return_receipts', '20261123111000_stone_return_allocation_drafts',
    '20261123130000_sepidar_dispatch_invoices', '20261123140000_stone_return_finalizations']);
  const stone = ['stone_return_receipts', 'stone_return_allocation_drafts', 'stone_return_allocation_draft_rows',
    'stone_return_finalizations'].map(name => table(name, ['INSERT', 'SELECT']));
  const novemberObjects = [...fullTables, ...fullRoutines, ...stone];
  const invoices = (verbs: string[]) => table('sepidar_dispatch_invoices', verbs);
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(true,
    [...novemberObjects, invoices(['INSERT', 'DELETE', 'SELECT'])]), novemberNames, split));
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true,
    [...novemberObjects, invoices(['INSERT', 'DELETE', 'SELECT', 'UPDATE'])]), novemberNames, split), /RUNTIME_ACL_DRIFT/);
  const sellerNames = new Set([...novemberNames, '20261201101000_seller_commitment_runtime_permissions']);
  const sellerObjects = [...novemberObjects, invoices(['INSERT', 'DELETE', 'SELECT']),
    table('seller_commitment_revisions', ['INSERT', 'SELECT'])];
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(true,
    [...sellerObjects, table('seller_commitment_bulk_requests', ['INSERT', 'SELECT'])]), sellerNames, split));
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true,
    [...sellerObjects, table('seller_commitment_bulk_requests', ['INSERT', 'SELECT', 'UPDATE'])]), sellerNames, split), /RUNTIME_ACL_DRIFT/);
  const historicalTable = 'historical_movement_buyer_confirmations';
  const historical = new Set([...names, '20261214120000_historical_buyer_confirmation']);
  const historicalRead = new Set([...historical, '20261214121000_historical_buyer_confirmation_runtime_read']);
  const ungranted = table(historicalTable, []);
  const readOnly = table(historicalTable, ['SELECT']);
  const writeGrant = table(historicalTable, ['SELECT', 'INSERT']);
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(false, [...dormantTables, ...routines, ungranted]), historical, legacy));
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(false, [...dormantTables, ...routines, readOnly]), historicalRead, legacy));
  assert.ok(await protectedCurrentReleaseRuntimeAclProof(query(true, [...stagedTables, ...routines, readOnly]), historicalRead, split));
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(false, [...dormantTables, ...routines, ungranted]), historicalRead, legacy),
    /RUNTIME_ACL_DRIFT/);
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, [...stagedTables, ...routines, writeGrant]), historicalRead, split),
    /RUNTIME_ACL_DRIFT/);
  await assert.rejects(protectedCurrentReleaseRuntimeAclProof(query(true, [registry, ...fullTables.filter(object => object.name !== registry.name),
    ...fullRoutines]), fullNames, split), /RUNTIME_ACL_DRIFT/);
});

test('protected bootstrap accepts only the reviewed complete SQL bytes, including original comments and line endings', () => {
  for (const name of ['20261014120000_hr_vehicle_assignment_plans']) {
    const bytes = fs.readFileSync(path.resolve(__dirname, '../../../prisma/migrations', name, 'migration.sql'));
    assert.equal(compileProtectedBridgeMigration(name, bytes).name, name);
    for (const position of [0, Math.floor(bytes.length / 2), bytes.length - 1]) {
      const changed = Buffer.from(bytes); changed[position] ^= 1;
      assert.throws(() => compileProtectedBridgeMigration(name, changed), /SQL_IDENTITY_MISMATCH/);
    }
    for (const changed of [Buffer.concat([bytes, Buffer.from('\nDROP TABLE users;')]), bytes.subarray(0, bytes.length - 1),
      Buffer.from(bytes.toString().replace(/\n/g, '\r\n'))]) {
      assert.throws(() => compileProtectedBridgeMigration(name, changed), /SQL_IDENTITY_MISMATCH/);
    }
  }
  for (const name of ['toString', '__proto__', '20261014140000_online_deployment_control', '../20261014140000_online_deployment_control']) {
    assert.throws(() => compileProtectedBridgeMigration(name, Buffer.from('CREATE TABLE arbitrary (id text)')), /MIGRATION_UNSUPPORTED/);
  }
});

test('the seven new accounting migrations have no implicit protected bridge authority', () => {
  const names = [
    '20261014150000_customer_opening_review',
    '20261014151000_customer_credit_settlement_source',
    '20261014152000_customer_receipt_components',
    '20261014153000_customer_receipt_adjustments',
    '20261014154000_customer_check_bank_outcomes',
    '20261014155000_customer_command_and_attribution',
    '20261014160000_customer_legacy_receipt_resolution',
  ];
  for (const name of names) {
    const bytes = fs.readFileSync(path.resolve(__dirname, '../../../prisma/migrations', name, 'migration.sql'));
    assert.throws(() => compileProtectedBridgeMigration(name, bytes), /MIGRATION_UNSUPPORTED/);
  }
});

test('day completion admits only the pinned successor of the completed reader catalog', () => {
  const sources = migrationFiles();
  const day = '20261227090000_attendance_day_completion';
  const reader = '20261223080000_attendance_reader_diagnostics';
  for (const name of [reader,day]) sources.set(name, fs.readFileSync(path.resolve(__dirname, '../../../prisma/migrations', name, 'migration.sql')));
  const applied = new Set(sources.keys());
  assert.deepEqual(planDayCompletion(sources, applied).pending, []);
  applied.delete(day);
  assert.deepEqual(planDayCompletion(sources, applied).pending, [day]);
  assert.throws(() => planDayCompletion(sources, new Set([...applied,'unreviewed'])));
  assert.throws(() => planDayCompletion(new Map(sources).set(day, Buffer.from('SELECT 1;')), applied));
  assert.throws(() => planDayCompletion(new Map(sources).set(reader, Buffer.from('SELECT 1;')), applied));
  applied.delete(reader);
  assert.throws(() => planDayCompletion(sources, applied));
});

test('paper receipt admits exactly one pinned ALTER after the completed day ledger', () => {
  const sources = paperLedger();
  const applied = new Set(sources.keys());
  assert.deepEqual(planPaperReceipt(sources, applied).pending, []);
  applied.delete(paper);
  const plan = planPaperReceipt(sources, applied);
  assert.deepEqual(plan.pending, [paper]);
  assert.deepEqual(plan.files.at(-1)?.tables, ['dispatch_delivery_receipts']);
  assert.equal(plan.files.at(-1)?.statements.length, 1);
  assert.throws(() => planPaperReceipt(new Map(sources).set(paper, Buffer.from('SELECT 1;')), applied));
  assert.throws(() => planPaperReceipt(sources, new Set([...applied, 'unreviewed'])));
  applied.delete('20261227090000_attendance_day_completion');
  assert.throws(() => planPaperReceipt(sources, applied));
  assert.throws(() => planPaperReceipt(sources, applied.add(paper)));
});

test('paper receipt extends the logical catalog without rewriting the day checkpoint', () => {
  const sources = paperLedger();
  const { files } = planPaperReceipt(sources, new Set(sources.keys()));
  const daySet = 'c5eb3e1b63a7cfe9e2660427bd72f4afb923cdddf31c9368df19ec198fe32e9a';
  const paperSet = '671383fb6f58960c4c035defed368c8d3e079289590d71e83d35b23dca5e3749';
  function read(order: number, releaseSetSha256: string, format = 'sabalan-protected-current-release/v2') {
    const checksum = files[order].sha256;
    const logs = JSON.stringify({ format, order, sqlSha256: checksum, releaseSetSha256,
      catalogDatabase: { name: 'db', oid: '12', systemIdentifier: '42' },
      deploymentId: 'deploy-release', releaseId: 'release', catalogSha256: 'a'.repeat(64) });
    return parseProtectedCurrentReleaseReceipt({ checksum, finished: true, logs }, files, order);
  }
  assert.doesNotThrow(() => read(117, daySet));
  assert.doesNotThrow(() => read(118, paperSet));
  assert.throws(() => read(117, paperSet));
  assert.throws(() => read(118, daySet));
  assert.throws(() => read(118, paperSet, 'sabalan-protected-current-release/v1'));
});

test('paper verification rejects a mismatched history and application refuses replay before opening a transaction', async () => {
  const sources = paperLedger();
  const applied = new Set(sources.keys());
  const database = {} as PrismaClient;
  const owner = { releaseId: 'release', deploymentId: 'deploy-release', leaseToken: '0'.repeat(64) };
  await assert.rejects(applyPaperReceipt(database, owner, sources, applied), /PAPER_ALREADY_INSTALLED/);
  applied.delete('20261227090000_attendance_day_completion');
  await assert.rejects(verifyPaperReceipt(database, sources, applied), /PAPER_PREDECESSOR_INVALID/);
  await assert.rejects(applyPaperReceipt(database, owner, sources, applied), /PAPER_PREDECESSOR_INVALID/);
});
