type TimelineEvent = {
  id: string;
  station: string;
  eventType: string;
  occurredAt: string;
  recordedAt?: string;
  actorId?: string | null;
  detail: Record<string, any>;
};

import { Prisma, PrismaClient } from '@prisma/client';

const normalizedKey = (key: string) => key.replace(/[^a-z0-9]/gi, '').toLowerCase();
const protectedKey = (key: string) => /phone|nationalcode|otp|digest|template|protected|envelope/.test(normalizedKey(key));
const viewOnlyIdentityKey = (key: string) => {
  const normalized = normalizedKey(key);
  return /^(actor|driver|personnel|workstation|guardactor)(id|name)?$/.test(normalized)
    || /^(first|last|full)name$/.test(normalized)
    || /^(recorded|created|issued|approved|admitted|dispatched|removed|reserved|revoked|voided|confirmed|cancelled|entered)by$/.test(normalized);
};
const sanitize = (value: unknown, viewOnly = false): any => {
  if (Array.isArray(value)) return value.map((item) => sanitize(item, viewOnly));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .filter(([key]) => !protectedKey(key) && (!viewOnly || !viewOnlyIdentityKey(key)))
    .map(([key, item]) => [key, sanitize(item, viewOnly)]));
};

export const projectDispatchCaseTimeline = (events: TimelineEvent[], access: { workspace: string; permission: string }) => {
  const viewOnly = access.permission === 'view';
  return {
    workspace: access.workspace,
    capabilities: { canMutateTimeline: false, viewOnly },
    events: events.map((event) => ({ ...event, actorId: viewOnly ? null : event.actorId || null,
      detail: sanitize(event.detail, viewOnly) }))
      .sort((left, right) => left.occurredAt.localeCompare(right.occurredAt) || left.id.localeCompare(right.id)),
  };
};

const snapshotName = (snapshot: unknown) => {
  if (!snapshot || typeof snapshot !== 'object') return 'راننده';
  const data = snapshot as Record<string, any>;
  if (data.kind === "PERSONAL_PICKUP_SELECTION") return "راننده شخصی";
  return data.driverName || data.fullName || [data.firstName, data.lastName].filter(Boolean).join(' ') || 'راننده';
};

const workspaceWhere = (workspace: string, filters: { subjectId?: string; loadingId?: string }): Prisma.GuardDriverQueueTurnWhereInput => {
  const scope: Prisma.GuardDriverQueueTurnWhereInput[] = [];
  if (filters.loadingId) scope.push({ OR: [{ loadingId: filters.loadingId }, { visitLoadings: { some: { id: filters.loadingId } } }, { allocationRevisions: { some: { loadingId: filters.loadingId } } }] });
  if (filters.subjectId) scope.push({ OR: [{ internalDriver: { personnelId: filters.subjectId } }, { internalDriverId: filters.subjectId }, { externalDriverId: filters.subjectId }] });
  if (workspace === 'logistics' && !filters.loadingId) scope.push({ OR: [{ loadingId: { not: null } }, { allocationRevisions: { some: {} } }] });
  if (workspace === 'accounting') scope.push({
    allocationRevisions: { some: { loadingId: filters.loadingId, candidate: { isNot: null } } },
  });
  return { AND: scope };
};

export const listDispatchCases = async (prisma: PrismaClient, access: { workspace: string; permission: string },
  filters: { subjectId?: string; loadingId?: string } = {}) => {
  const accounting = access.workspace === 'accounting';
  const turns = await prisma.guardDriverQueueTurn.findMany({
    where: workspaceWhere(access.workspace, filters),
    select: { id: true, status: true, admittedAt: true, updatedAt: true, loadingId: true, admissionSnapshot: true,
      internalDriver: { select: { personnelId: true } },
      loading: { select: { id: true, loadingNumber: true } },
      allocationRevisions: {
        where: { loadingId: filters.loadingId, candidate: accounting ? { isNot: null } : undefined },
        select: { loadingId: true, loading: { select: { loadingNumber: true, status: true } },
          candidate: { select: { id: true, status: true, waybills: { select: { number: true, status: true }, orderBy: { issuedAt: 'desc' }, take: 1 } } } },
        orderBy: [{ finalizedAt: 'desc' }, { revisionNumber: 'desc' }], take: 1,
      },
    },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 100,
  });
  return turns.map(turn => {
    const revision = turn.allocationRevisions[0];
    const waybill = revision?.candidate?.waybills[0];
    const currentLoadingNumber = !filters.loadingId || filters.loadingId === turn.loadingId ? turn.loading?.loadingNumber : null;
    return {
      id: turn.id,
      status: accounting && revision?.loading.status === 'CANCELLED' ? 'CANCELLED' : turn.status,
      admittedAt: turn.admittedAt,
      updatedAt: turn.updatedAt,
      loadingId: accounting ? revision?.loadingId ?? null : filters.loadingId ?? turn.loadingId,
      loadingNumber: accounting ? revision?.loading.loadingNumber ?? null : currentLoadingNumber || revision?.loading.loadingNumber || null,
      subjectId: turn.internalDriver?.personnelId || null,
      driverName: access.permission === 'view' ? 'Redacted' : snapshotName(turn.admissionSnapshot),
      accountingStatus: revision?.candidate?.status || null,
      accountingCandidateId: accounting && access.permission !== 'view' ? revision?.candidate?.id : undefined,
      waybill: waybill ? { ...waybill, number: waybill.number.toString() } : null,
      capabilities: { canMutateTimeline: false, viewOnly: access.permission === 'view' },
    };
  });
};

export const getDispatchCaseTimeline = async (prisma: PrismaClient, queueTurnId: string,
  access: { workspace: string; permission: string }, filters: { subjectId?: string; loadingId?: string } = {}) => {
  const turn = await prisma.guardDriverQueueTurn.findFirst({ where: { id: queueTurnId, ...workspaceWhere(access.workspace, filters) },
    include: { events: true, allocationRevisions: { where: { loadingId: filters.loadingId }, include: { candidate: { include: { workItem: true, commands: true,
      waybills: { include: { confirmationSessions: { include: { attempts: true, guardApprovals: true, exitAuthorization: true, alerts: true } },
        physicalExit: { include: { deliveryReceipt: { select: { confirmedAt: true, paperConfirmed: true, historicalConfirmationCutoff: true } } } },
        manualOutageExit: { include: { deliveryReceipt: { select: { confirmedAt: true, paperConfirmed: true, historicalConfirmationCutoff: true } } } }, dispatchCorrections: { include: { lines: true } } } } } }, physicalExit: true, manualOutageExit: true } } } });
  if (!turn) return null;
  // Older reopen records only captured the affected bills, before membership snapshots.
  const loadingBills = new Set(turn.allocationRevisions.flatMap(r => r.candidate?.waybills.map(b => b.id) ?? []));
  const queueEvents = turn.events.filter(event => {
    if (event.eventType === 'MANAGER_RECORDED_PAST_EXIT') return false;
    const loadingId = (event.payload as { loadingId?: string } | null)?.loadingId;
    const detail = event.payload as { targetId?: string; loadingIds?: string[]; affectedWaybillIds?: string[]; action?: string } | null;
    return !filters.loadingId || !loadingId || loadingId === filters.loadingId ||
      detail?.targetId === filters.loadingId || detail?.loadingIds?.includes(filters.loadingId) ||
      (event.eventType === 'VISIT_LOADINGS_CHANGED' && detail?.action === 'reopen' && !detail.loadingIds &&
        Array.isArray(detail.affectedWaybillIds) && detail.affectedWaybillIds.some(id => loadingBills.has(id)));
  });
  const events: TimelineEvent[] = queueEvents.map((item) => ({ id: item.id, station: turn.driverSource === 'PERSONAL_PICKUP'
    && !['PHYSICAL_EXIT_RECORDED', 'MANUAL_OUTAGE_EXIT_REGISTERED'].includes(item.eventType) ? 'LOGISTICS' : 'GUARD', eventType: item.eventType,
    occurredAt: item.recordedAt.toISOString(), actorId: item.actorId, detail: { fromStatus: item.fromStatus, toStatus: item.toStatus, reason: item.reason, ...(item.payload as any) } }));
  const aggregateIds = [turn.id];
  for (const revision of turn.allocationRevisions) {
    aggregateIds.push(revision.id);
    events.push({ id: revision.id, station: 'LOGISTICS', eventType: 'ALLOCATION_FINALIZED', occurredAt: revision.finalizedAt.toISOString(), actorId: revision.finalizedBy,
      detail: { revisionNumber: revision.revisionNumber, loadingId: revision.loadingId, integrityHash: revision.integrityHash } });
    const candidate = revision.candidate;
    if (!candidate) continue;
    aggregateIds.push(candidate.id);
    events.push({ id: `${candidate.id}:created`, station: 'ACCOUNTING', eventType: 'CANDIDATE_CREATED', occurredAt: candidate.createdAt.toISOString(), actorId: null, detail: {} });
    if (candidate.dispositionAt) events.push({ id: `${candidate.id}:disposition`, station: 'ACCOUNTING', eventType: `CANDIDATE_${candidate.status}`,
      occurredAt: candidate.dispositionAt.toISOString(), actorId: candidate.dispositionBy, detail: { reason: candidate.dispositionReason } });
    for (const command of candidate.commands) events.push({ id: command.id, station: 'ACCOUNTING', eventType: command.action, occurredAt: command.createdAt.toISOString(), actorId: command.actorId, detail: command.result as any });
    for (const waybill of candidate.waybills) {
      aggregateIds.push(waybill.id);
      events.push({ id: `${waybill.id}:issued`, station: 'ACCOUNTING', eventType: 'WAYBILL_ISSUED', occurredAt: waybill.issuedAt.toISOString(), actorId: waybill.issuedBy, detail: { number: waybill.number.toString(), integrityHash: waybill.integrityHash } });
      if (waybill.voidedAt) events.push({ id: `${waybill.id}:voided`, station: 'ACCOUNTING', eventType: 'WAYBILL_VOIDED', occurredAt: waybill.voidedAt.toISOString(), actorId: waybill.voidedBy, detail: { reason: waybill.voidReason } });
      for (const session of waybill.confirmationSessions) {
        aggregateIds.push(session.id);
        events.push({ id: `${session.id}:started`, station: 'ACCOUNTING', eventType: 'CONFIRMATION_STARTED', occurredAt: session.createdAt.toISOString(), actorId: session.accountingActorId, detail: { method: session.method, workstationId: session.workstationId } });
        const statusAt = session.confirmedAt || session.failedAt || session.cancelledAt || (session.status === 'EXPIRED' ? session.expiresAt : null);
        if (statusAt) events.push({ id: `${session.id}:status`, station: 'ACCOUNTING', eventType: `CONFIRMATION_${session.status}`, occurredAt: statusAt.toISOString(), actorId: session.accountingActorId, detail: { method: session.method } });
        for (const attempt of session.attempts) events.push({ id: attempt.id, station: 'ACCOUNTING', eventType: 'BIOMETRIC_ATTEMPT_RECORDED', occurredAt: attempt.recordedAt.toISOString(), actorId: null, detail: { sequence: attempt.sequence, result: attempt.result } });
        for (const alert of session.alerts) events.push({ id: alert.id, station: 'SYSTEM', eventType: alert.alertType, occurredAt: alert.createdAt.toISOString(), actorId: null, detail: alert.payload as any });
        for (const approval of session.guardApprovals) events.push({ id: approval.id, station: 'GUARD', eventType: 'GUARD_APPROVED', occurredAt: approval.approvedAt.toISOString(), actorId: approval.guardActorId, detail: { reason: approval.reason } });
        if (session.exitAuthorization) {
          const authorization = session.exitAuthorization;
          aggregateIds.push(authorization.id);
          events.push({ id: `${authorization.id}:issued`, station: 'SYSTEM', eventType: 'EXIT_AUTHORIZATION_ISSUED', occurredAt: authorization.issuedAt.toISOString(), actorId: null, detail: { method: authorization.method, validUntil: authorization.validUntil } });
          if (authorization.revokedAt) events.push({ id: `${authorization.id}:revoked`, station: 'SYSTEM', eventType: 'EXIT_AUTHORIZATION_REVOKED', occurredAt: authorization.revokedAt.toISOString(), actorId: authorization.revokedBy, detail: { reason: authorization.revocationReason } });
          if (authorization.consumedAt) events.push({ id: `${authorization.id}:consumed`, station: 'SYSTEM', eventType: 'EXIT_AUTHORIZATION_CONSUMED', occurredAt: authorization.consumedAt.toISOString(), actorId: authorization.consumedBy, detail: {} });
          if (authorization.status === 'EXPIRED' && !authorization.revokedAt && !authorization.consumedAt) events.push({ id: `${authorization.id}:expired`, station: 'SYSTEM', eventType: 'EXIT_AUTHORIZATION_EXPIRED', occurredAt: authorization.validUntil.toISOString(), actorId: null, detail: {} });
        }
      }
      const delivery = waybill.physicalExit?.deliveryReceipt ?? waybill.manualOutageExit?.deliveryReceipt;
      if (delivery?.confirmedAt && !delivery.paperConfirmed && !delivery.historicalConfirmationCutoff) {
        events.push({ id: waybill.id + ':delivery', station: 'SYSTEM', eventType: 'DELIVERY_CODE_CONFIRMED',
          occurredAt: delivery.confirmedAt.toISOString(), detail: { loadingId: revision.loadingId } });
      }
      if (waybill.physicalExit) {
        const managerial = waybill.physicalExit.method === 'MANAGER_RECORDED_PAST_EXIT';
        events.push({ id: waybill.physicalExit.id, station: managerial ? 'RECOVERY' : 'GUARD',
          eventType: managerial ? 'MANAGER_RECORDED_PAST_EXIT' : 'PHYSICAL_EXIT_RECORDED',
          occurredAt: waybill.physicalExit.occurredAt.toISOString(), recordedAt: waybill.physicalExit.recordedAt.toISOString(),
          actorId: waybill.physicalExit.recordedBy, detail: waybill.physicalExit.snapshot as any });
      }
      if (waybill.manualOutageExit) events.push({ id: waybill.manualOutageExit.id, station: 'RECOVERY', eventType: `MANUAL_EXIT_${waybill.manualOutageExit.status}`, occurredAt: waybill.manualOutageExit.actualOccurredAt.toISOString(), actorId: waybill.manualOutageExit.recordedBy, detail: { paperNumber: waybill.manualOutageExit.paperNumber } });
      for (const correction of waybill.dispatchCorrections) events.push({ id: correction.id, station: 'RECOVERY', eventType: `CORRECTION_${correction.status}`, occurredAt: correction.postedAt?.toISOString() || correction.createdAt.toISOString(), actorId: correction.postedBy || correction.createdBy, detail: { reason: correction.reason, effectiveAt: correction.effectiveAt } });
    }
  }
  const audits = await prisma.dispatchLifecycleAudit.findMany({ where: { aggregateId: { in: aggregateIds } }, orderBy: [{ recordedAt: 'asc' }, { id: 'asc' }] });
  for (const audit of audits) events.push({ id: `audit:${audit.id}`, station: 'AUDIT', eventType: audit.eventType,
    occurredAt: audit.recordedAt.toISOString(), actorId: audit.actorId, detail: { aggregateType: audit.aggregateType, ...(audit.payload as any) } });
  if (access.permission !== 'view') {
    const users = await prisma.user.findMany({ where: { id: { in: [...new Set(events.flatMap(e => e.actorId ? [e.actorId] : []))] } },
      select: { id: true, firstName: true, lastName: true } });
    const names = new Map(users.map(u => [u.id, [u.firstName,u.lastName].filter(Boolean).join(' ')]));
    for (const event of events) if (event.actorId && names.has(event.actorId) && event.detail && typeof event.detail === 'object') event.detail.actorName = names.get(event.actorId);
  }
  const loadingCancelled = queueEvents.some(event => event.eventType === 'FINALIZED_LOADING_CANCELLED');
  const status = access.workspace === 'accounting' && filters.loadingId && loadingCancelled ? 'CANCELLED' : turn.status;
  return { case: { id: turn.id, status, loadingId: filters.loadingId ?? turn.loadingId, admittedAt: turn.admittedAt },
    currentAction: (loadingCancelled && (Boolean(filters.loadingId) || turn.status === 'VOIDED'))
      || turn.status === 'EXIT_RECORDED' || turn.status === 'CLOSED_WITHOUT_LOADING' ? 'COMPLETE' : 'REVIEW_CURRENT_STATION',
    recovery: turn.status === 'VOIDED' && !loadingCancelled ? 'FOLLOW_REPLACEMENT' : null, ...projectDispatchCaseTimeline(events, access) };
};
