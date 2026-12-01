import { isDeepStrictEqual } from 'node:util';

const refuse = () => { throw new Error('SEPIDAR_OPENING_PARTY_DATE_RELEASE_REFUSED'); };

async function assertDrainedSource(client, source, deploymentId) {
  await client.query('SELECT pg_catalog.pg_stat_clear_snapshot()');
  const { rows: [database] } = await client.query(
    `SELECT current_database() AS name,
      (SELECT oid::text FROM pg_catalog.pg_database WHERE datname = current_database()) AS oid,
      (SELECT system_identifier::text FROM pg_catalog.pg_control_system()) AS "systemIdentifier",
      session_user = current_user
      AND EXISTS (SELECT FROM pg_catalog.pg_locks lock
        JOIN pg_catalog.pg_stat_activity holder ON holder.pid = lock.pid
        WHERE lock.locktype = 'advisory' AND lock.granted AND lock.mode = 'ExclusiveLock'
          AND lock.classid = 0 AND lock.objid = 741936425 AND lock.objsubid = 1
          AND holder.datname = 'postgres' AND holder.application_name = $1)
      AND EXISTS (SELECT FROM pg_catalog.pg_roles AS runtime
        WHERE runtime.rolname = 'sabalan_application_runtime' AND runtime.rolcanlogin
          AND NOT (runtime.rolsuper OR runtime.rolcreatedb OR runtime.rolcreaterole OR runtime.rolinherit
            OR runtime.rolreplication OR runtime.rolbypassrls)
          AND NOT EXISTS (SELECT FROM pg_catalog.pg_auth_members WHERE roleid = runtime.oid OR member = runtime.oid))
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_stat_activity
        WHERE datname = current_database() AND backend_type = 'client backend' AND pid <> pg_backend_pid()
          AND application_name IS DISTINCT FROM $1
          AND (usename <> session_user OR application_name IS DISTINCT FROM 'sabalanerp-deployment'))
      AND NOT EXISTS (SELECT FROM pg_catalog.pg_prepared_xacts WHERE database = current_database()) AS drained`,
    [`sabalan-lock-${deploymentId}`],
  );
  if (!database?.drained || !source || database.name !== source.name || database.oid !== source.oid
    || database.systemIdentifier !== source.systemIdentifier) refuse();
}

async function lockReviewedParties(client, rows, replay, bookId, uncreatedDestination) {
  const { rows: matches } = await client.query(
    `SELECT ap.id, to_char(ap."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "beforeUpdatedAt"
    FROM jsonb_to_recordset($1::jsonb) AS change("partyId" text, "profileId" text, "destinationKey" text,
      "previousActiveFrom" timestamp, "proposedActiveFrom" timestamp, "profileActiveFrom" timestamp,
      "firstCustomerRoleEffectiveFrom" timestamp)
    JOIN public.accounting_parties ap ON ap.id = change."partyId"
    JOIN public.accounting_customer_profiles profile ON profile.id = change."profileId" AND profile."accountingPartyId" = ap.id
      AND profile."legalEntityId" = ap."legalEntityId" AND profile."partySourceKind" = ap."sourceKind"
      AND profile."partySourceId" = ap."sourceId"
    JOIN public.accounting_books book ON book.id = $3 AND book."legalEntityId" = ap."legalEntityId" AND book."isPrimary"
    LEFT JOIN public.crm_customers customer ON customer.id = profile."partySourceId"
    WHERE ap."sourceKind" = 'CUSTOMER' AND customer."partnerOwnerProfileId" IS NULL
      AND change."destinationKey" IN (profile.id, 'customer:' || profile."partySourceId")
      AND ap."activeTo" IS NULL AND profile."activeTo" IS NULL
      AND profile."activeFrom" = change."profileActiveFrom"
      AND ap."activeFrom" = CASE WHEN $2::boolean THEN change."proposedActiveFrom" ELSE change."previousActiveFrom" END
      AND change."firstCustomerRoleEffectiveFrom" = (SELECT min(role."effectiveFrom")
        FROM public.accounting_party_role_assignments role WHERE role."partyId" = ap.id AND role.role = 'CUSTOMER')
      AND NOT EXISTS (SELECT FROM public.accounting_customer_opening_reviews WHERE "profileId" = profile.id)
      AND EXISTS (
        SELECT FROM public.crm_customers fresh
        WHERE fresh.id = $4 AND fresh."cardDeletedAt" IS NULL AND fresh."partnerOwnerProfileId" IS NULL
          AND NOT EXISTS (SELECT FROM public.accounting_parties existing
            WHERE existing."legalEntityId" = book."legalEntityId" AND existing."sourceKind" = 'CUSTOMER' AND existing."sourceId" = fresh.id)
          AND NOT EXISTS (SELECT FROM public.accounting_customer_profiles existing
            WHERE existing."legalEntityId" = book."legalEntityId" AND existing."partySourceKind" = 'CUSTOMER' AND existing."partySourceId" = fresh.id)
      )
    ORDER BY ap.id FOR UPDATE OF ap, profile`,
    [JSON.stringify(rows), replay, bookId, uncreatedDestination.slice('customer:'.length)],
  );
  if (matches.length !== rows.length) refuse();
  return new Map(matches.map(row => [row.id, row.beforeUpdatedAt]));
}

async function amendReviewedParties(client, rows) {
  const { rows: updated } = await client.query(
    `UPDATE public.accounting_parties ap
      SET "activeFrom" = change."proposedActiveFrom", "updatedAt" = statement_timestamp() AT TIME ZONE 'UTC'
    FROM jsonb_to_recordset($1::jsonb) AS change("partyId" text, "proposedActiveFrom" timestamp)
    WHERE ap.id = change."partyId"
    RETURNING ap.id, to_char(ap."activeFrom", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "activeFrom",
      to_char(ap."updatedAt", 'YYYY-MM-DD"T"HH24:MI:SS.US') AS "updatedAt"`,
    [JSON.stringify(rows)],
  );
  if (updated.length !== rows.length) refuse();
  return new Map(updated.map(row => [row.id, row]));
}

/** The cohort change and its audit receipt commit on the same owned checkpoint or neither commits. */
export async function applySepidarPartyEffectiveDates(client, { evidence, pins, identity, checkpoint, checkpointMetadataSha256,
  hashCheckpoint, verifyMaintenance }) {
  const { deploymentId, releaseId, targetCommit, leaseToken, owner } = identity;
  const { rows, ...review } = evidence;
  const binding = {
    format: 'sepidar-opening-party-effective-date-receipt/v1', deploymentId, releaseId, targetCommit, owner,
    checkpointSha256: checkpoint.checksum, checkpointMetadataSha256, ...review,
    accountantId: pins.accountantId, ticket: pins.ticket, ticketId: pins.ticketId,
    preparationSha256: pins.preparationSha256, accountingApprovalSha256: pins.approvalSha256,
    captureSha256: pins.captureSha256, accountantReplySha256: pins.replySha256, parties: rows.length,
  };
  if (await verifyMaintenance() !== true) refuse();
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  try {
    await client.query("SET LOCAL lock_timeout = '5s'; SET LOCAL statement_timeout = '20s'");
    const { rows: [operation] } = await client.query(
      `SELECT "checkpointJson" AS checkpoint, "reportJson"->'sepidarPartyEffectiveDates' AS receipt
      FROM public.deployment_operations
      WHERE id = $1 AND "releaseId" = $2 AND "targetCommit" = $3 AND "leaseToken" = $4 AND owner = $5
        AND "activeKey" = 'production' AND phase = 'MIGRATIONS_APPLIED'
        AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'
      FOR UPDATE`,
      [deploymentId, releaseId, targetCommit, leaseToken, owner],
    );
    if (!operation?.checkpoint || hashCheckpoint(operation.checkpoint) !== checkpointMetadataSha256) refuse();
    await assertDrainedSource(client, checkpoint.sourceDatabase, deploymentId);
    const { rows: [previous] } = operation.receipt ? { rows: [] } : await client.query(
      `SELECT id, "releaseId", "targetCommit", owner, "checkpointJson" AS checkpoint,
        "reportJson"->'sepidarPartyEffectiveDates' AS receipt
      FROM public.deployment_operations
      WHERE phase = 'COMPLETED' AND "activeKey" IS NULL AND "completedAt" IS NOT NULL
        AND "reportJson"->'sepidarPartyEffectiveDates'->>'dateChangePlanSha256' = $1
      ORDER BY "completedAt" DESC, id DESC LIMIT 1`,
      [binding.dateChangePlanSha256],
    );
    if (previous && (!previous.checkpoint || !previous.receipt
      || previous.checkpoint.deploymentId !== previous.id || previous.checkpoint.releaseId !== previous.releaseId
      || previous.checkpoint.localVerified !== true || previous.checkpoint.remoteVerified !== true
      || previous.checkpoint.restoreVerified !== true || previous.checkpoint.manifestReadable !== true
      || previous.checkpoint.sourceDatabase?.name !== checkpoint.sourceDatabase.name
      || previous.checkpoint.sourceDatabase?.systemIdentifier !== checkpoint.sourceDatabase.systemIdentifier)) refuse();
    const prior = operation.receipt ?? previous?.receipt;
    const replay = prior != null;
    const matched = await lockReviewedParties(client, rows, replay, review.bookId, review.uncreatedDestination);
    let receipt = prior;
    if (replay) {
      const { rows: priorRows, ...priorBinding } = prior;
      const expected = previous ? { ...binding, deploymentId: previous.id, releaseId: previous.releaseId,
        targetCommit: previous.targetCommit, owner: previous.owner, checkpointSha256: previous.checkpoint.checksum,
        checkpointMetadataSha256: hashCheckpoint(previous.checkpoint) } : binding;
      if (!isDeepStrictEqual(priorBinding, expected) || !Array.isArray(priorRows) || priorRows.length !== rows.length
        || !rows.every((row, i) => {
          const { beforeUpdatedAt, afterUpdatedAt, ...priorRow } = priorRows[i] ?? {};
          return typeof beforeUpdatedAt === 'string' && typeof afterUpdatedAt === 'string'
            && matched.get(row.partyId) === afterUpdatedAt && isDeepStrictEqual(priorRow, row);
        })) refuse();
      receipt = { ...binding, rows: priorRows };
    } else {
      const updated = await amendReviewedParties(client, rows);
      receipt = { ...binding, rows: rows.map(row => {
        const postimage = updated.get(row.partyId);
        const beforeUpdatedAt = matched.get(row.partyId);
        if (!beforeUpdatedAt || postimage?.activeFrom !== row.proposedActiveFrom || !postimage.updatedAt) return refuse();
        return { ...row, beforeUpdatedAt, afterUpdatedAt: postimage.updatedAt };
      }) };
    }
    await assertDrainedSource(client, checkpoint.sourceDatabase, deploymentId);
    if (await verifyMaintenance() !== true) refuse();
    if (!operation.receipt) {
      const saved = await client.query(
        `UPDATE public.deployment_operations
        SET "reportJson" = COALESCE("reportJson", '{}'::jsonb) || jsonb_build_object('sepidarPartyEffectiveDates', $2::jsonb)
        WHERE id = $1 AND "leaseExpiresAt" > clock_timestamp() AT TIME ZONE 'UTC'`,
        [deploymentId, JSON.stringify(receipt)],
      );
      if (saved.rowCount !== 1) refuse();
    }
    await client.query('COMMIT');
    return { parties: binding.parties, dateChangePlanSha256: binding.dateChangePlanSha256, replay };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
