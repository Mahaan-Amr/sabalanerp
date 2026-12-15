import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Prisma } from '@prisma/client';
import { AccountingCustomerTreasuryError } from './accountingCustomerTreasury';

export type CustomerSourceShareOperation = 'grouped-allocation' | 'receipt-cancellation' | 'single-cheque-receipt' | 'single-cheque-lifecycle' | 'other';

export const closedCustomerSourceShareWrites = {
  status: 'CLOSED',
  message: 'این عملیات مالی در حال حاضر در دسترس نیست.',
} as const;

const embeddedCommit = (() => {
  try { return readFileSync(path.resolve(__dirname, '../../.allocation-build-commit'), 'utf8').trim(); }
  catch { return ''; }
})();

export const hasCustomerSemanticReleaseIdentity = () => /^[0-9a-f]{40}$/.test(embeddedCommit) && Boolean(process.env.DEPLOYMENT_RELEASE_ID);

export async function requireCustomerSourceSharesWithin(tx: Prisma.TransactionClient, operation: CustomerSourceShareOperation = 'other'): Promise<void> {
  if ('$transaction' in tx) throw new Error('CUSTOMER_SEMANTIC_TRANSACTION_REQUIRED');
  const releaseId = process.env.DEPLOYMENT_RELEASE_ID;
  if ((operation === 'single-cheque-receipt' || operation === 'single-cheque-lifecycle') && /^[0-9a-f]{40}$/.test(embeddedCommit) && releaseId) {
    // Older releases may lack the functions; ordinary releases have no cheque admission evidence.
    const authority = operation === 'single-cheque-receipt' ? 'customer_cheque_receipt_runtime_admitted' : 'customer_cheque_lifecycle_runtime_admitted';
    const [available] = await tx.$queryRaw<Array<{ callable: boolean }>>`
      SELECT EXISTS (
        SELECT 1 FROM pg_catalog.pg_proc AS authority
        JOIN pg_catalog.pg_roles AS runtime ON runtime.rolname = session_user
        WHERE authority.oid = pg_catalog.to_regprocedure(${`public.${authority}(text,text)`})
          AND runtime.rolname = 'sabalan_application_runtime' AND authority.prosecdef
          AND NOT (runtime.rolsuper OR runtime.rolcreatedb OR runtime.rolcreaterole OR runtime.rolinherit
            OR runtime.rolreplication OR runtime.rolbypassrls)
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members AS membership
            WHERE membership.roleid = runtime.oid OR membership.member = runtime.oid)
          AND EXISTS (SELECT 1 FROM pg_catalog.aclexplode(authority.proacl) AS grant_entry
            WHERE grant_entry.grantee = runtime.oid AND grant_entry.privilege_type = 'EXECUTE')
          AND NOT EXISTS (SELECT 1 FROM pg_catalog.aclexplode(COALESCE(authority.proacl,
            pg_catalog.acldefault('f', authority.proowner))) AS grant_entry
            WHERE grant_entry.grantee = 0 AND grant_entry.privilege_type = 'EXECUTE')
      ) AS callable
    `;
    if (available?.callable) {
      const query = operation === 'single-cheque-receipt'
        ? tx.$queryRaw<Array<{ admitted: boolean }>>`SELECT public.customer_cheque_receipt_runtime_admitted(${embeddedCommit}, ${releaseId}) AS admitted`
        : tx.$queryRaw<Array<{ admitted: boolean }>>`SELECT public.customer_cheque_lifecycle_runtime_admitted(${embeddedCommit}, ${releaseId}) AS admitted`;
      const [result] = await query;
      if (result?.admitted === true) return;
    }
  }
  if (operation === 'grouped-allocation' && /^[0-9a-f]{40}$/.test(embeddedCommit) && releaseId) {
    try {
      const [result] = await tx.$queryRaw<Array<{ admitted: boolean }>>`
        SELECT public.customer_allocation_runtime_admitted(${embeddedCommit}, ${releaseId}) AS admitted
      `;
      if (result?.admitted === true) return;
    } catch {
      // A missing migration or unavailable control is also closed.
    }
  }
  throw new AccountingCustomerTreasuryError('CUSTOMER_SOURCE_SHARES_CLOSED',
    closedCustomerSourceShareWrites.message, 409);
}
