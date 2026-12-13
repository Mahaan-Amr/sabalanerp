import { reportWriteRequestFailure } from '../middleware/writeRequestObserver';
import { customerActivityCategorySchema, recordCustomerActivityCategory } from '../services/customerActivityCategory';
import { contractCustomerProfileReadyWhere, contractCustomerProfileSelect, isContractCustomerProfileReady } from '../services/crmContractCustomerProfile';
import { crmRelationshipSelect, effectiveCrmRelationshipStage } from '../services/crmFirstSale';
import { createCrmCancelledSaleRelationshipReviews } from './crmCancelledSaleRelationshipReviews';
import { readPartnerCustomerCrm, mutatePartnerCustomerCrm, readPartnerCustomerContractFinance, authorizePartnerCrmContractsRead } from '../services/partnerCustomerCrm';
import { readCustomerBuyerItems } from '../services/customerBuyerItems';
import { getEffectiveUserAccess } from '../services/effectiveAccessService';
import { customerCardVersion, updateAdminPartnerCustomerCard } from '../services/adminPartnerCustomerCard';
import { canManageCustomerCredit, customerCreditBalance, updateCustomerCreditPolicy, CustomerCreditError } from '../services/specialCustomerCredit';
import { customerManagementCapabilities, CustomerManagementError, previewCustomerDeletion, deleteCustomerInTransaction } from '../services/crmCustomerManagement';
import { prisma } from '../lib/prisma';
import express, { Response, type NextFunction } from 'express';
import { body, validationResult } from 'express-validator';
import { Prisma, PrismaClient } from '@prisma/client';
import { protect } from '../middleware/auth';
import { assertOrdinaryCustomerCreator, ordinaryCustomerCreationGuard, PartnerCustomerRouteRequiredError } from '../middleware/ordinaryCustomerCreation';
import { requireWorkspaceAccess, resolveWorkspacePermission, WORKSPACE_PERMISSIONS, WORKSPACES,
  type Workspace } from '../middleware/workspace';
import { requireFeatureAccess, requireAnyFeatureAccess, resolveAnyFeaturePermission, FEATURE_PERMISSIONS, FEATURES, FEATURE_WORKSPACE_MAP,
  type Feature } from '../middleware/feature';
import { expandPersianSearchTokenVariants, normalizePersianSearchTokens } from '../services/crmCustomerSearch';
import { resolveEffectiveNarrowAuthority, resolveNarrowFeatureAccess } from '../services/narrowFeatureAccess';
import { randomUUID } from 'node:crypto';
import { transferDecisionRecipients, canReadTransferNotice } from '../services/partnerSales/crm/transferAccess';
import { createPartnerCrmService } from '../services/partnerSales/crm/service';
import { createAuditedPartnerAuthorization } from '../services/partnerSales/authorization/audited';
import { publishNotificationEvent } from '../services/notificationService';
import { canApplyFollowUpAssessment, followUpCorrectionInput, followUpReviewHistory, followUpReviewInput,
  followUpReviewStateSelect, lockFollowUpReviewContext, ordinaryFollowUpScope,
  visibleFollowUpReviewState } from '../services/crm/followUpReviews';
import type { Result } from '@sabalanerp/partner-sales-contracts';
import { registerFollowUpMediaRoutes } from './crmFollowUpMedia';
import { bindFollowUpMedia, FollowUpMediaInputError, followUpAttachmentInclude, prepareFollowUpMedia } from '../services/crm/followUpMedia';

const router = express.Router();
const DEBUG_LOGS = process.env.NODE_ENV !== 'production';

const partnerCorrelationId = (req: any): string => {
  const header = req.get?.('x-correlation-id');
  return typeof header === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/.test(header) ? header : randomUUID();
};

const partnerCrmForRequest = (req: any, correlationId: string) => createPartnerCrmService({
  database: prisma,
  actorId: req.user.id,
  authorize: (tx, input) => createAuditedPartnerAuthorization(tx, {
    actorId: req.user.id, purpose: 'CRM', channel: 'API',
  }, { correlationId: input.correlationId, reason: input.reason }, input.target).authorize(input.action, input.root),
  notifyTransfer: async (tx, notice) => {
    await publishNotificationEvent(tx, {
      type: notice.kind === 'REQUESTED' ? 'PARTNER_CUSTOMER_TRANSFER_REQUESTED' : 'PARTNER_CUSTOMER_TRANSFER_DECIDED',
      deduplicationKey: `partner-customer-transfer:${notice.transferId}:${notice.kind}`,
      recipientIds: [...new Set([...notice.recipientIds, ...(notice.kind === 'REQUESTED' ? await transferDecisionRecipients(tx, notice.transferId, notice.correlationId) : [])])],
      actorId: notice.actorId,
      workspace: 'crm',
      feature: 'partner-customer-transfer',
      resourceType: 'PARTNER_CUSTOMER_TRANSFER',
      resourceId: notice.transferId,
      referenceId: null,
      actionUrl: `/dashboard/crm/customer-transfers/${encodeURIComponent(notice.transferId)}`,
      payload: { correlationId },
    });
  },
});

const sendPartnerResult = (res: Response, result: Result<unknown>): void => {
  if (result.ok) res.json({ success: true, data: result.value });
  else res.status(result.error.status).json({ success: false, code: result.error.code, error: result.error.message });
};

const partnerCrmEndpoint = (handler: (req: any, res: Response) => Promise<void>) =>
  async (req: any, res: Response, _next: NextFunction): Promise<void> => {
    try { await handler(req, res); }
    catch (error) { if (error instanceof CustomerManagementError) { res.status(error.status).json({ success: false, code: error.code, error: error.message }); return; } res.status(500).json({ success: false, code: 'INTERNAL_ERROR', error: 'Server error' }); }
  };

const isOwnerScopedUser = (req: any) => req?.user?.role && req.user.role !== 'ADMIN';

export const customerScopeForActor = (input: { userId: string; role: string; canAssignOwner: boolean; canViewAll?: boolean }) => {
  if (input.role === 'ADMIN' || input.canViewAll) return {};
  if (input.canAssignOwner) return { partnerOwnerProfileId: null };
  return { partnerOwnerProfileId: null,
    OR: [{ ownerUserId: input.userId }, { ownerUserId: null, createdBy: input.userId }] };
};

export function managedCustomerResponse<T extends Record<string, any>>(customer: T, canManageCustomerCard = false) {
  const keys = ['id', 'firstName', 'lastName', 'companyName', 'customerType', 'activityCategory', 'trustCategory', 'status', 'nationalCode',
    'homeAddress', 'homeNumber', 'workAddress', 'workNumber', 'brandName', 'brandNameDescription', 'industry', 'address', 'city', 'country',
    'projectManagerName', 'projectManagerNumber', 'referrerFirstName', 'referrerLastName', 'referrerPhoneNumber',
    'isBlacklisted', 'isLocked', 'isActive', 'createdAt', 'updatedAt', 'ownerUserId', 'ownerUser',
    'partnerOwnerProfileId', 'primaryContact', 'contacts', 'phoneNumbers', 'projectAddresses'];
  const safeContact = (contact: Record<string, unknown>) => Object.fromEntries(['id', 'firstName', 'lastName', 'position', 'email', 'phone', 'mobile', 'isPrimary', 'isActive'].filter(key => key in contact).map(key => [key, contact[key]]));
  return { ...Object.fromEntries(keys.filter(key => key in customer).map(key => [key, customer[key]])),
    contacts: customer.contacts?.map(safeContact) ?? [],
    ...(customer.primaryContact ? { primaryContact: safeContact(customer.primaryContact) } : {}), managementReadOnly: true, canManageCustomerCard,
    ...(canManageCustomerCard ? { partnerRevision: customer.partnerRevision, cardVersion: customerCardVersion(customer as any) } : {}) };
}

export const ordinaryCrmRelatedVisibility = { OR: [{ customer: { partnerOwnerProfileId: null } },
  { potentialProject: { partnerRevision: null } }] };

export const ordinaryProjectSearch = (search: string) => ({ OR: [
  { title: { contains: search, mode: 'insensitive' as const } },
  { address: { contains: search, mode: 'insensitive' as const } },
  { description: { contains: search, mode: 'insensitive' as const } },
  { customer: { partnerOwnerProfileId: null, OR: [
    { firstName: { contains: search, mode: 'insensitive' as const } },
    { lastName: { contains: search, mode: 'insensitive' as const } },
    { companyName: { contains: search, mode: 'insensitive' as const } },
  ] } },
  { customerTransferSnapshot: { path: ['firstName'], string_contains: search } },
  { customerTransferSnapshot: { path: ['lastName'], string_contains: search } },
  { customerTransferSnapshot: { path: ['companyName'], string_contains: search } },
] });

const buildCustomerScope = async (
  req: any,
  managementDirectory = false,
  knownGrants?: { canViewAll: boolean; canAssignOwner: boolean },
): Promise<Prisma.CrmCustomerWhereInput> => {
  const canViewAll = managementDirectory && (knownGrants?.canViewAll ?? (await customerManagementCapabilities(prisma, req.user.id)).canViewAllCustomers);
  const scope = customerScopeForActor({
    userId: req.user.id, role: managementDirectory && !canViewAll && req.user.role === 'ADMIN' ? 'USER' : req.user.role, canAssignOwner: knownGrants?.canAssignOwner ?? await canAssignCustomerOwner(req),
    canViewAll,
  });
  return managementDirectory ? { ...scope, activeCard: { isNot: null } } : { ...scope, partnerOwnerProfileId: null, activeCard: { isNot: null } };
};

const normalizeDigits = (value: unknown): string => {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  return String(value)
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/\D/g, '');
};

const normalizePhoneNumber = (value: unknown): string => {
  const digits = normalizeDigits(value);
  if (digits.startsWith('0098')) return `0${digits.slice(4)}`;
  if (digits.startsWith('98') && digits.length === 12) return `0${digits.slice(2)}`;
  if (digits.startsWith('9') && digits.length === 10) return `0${digits}`;
  return digits;
};

const normalizeNationalCode = (value: unknown): string => normalizeDigits(value);
const validateOptionalIranianMobileNumber = (value: unknown): string | null => {
  const normalized = normalizePhoneNumber(value);
  if (!normalized) return null;
  return /^09\d{9}$/.test(normalized) ? null : 'Phone number must be 11 digits and start with 09';
};
const validateRequiredIranianMobileNumber = (value: unknown): string | null => {
  const normalized = normalizePhoneNumber(value);
  if (!normalized) return 'Phone number is required';
  return /^09\d{9}$/.test(normalized) ? null : 'Phone number must be 11 digits and start with 09';
};
const normalizeOptionalIranianMobileNumber = (value: unknown): string | null => {
  const normalized = normalizePhoneNumber(value);
  return normalized || null;
};
const normalizeNullableText = (value: unknown): string | null => {
  if (value === null || value === undefined) return null;
  const trimmed = String(value).trim();
  return trimmed || null;
};
const normalizePhoneType = (value: unknown): string => String(value || '').trim().toLowerCase();
const validatePhoneNumbersPayload = (phoneNumbers: unknown): string | null => {
  if (!Array.isArray(phoneNumbers)) return null;
  const invalidPhone = phoneNumbers.find((phone: any) => validateRequiredIranianMobileNumber(phone?.number));
  return invalidPhone ? 'All customer phone numbers must be 11 digits and start with 09' : null;
};

const hasFeaturePermission = async (
  user: any,
  features: string[],
  requiredPermission: 'view' | 'edit' | 'admin',
  database: Prisma.TransactionClient = prisma,
): Promise<boolean> => {
  if (!user) return false;
  for (const feature of features) {
    const workspace = FEATURE_WORKSPACE_MAP[feature as keyof typeof FEATURE_WORKSPACE_MAP];
    if (!workspace) continue;
    const access = await resolveNarrowFeatureAccess(database, {
      userId: user.id,
      role: user.role,
      workspace,
      feature,
      requiredPermission,
    });
    if (access.allowed) return true;
  }
  return false;
};

const canAssignCustomerOwner = async (req: any, database: Prisma.TransactionClient = prisma): Promise<boolean> =>
  hasFeaturePermission(
    req.user,
    [FEATURES.CRM_CUSTOMERS_ASSIGN_OWNER, FEATURES.SALES_CUSTOMERS_ASSIGN_OWNER],
    'edit',
    database
  );

const canManageCrmPipeline = async (req: any): Promise<boolean> => {
  if (!req.user) return false;
  return hasFeaturePermission(req.user, [FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN], 'edit');
};

const parseOptionalDate = (value: unknown): Date | null => {
  if (!value) return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
};

const parseOptionalDecimal = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : null;
};

const parseOptionalInt = (value: unknown): number | null => {
  if (value === null || value === undefined || value === '') return null;
  const numeric = Number(value);
  return Number.isInteger(numeric) ? numeric : null;
};

const fullName = (user: any) => [user?.firstName, user?.lastName].filter(Boolean).join(' ').trim() || user?.username || 'نامشخص';

const projectInclude = {
  customer: {
    select: {
      id: true,
      partnerOwnerProfileId: true,
      firstName: true,
      lastName: true,
      companyName: true,
      phoneNumbers: {
        where: { isActive: true },
        take: 2,
        select: { number: true, isPrimary: true }
      }
    }
  },
  responsibleSeller: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      username: true
    }
  },
  wonSalesContract: {
    select: {
      id: true,
      contractNumber: true,
      status: true
    }
  },
  _count: {
    select: {
      followUpReports: true,
      nextActions: true
    }
  }
} as const;

const followUpInclude = {
  attachments: followUpAttachmentInclude,
  customer: {
    select: {
      id: true,
      partnerOwnerProfileId: true,
      firstName: true,
      lastName: true,
      companyName: true
    }
  },
  potentialProject: {
    select: {
      id: true,
      customerTransferSnapshot: true,
      title: true,
      status: true,
      responsibleSellerId: true
    }
  },
  seller: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      username: true
    }
  },
  nextAction: true
} as const;

const nextActionInclude = {
  customer: {
    select: {
      id: true,
      partnerOwnerProfileId: true,
      firstName: true,
      lastName: true,
      companyName: true
    }
  },
  potentialProject: {
    select: {
      id: true,
      customerTransferSnapshot: true,
      title: true,
      status: true,
      responsibleSellerId: true
    }
  },
  assignedTo: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      username: true
    }
  }
} as const;

export const findOrdinaryCrmNextAction = (database: Pick<PrismaClient, 'crmNextAction'>, actionId: string) =>
  database.crmNextAction.findFirst({ where: { id: actionId, ...ordinaryCrmRelatedVisibility }, include: nextActionInclude });

type OrdinaryProjectReassignmentResult =
  | { ok: true; project: any; nextSeller: { id: string; firstName: string; lastName: string; username: string } }
  | { ok: false; code: 'NOT_FOUND' | 'DESTINATION_NOT_FOUND' | 'FORBIDDEN' | 'CONFLICT' };

type LockedCrmActor = { id: string; role: string; isActive: boolean };

const lockCrmPermissionRows = async (tx: Prisma.TransactionClient, actor: LockedCrmActor, requestedFeatures: Feature[],
  workspace: Workspace = WORKSPACES.CRM) => {
  const features = [...new Set(requestedFeatures)].sort();
  await tx.$queryRaw`SELECT id FROM workspace_permissions
    WHERE "userId" = ${actor.id} AND workspace = ${workspace} FOR UPDATE`;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM feature_permissions
    WHERE "userId" = ${actor.id} AND workspace = ${workspace}
      AND feature IN (${Prisma.join(features)}) ORDER BY feature FOR UPDATE`);
  await tx.$queryRaw`SELECT id FROM role_workspace_permissions
    WHERE role = ${actor.role} AND workspace = ${workspace} FOR UPDATE`;
  await tx.$queryRaw(Prisma.sql`SELECT id FROM role_feature_permissions
    WHERE role = ${actor.role} AND workspace = ${workspace}
      AND feature IN (${Prisma.join(features)}) ORDER BY feature FOR UPDATE`);
};

const hasCurrentWorkspaceEdit = async (tx: Prisma.TransactionClient, actor: LockedCrmActor, workspace: Workspace) => {
  const permission = await resolveWorkspacePermission(tx, actor, workspace);
  return actor.role === 'ADMIN' || permission === 'edit' || permission === 'admin';
};

const lockCurrentCrmAuthority = async (tx: Prisma.TransactionClient, actor: LockedCrmActor,
  features: Feature[]) => {
  if (!actor.isActive) return false;
  await lockCrmPermissionRows(tx, actor, features);
  try {
    for (const feature of features) await resolveEffectiveNarrowAuthority(tx as unknown as PrismaClient, {
      userId: actor.id, workspace: WORKSPACES.CRM, feature, requiredPermission: 'edit' });
    return true;
  } catch { return false; }
};

export const createOrdinaryCrmProject = async (database: PrismaClient, input: {
  actorId: string;
  responsibleSellerId: string;
  data: Omit<Prisma.CrmPotentialProjectUncheckedCreateInput, 'responsibleSellerId' | 'createdBy'>;
}) => database.$transaction(async tx => {
  await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${input.data.customerId} FOR UPDATE`;
  const userIds = [...new Set([input.actorId, input.responsibleSellerId])].sort();
  const users = await tx.$queryRaw<Array<{ id: string; role: string; isActive: boolean }>>(Prisma.sql`
    SELECT id, role::text AS role, "isActive" FROM users
    WHERE id IN (${Prisma.join(userIds)}) ORDER BY id FOR UPDATE`);
  const actor = users.find(user => user.id === input.actorId);
  const destination = users.find(user => user.id === input.responsibleSellerId);
  if (!actor?.isActive || !destination?.isActive) return null;
  if (await tx.partnerProfile.findUnique({ where: { userId: destination.id }, select: { id: true } })) return null;
  const requiredFeatures: Feature[] = [FEATURES.CRM_POTENTIAL_PROJECTS_CREATE];
  if (destination.id !== actor.id && actor.role !== 'ADMIN') {
    requiredFeatures.push(FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN);
  }
  if (!await lockCurrentCrmAuthority(tx, actor, requiredFeatures)) return null;
  const customer = await tx.crmCustomer.findUnique({ where: { id: input.data.customerId }, select: {
    partnerOwnerProfileId: true } });
  if (!customer || customer.partnerOwnerProfileId) return null;
  const created = await tx.crmPotentialProject.create({ data: { ...input.data,
    responsibleSellerId: input.responsibleSellerId, createdBy: input.actorId }, include: projectInclude });
  await tx.crmTimelineEvent.create({ data: { customerId: created.customerId, potentialProjectId: created.id,
    actorId: input.actorId, eventType: 'created', title: 'ایجاد پروژه احتمالی', description: created.title } });
  return created;
});

export const reassignOrdinaryCrmProject = async (database: PrismaClient, input: {
  projectId: string;
  nextSellerId: string;
  actorId: string;
  reason: string;
}): Promise<OrdinaryProjectReassignmentResult> => {
  const candidate = await database.crmPotentialProject.findUnique({ where: { id: input.projectId },
    select: { customerId: true } });
  if (!candidate) return { ok: false, code: 'NOT_FOUND' };
  return database.$transaction(async tx => {
  await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${candidate.customerId} FOR UPDATE`;
  const [project] = await tx.$queryRaw<Array<{ id: string; customerId: string;
    responsibleSellerId: string; partnerRevision: number | null }>>`
    SELECT id, "customerId", "responsibleSellerId", "partnerRevision"
    FROM crm_potential_projects WHERE id = ${input.projectId} FOR UPDATE`;
  if (!project || project.customerId !== candidate.customerId || project.partnerRevision !== null) {
    return { ok: false, code: 'NOT_FOUND' };
  }

  const userIds = [...new Set([input.actorId, input.nextSellerId, project.responsibleSellerId])].sort();
  const users = await tx.$queryRaw<Array<{ id: string; role: string; isActive: boolean;
    firstName: string; lastName: string; username: string }>>(Prisma.sql`
      SELECT id, role::text AS role, "isActive", "firstName", "lastName", username
      FROM users WHERE id IN (${Prisma.join(userIds)}) ORDER BY id FOR UPDATE`);
  const actor = users.find(user => user.id === input.actorId);
  const nextSeller = users.find(user => user.id === input.nextSellerId);
  if (!nextSeller?.isActive) return { ok: false, code: 'DESTINATION_NOT_FOUND' };
  if (!actor?.isActive) return { ok: false, code: 'FORBIDDEN' };
  const destinationProfile = await tx.partnerProfile.findUnique({ where: { userId: nextSeller.id }, select: { id: true } });
  if (destinationProfile) return { ok: false, code: 'DESTINATION_NOT_FOUND' };
  if (!await lockCurrentCrmAuthority(tx, actor, [FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN])) {
    return { ok: false, code: 'FORBIDDEN' };
  }

  await tx.$executeRaw`SELECT set_config('sabalan.partner_crm_legacy_reassignment', ${JSON.stringify({
    projectId: project.id, previousSellerId: project.responsibleSellerId, nextSellerId: nextSeller.id,
    actorId: actor.id, reason: input.reason,
  })}, true)`;
  const changed = await tx.crmPotentialProject.updateMany({ where: { id: project.id, partnerRevision: null,
    responsibleSellerId: project.responsibleSellerId }, data: { responsibleSellerId: nextSeller.id } });
  if (changed.count !== 1) return { ok: false, code: 'CONFLICT' };
  const updated = await tx.crmPotentialProject.findUniqueOrThrow({ where: { id: project.id }, include: projectInclude });
  const previousSeller = users.find(user => user.id === project.responsibleSellerId);
  await tx.crmTimelineEvent.create({ data: {
    customerId: updated.customerId,
    potentialProjectId: updated.id,
    actorId: actor.id,
    eventType: 'reassigned',
    title: 'تغییر فروشنده مسئول پروژه احتمالی',
    description: `از ${fullName(previousSeller)} به ${fullName(nextSeller)} - ${input.reason}`,
    metadata: { previousSellerId: project.responsibleSellerId, nextSellerId: nextSeller.id, reason: input.reason },
  } });
  return { ok: true, project: updated, nextSeller };
  });
};

export const ordinaryCrmResponse = (record: any) => {
  const { customerTransferSnapshot, customer, potentialProject, ...rest } = record;
  const nestedSnapshot = potentialProject?.customerTransferSnapshot;
  const safeProject = potentialProject ? (({ customerTransferSnapshot: _snapshot, ...project }: any) => project)(potentialProject) : potentialProject;
  if (!customer?.partnerOwnerProfileId) {
    const safeCustomer = customer ? (({ partnerOwnerProfileId: _owner, ...value }: any) => value)(customer) : customer;
    return { ...rest, ...(safeProject ? { potentialProject: safeProject } : {}), ...(safeCustomer ? { customer: safeCustomer } : {}) };
  }
  const snapshot = customerTransferSnapshot ?? nestedSnapshot;
  const safeSnapshot = snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot) &&
      snapshot.schemaVersion === 1 && typeof snapshot.firstName === 'string' && typeof snapshot.lastName === 'string'
    ? { id: null, firstName: snapshot.firstName, lastName: snapshot.lastName,
      companyName: typeof snapshot.companyName === 'string' ? snapshot.companyName : null,
      phoneNumbers: Array.isArray(snapshot.phoneNumbers) ? snapshot.phoneNumbers.flatMap((phone: unknown) =>
        phone && typeof phone === 'object' && typeof (phone as { number?: unknown }).number === 'string' &&
          typeof (phone as { isPrimary?: unknown }).isPrimary === 'boolean'
          ? [{ number: (phone as { number: string }).number, isPrimary: (phone as { isPrimary: boolean }).isPrimary }] : []) : [] }
    : null;
  return { ...rest, ...(safeProject ? { potentialProject: safeProject } : {}), customer: safeSnapshot,
    customerTransferred: true };
};

const ensureProjectAccessOrDeny = async (
  req: any,
  res: Response,
  projectId: string,
  options: { allowSummaryOnly?: boolean } = {}
) => {
  const project = await prisma.crmPotentialProject.findFirst({
    where: { id: projectId, partnerRevision: null },
    include: projectInclude
  });

  if (!project) {
    res.status(404).json({ success: false, error: 'پروژه احتمالی پیدا نشد.' });
    return null;
  }

  if (req.user?.role === 'ADMIN' || project.responsibleSellerId === req.user?.id || (await canManageCrmPipeline(req))) {
    return project;
  }

  if (options.allowSummaryOnly) return project;

  res.status(403).json({
    success: false,
    error: 'جزئیات این پروژه احتمالی فقط برای فروشنده مسئول، مدیر CRM یا مدیر سیستم قابل مشاهده است.'
  });
  return null;
};

const customerSuggestionSelect = {
  id: true,
  firstName: true,
  lastName: true,
  companyName: true,
  customerType: true,
  status: true,
  nationalCode: true,
  ownerUserId: true,
  ownerUser: {
    select: {
      id: true,
      firstName: true,
      lastName: true,
      username: true
    }
  },
  phoneNumbers: {
    where: { isActive: true },
    select: {
      id: true,
      number: true,
      type: true,
      isPrimary: true,
      isActive: true
    }
  },
  projectAddresses: {
    where: { isActive: true },
    select: {
      id: true,
      customerId: true,
      address: true,
      city: true,
      projectName: true,
      projectType: true,
      projectManagerName: true,
      projectManagerNumber: true,
      marketerFirstName: true,
      marketerLastName: true,
      marketerPhoneNumber: true,
      isActive: true
    }
  },
  _count: {
    select: {
      potentialProjects: true
    }
  }
} as const;

const customerOwnershipSelect = { id: true, ownerUserId: true, partnerOwnerProfileId: true } as const;

const ensureOwnershipOrDeny = async (
  req: any,
  res: Response,
  customer: Prisma.CrmCustomerGetPayload<{ select: typeof customerOwnershipSelect }> | null,
  context: string,
  database: Prisma.TransactionClient = prisma
) => {
  if (!customer) {
    res.status(404).json({
      success: false,
      error: 'Customer not found'
    });
    return false;
  }

  if (customer.partnerOwnerProfileId) {
    res.status(403).json({ success: false, error: 'تغییر مشتری همکار باید از مسیر مجاز مدیریت کارت انجام شود.' });
    return false;
  }

  if (
    isOwnerScopedUser(req) &&
    customer.ownerUserId !== req.user.id &&
    !(await canAssignCustomerOwner(req, database))
  ) {
    console.warn('[crm-customer-owner-deny]', {
      userId: req.user?.id,
      role: req.user?.role,
      customerId: customer.id,
      context
    });
    res.status(403).json({
      success: false,
      error: 'Access denied: customer does not belong to current sales user'
    });
    return false;
  }

  return true;
};

const normalizedCustomerPhones = (phones?: Array<{ number?: unknown }>): string[] => Array.from(new Set(
  (Array.isArray(phones) ? phones : []).map(phone => normalizePhoneNumber(phone?.number)).filter(Boolean),
)).sort();

const lockCustomerPhones = async (tx: Prisma.TransactionClient, phones?: Array<{ number?: unknown }>) => {
  for (const phone of normalizedCustomerPhones(phones)) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${'crm-customer-phone:' + phone}, 0))`;
  }
};

const findDuplicateCustomers = async (params: {
  nationalCode?: unknown;
  phoneNumbers?: Array<{ number?: unknown }>;
  scope?: Prisma.CrmCustomerWhereInput;
}, database: Pick<Prisma.TransactionClient, 'crmCustomer'> = prisma) => {
  const normalizedNationalCode = normalizeNationalCode(params.nationalCode);
  const normalizedPhones = normalizedCustomerPhones(params.phoneNumbers);

  if (!normalizedNationalCode && normalizedPhones.length === 0) {
    return [];
  }

  const candidates = await database.crmCustomer.findMany({
    where: { AND: [
      params.scope || {},
      { isActive: true },
      { OR: [
          normalizedNationalCode ? { nationalCode: { not: null } } : undefined,
          normalizedPhones.length > 0 ? { phoneNumbers: { some: { isActive: true } } } : undefined
        ].filter(Boolean) as any },
    ] },
    select: { ...customerSuggestionSelect, isProspectiveContact: true },
  });

  return candidates.filter((customer) => {
    const nationalCodeMatches =
      !!normalizedNationalCode && normalizeNationalCode(customer.nationalCode) === normalizedNationalCode;
    const phoneMatches = customer.phoneNumbers.some((phone) =>
      normalizedPhones.includes(normalizePhoneNumber(phone.number))
    );
    return nationalCodeMatches || phoneMatches;
  });
};

type DuplicateCustomerMatches = Awaited<ReturnType<typeof findDuplicateCustomers>>;
type DuplicateCustomerSummary = Pick<DuplicateCustomerMatches[number], 'id' | 'firstName' | 'lastName' | 'companyName'>;

const duplicateCustomerSummary = ({ id, firstName, lastName, companyName }: DuplicateCustomerSummary): DuplicateCustomerSummary =>
  ({ id, firstName, lastName, companyName });

const visibleDuplicateIds = async (
  database: Pick<Prisma.TransactionClient, 'crmCustomer'>,
  scope: Prisma.CrmCustomerWhereInput,
  duplicates: DuplicateCustomerMatches,
) => {
  const rows = await database.crmCustomer.findMany({
    where: { AND: [scope, { id: { in: duplicates.map(match => match.id) } }] },
    select: { id: true },
  });
  return new Set(rows.map(match => match.id));
};

const duplicateCheckMatch = ({ isProspectiveContact, ...match }: DuplicateCustomerMatches[number]) =>
  isProspectiveContact ? duplicateCustomerSummary(match) : match;

class DuplicateCustomerError extends Error {
  constructor(readonly matches: DuplicateCustomerMatches) {
    super('Customer already exists with this phone number or national code');
  }
}

const sendDuplicateCustomer = (res: Response, error: DuplicateCustomerError): void => {
  res.status(409).json({
    success: false, code: 'DUPLICATE_CUSTOMER', error: error.message,
    data: { matches: error.matches.map(duplicateCheckMatch) },
  });
};

router.post(
  '/customers/duplicate-check',
  protect,
  requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.SALES_CUSTOMERS_VIEW], FEATURE_PERMISSIONS.VIEW),
  async (req: any, res: Response): Promise<void> => {
    try {
      const duplicateCustomers = await findDuplicateCustomers({
        nationalCode: req.body?.nationalCode,
        phoneNumbers: req.body?.phoneNumbers,
        scope: await buildCustomerScope(req),
      });

      res.json({
        success: true,
        data: {
          hasDuplicate: duplicateCustomers.length > 0,
          matches: duplicateCustomers.map(duplicateCheckMatch)
        }
      });
    } catch (error) {
      console.error('Duplicate customer check error:', error);
      res.status(500).json({
        success: false,
        error: 'Server error'
      });
    }
  }
);

// ==================== CRM CUSTOMERS ====================

// @desc    Get assignable CRM customer owners
// @route   GET /api/crm/customer-owners
// @access  Private/CRM or Sales Customer Owner Assignment
router.get('/customer-owners', protect, async (req: any, res: Response): Promise<void> => {
  try {
    if (!(await canAssignCustomerOwner(req))) {
      res.status(403).json({
        success: false,
        error: 'Access denied: customer owner assignment permission is required'
      });
      return;
    }

    const users = await prisma.user.findMany({
      where: {
        isActive: true
      },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        username: true,
        role: true,
        department: {
          select: {
            id: true,
            name: true,
            namePersian: true
          }
        }
      },
      orderBy: [
        { firstName: 'asc' },
        { lastName: 'asc' }
      ]
    });

    res.json({
      success: true,
      data: users
    });
  } catch (error) {
    console.error('Get CRM customer owners error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

router.get('/sellers', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.CRM_POTENTIAL_PROJECTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response): Promise<void> => {
  try {
    const users = await prisma.user.findMany({
      where: { isActive: true },
      select: {
        id: true,
        firstName: true,
        lastName: true,
        username: true,
        role: true,
        department: {
          select: { id: true, name: true, namePersian: true }
        }
      },
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }]
    });

    res.json({ success: true, data: users });
  } catch (error) {
    console.error('Get CRM sellers error:', error);
    res.status(500).json({ success: false, error: 'خطا در دریافت فهرست فروشنده‌ها' });
  }
});

// @desc    Get all CRM customers
// @route   GET /api/crm/customers
// @access  Private/CRM or Sales Customer View Access
// Partner CRM is deliberately separate from ordinary CRM projections. Every
// request is decoded by the deep service and authorized again inside the same
// database transaction; route/UI visibility is never permission evidence.
router.get('/partner/customers', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).listCustomers({ correlationId,
    ...(typeof req.query.cursor === 'string' ? { cursor: req.query.cursor } : {}),
    ...(typeof req.query.query === 'string' ? { query: req.query.query } : {}), ...(limit === undefined ? {} : { limit }) }));
}));

router.get('/partner/customers/:id', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).readCustomer({ customerId: req.params.id, correlationId }));
}));

router.post('/partner/customers', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).createCustomer({ ...req.body, correlationId }));
}));

router.post('/partner/contract-customers', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).createContractCustomer({
    ...req.body, correlationId,
  }));
}));

router.post('/partner/contract-customers/:id/projects', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).createContractProject({
    ...req.body, customerId: req.params.id, correlationId,
  }));
}));

router.get('/partner/customers/:id/full-card', protect, partnerCrmEndpoint(async (req: any, res: Response) => {
  if (!await prisma.partnerProfile.findUnique({ where: { userId: req.user.id }, select: { id: true } })) { res.status(403).json({ success: false, error: 'این مسیر مخصوص فروشنده همکار است.' }); return; }
  const data = await prisma.$transaction(tx => readPartnerCustomerCrm(tx, req.user.id, req.params.id), { timeout: 30000 });
  res.json({ success: true, data });
}));

const buyerItemsEndpoint = (partnerPortal: boolean) => partnerCrmEndpoint(async (req, res) => {
  const scope = partnerPortal ? {} : await buildCustomerScope(req, true);
  const canReadManagedCard = !partnerPortal && (req.user.role === 'ADMIN' || await canAssignCustomerOwner(req));
  const correlationId = partnerCorrelationId(req);
  const data = await prisma.$transaction(async tx => {
    const customer = await tx.crmCustomer.findFirst({ where: { AND: [scope, { id: req.params.id, cardDeletedAt: null }] },
      select: { id: true, firstName: true, lastName: true, companyName: true, ownerUserId: true, partnerOwnerProfileId: true } });
    if (!customer || (partnerPortal && !customer.partnerOwnerProfileId)) {
      throw new CustomerManagementError(404, 'CUSTOMER_NOT_FOUND', 'مشتری یافت نشد.');
    }
    const actor = await tx.user.findUniqueOrThrow({ where: { id: req.user.id },
      select: { id: true, role: true, departmentId: true, partnerProfile: { select: { id: true } } } });
    if (partnerPortal && !actor.partnerProfile) {
      throw new CustomerManagementError(403, 'CRM_CONTRACTS_FORBIDDEN', 'این مسیر مخصوص فروشنده همکار است.');
    }
    if (customer.partnerOwnerProfileId) {
      await authorizePartnerCrmContractsRead(tx, actor.id, customer.id);
    } else if (!canReadManagedCard && customer.ownerUserId !== actor.id) {
      throw new CustomerManagementError(403, 'CRM_CONTRACTS_FORBIDDEN', 'مجوز مشاهده قراردادهای این مشتری فعال نیست.');
    }
    const effective = await getEffectiveUserAccess(tx, { userId: actor.id, userRole: actor.role });
    const viewLevels = ['view', 'edit', 'admin'];
    const canReadSales = effective.workspaces.some(grant => grant.workspace === WORKSPACES.SALES && viewLevels.includes(grant.permission))
      && effective.features.some(grant => grant.feature === FEATURES.SALES_CONTRACTS_VIEW && viewLevels.includes(grant.permission));
    if (!canReadSales && !actor.partnerProfile) {
      throw new CustomerManagementError(403, 'CRM_CONTRACTS_FORBIDDEN', 'مجوز مشاهده قراردادهای فروش فعال نیست.');
    }
    const rows = await readCustomerBuyerItems(tx, { customerId: customer.id, actor, correlationId,
      includeOrdinary: !partnerPortal && canReadSales && (!actor.partnerProfile || actor.role === 'ADMIN') });
    if (customer.partnerOwnerProfileId) await authorizePartnerCrmContractsRead(tx, actor.id, customer.id);
    return { customerName: [customer.firstName, customer.lastName].filter(Boolean).join(' ') || customer.companyName, rows };
  }, { timeout: 30000 });
  res.setHeader('Cache-Control', 'private, no-store');
  res.json({ success: true, data });
});

router.get('/partner/customers/:id/buyer-items', protect, buyerItemsEndpoint(true));
router.put('/partner/customers/:id/full-card', protect, partnerCrmEndpoint(async (req: any, res: Response) => {
  await updateAdminPartnerCustomerCard(prisma, req.user.id, req.params.id, 'EDIT', req.body, 'owner');
  res.json({ success: true });
}));
router.put('/partner/customers/:id', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).updateCustomer({ ...req.body,
    customerId: req.params.id, correlationId }));
}));

router.post('/partner/customers/:id/projects', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).createProject({ ...req.body,
    customerId: req.params.id, correlationId }));
}));

router.put('/partner/customers/:id/projects/:projectId', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).updateProject({ ...req.body,
    customerId: req.params.id, projectId: req.params.projectId, correlationId }));
}));

router.post('/partner/customers/:id/follow-ups', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).createFollowUp({ ...req.body,
    customerId: req.params.id, correlationId }));
}));

router.put('/partner/customers/:id/next-actions/:actionId/complete', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).completeNextAction({ ...req.body,
    customerId: req.params.id, actionId: req.params.actionId, correlationId }));
}));

router.post('/partner/customer-duplicates/search', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).findDuplicate({ ...req.body, correlationId }));
}));

router.post('/partner/customer-transfers', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).requestTransfer({ ...req.body, correlationId }));
}));

router.get('/partner/customer-transfers/mine', protect, partnerCrmEndpoint(async (req: any, res: Response) => {
  const actor = await prisma.user.findUnique({ where: { id: req.user.id }, select: { isActive: true, partnerProfile: { select: { id: true } } } });
  if (!actor?.isActive || !actor.partnerProfile) { res.status(403).json({ success: false }); return; }
  const items = await prisma.partnerCustomerTransfer.findMany({ where: { toProfileId: actor.partnerProfile.id, ...(typeof req.query.cursor === 'string' ? { id: { lt: req.query.cursor } } : {}) }, orderBy: { id: 'desc' },
    take: 51, select: { id: true, status: true, requestReason: true, requestedAt: true, decisionReason: true, match: { select: { snapshot: true } } } });
  res.json({ success: true, data: { items: items.slice(0, 50).map(({ match, ...item }) => ({ ...item, match: match.snapshot })), ...(items.length > 50 ? { nextCursor: items[49].id } : {}) } });
}));

router.get('/partner/customer-transfers/:id/status', protect, partnerCrmEndpoint(async (req: any, res: Response) => {
  if (!await canReadTransferNotice(prisma, req.user.id, req.params.id)) { res.status(404).json({ success: false }); return; }
  const transfer = await prisma.partnerCustomerTransfer.findUnique({ where: { id: req.params.id }, select: { status: true, requestReason: true, decisionReason: true, requestedAt: true, match: { select: { snapshot: true } } } });
  res.json({ success: true, data: transfer });
}));

router.get('/partner/customer-transfers/direct/options/:customerId', protect, partnerCrmEndpoint(async (req: any, res: Response) => {
  const correlationId = partnerCorrelationId(req);
  const result = await prisma.$transaction(async tx => {
    const access = await createAuditedPartnerAuthorization(tx, { actorId: req.user.id, purpose: 'CRM', channel: 'API' },
      { correlationId, reason: 'Direct transfer availability; execution requires an explicit actor reason.' }, { directTransferProfileId: 'availability' })
      .authorize('CUSTOMER_TRANSFER_DECIDE', { kind: 'CUSTOMER', id: req.params.customerId });
    if (!access.ok || access.value.persona !== 'INTERNAL') return { ok: false as const, error: access.ok ? { code: 'FORBIDDEN', status: 403, message: 'Forbidden' } : access.error };
    const customer = await tx.crmCustomer.findUnique({ where: { id: req.params.customerId }, select: { ownerUserId: true, partnerOwnerProfileId: true } });
    const profiles = await tx.partnerProfile.findMany({ where: { state: 'ACTIVE', user: { isActive: true }, ...(customer?.partnerOwnerProfileId ? { id: { not: customer.partnerOwnerProfileId } } : {}) },
      select: { id: true, user: { select: { firstName: true, lastName: true } } }, orderBy: { id: 'asc' } });
    const unfinished = await tx.partnerSaleCase.findMany({ where: { customerId: req.params.customerId, state: { in: ['DRAFT', 'AWAITING_CUSTOMER_CONFIRMATION', 'CUSTOMER_APPROVED'] } }, select: { id: true } });
    const pendingTransfer = await tx.partnerCustomerTransfer.findFirst({ where: { customerId: req.params.customerId, status: 'PENDING' }, select: { toProfileId: true } });
    return { ok: true as const, value: { blockers: unfinished.map(item => ({ label: 'پرونده ناتمام باید تعیین تکلیف شود.', href: `/dashboard/sales/partner-cases?caseId=${item.id}` })), pendingProfileId: pendingTransfer?.toProfileId, expectedOwnerUserId: customer?.ownerUserId, profiles: profiles.map(profile => ({ id: profile.id, label: `${profile.user.firstName} ${profile.user.lastName}`.trim() })) } };
  });
  sendPartnerResult(res, result as Result<unknown>);
}));

router.post('/partner/customer-transfers/direct', protect, partnerCrmEndpoint(async (req: any, res: Response) => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).directTransfer({ ...req.body, correlationId }));
}));

router.post('/partner/customer-transfers/:id/cancel', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).cancelTransfer({ ...req.body,
    transferId: req.params.id, correlationId }));
}));

router.post('/partner/customer-transfers/:id/decision', protect, partnerCrmEndpoint(async (req: any, res: Response): Promise<void> => {
  const correlationId = partnerCorrelationId(req);
  sendPartnerResult(res, await partnerCrmForRequest(req, correlationId).decideTransfer({ ...req.body,
    transferId: req.params.id, correlationId }));
}));

const customerDirectoryFeatures = [FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.CRM_CUSTOMERS_VIEW_ALL, FEATURES.SALES_CUSTOMERS_VIEW];
const customerDirectoryAccess = requireAnyFeatureAccess(customerDirectoryFeatures, FEATURE_PERMISSIONS.VIEW);
const ordinaryCustomerDirectoryReadScope = async (req: any): Promise<Prisma.CrmCustomerWhereInput | null> => {
  const permission = await resolveAnyFeaturePermission(prisma, req.user, customerDirectoryFeatures, FEATURE_PERMISSIONS.VIEW);
  if (permission === null) return null;
  return { ...await buildCustomerScope(req, true), partnerOwnerProfileId: null };
};
const customerPageSize = (value: unknown, fallback: number, maximum: number) =>
  Math.max(1, Math.min(maximum, Number.parseInt(String(value), 10) || fallback));

const customerSearchFilter = (search: unknown, includeProjects = false): Prisma.CrmCustomerWhereInput => ({
  AND: normalizePersianSearchTokens(typeof search === 'string' ? search.slice(0, 150) : '', {
    preserveDigits: includeProjects,
  })
    .slice(0, 8)
    .map(token => {
      // Prisma uses LIKE patterns for contains. Match typed percent and underscore literally.
      const literalContains = (variant: string) => ({
        contains: variant.replace(/[\%_]/g, '\\$&'),
        mode: 'insensitive' as const,
      });
      const variants = expandPersianSearchTokenVariants(token).map(literalContains);
      const OR: Prisma.CrmCustomerWhereInput[] = variants.flatMap(contains => [
        { firstName: contains }, { lastName: contains }, { companyName: contains },
        { nationalCode: contains }, { projectManagerName: contains }, { homeNumber: contains },
        { workNumber: contains }, { brandName: contains },
        { primaryContact: { firstName: contains } }, { primaryContact: { lastName: contains } },
        { phoneNumbers: { some: { number: contains } } },
      ]);
      if (includeProjects) {
        const projectVariants = expandPersianSearchTokenVariants(token, { includeDigitVariants: true }).map(literalContains);
        OR.push({ projectAddresses: { some: {
          isActive: true,
          OR: projectVariants.flatMap(contains => [{ projectName: contains }, { address: contains }]),
        } } });
      }
      return { OR };
    }),
});

const customerOwnerSelect = { id: true, firstName: true, lastName: true, username: true } as const;
const customerDisplayPhone = {
  where: { isActive: true }, take: 1,
  orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }, { id: 'asc' }],
  select: { number: true, isPrimary: true },
} satisfies Prisma.CrmCustomer$phoneNumbersArgs;
const customerOptionSelect = {
  id: true, firstName: true, lastName: true, companyName: true, customerType: true, status: true,
  trustCategory: true, isBlacklisted: true, isLocked: true, ownerUserId: true,
  ownerUser: { select: customerOwnerSelect }, phoneNumbers: customerDisplayPhone,
} satisfies Prisma.CrmCustomerSelect;
const customerDirectorySelect = {
  ...customerOptionSelect, activityCategory: true, nationalCode: true, projectManagerName: true,
  brandName: true, partnerOwnerProfileId: true,
  primaryContact: { select: { firstName: true, lastName: true, email: true } },
  _count: { select: { projectAddresses: { where: { isActive: true } } } },
} satisfies Prisma.CrmCustomerSelect;
const customerDirectoryOrder: Prisma.CrmCustomerOrderByWithRelationInput[] = [{ createdAt: 'desc' }, { id: 'desc' }];

const readyProjectForContract = async (db: Prisma.TransactionClient, req: any, customerId: string) => {
  const projectId = typeof req.query.potentialProjectId === 'string' ? req.query.potentialProjectId : undefined;
  if (!projectId || !await hasCurrentWorkspaceEdit(db, req.user, WORKSPACES.SALES)
    || !await resolveAnyFeaturePermission(db, req.user, [FEATURES.SALES_CONTRACTS_CREATE], FEATURE_PERMISSIONS.EDIT)) return false;
  return Boolean(await db.crmPotentialProject.findFirst({
    where: { id: projectId, customerId, responsibleSellerId: req.user.id, partnerRevision: null,
      status: 'آماده قرارداد', wonSalesContractId: null },
    select: { id: true },
  }));
};

router.get('/customer-options', protect, customerDirectoryAccess, async (req: any, res: Response): Promise<void> => {
  try {
    const directoryScope = await buildCustomerScope(req, true);
    const firstSaleSelection = req.query.purpose === 'first-sale';
    const id = typeof req.query.id === 'string' ? req.query.id : undefined;
    if (req.query.purpose === 'follow-up') {
      const contacts = await prisma.crmCustomer.findMany({
        where: { AND: [
          { partnerOwnerProfileId: null, activeCard: { isNot: null } },
          { OR: [directoryScope, { potentialProjects: { some: { responsibleSellerId: req.user.id, partnerRevision: null } } }] },
          id === undefined ? customerSearchFilter(req.query.search) : { id },
        ] },
        select: { id: true, firstName: true, lastName: true, companyName: true, phoneNumbers: customerDisplayPhone },
        orderBy: customerDirectoryOrder, take: id === undefined ? customerPageSize(req.query.limit, 20, 30) : 1,
      });
      res.json({ success: true, data: contacts.map(({ phoneNumbers, ...contact }) => ({
        ...contact, phone: phoneNumbers[0]?.number ?? null,
      })) });
      return;
    }
    const projectHandoff = id && (firstSaleSelection || req.query.purpose === 'contract')
      && await readyProjectForContract(prisma, req, id);
    const scope = projectHandoff ? { partnerOwnerProfileId: null, activeCard: { isNot: null } }
      : firstSaleSelection ? { ...directoryScope, partnerOwnerProfileId: null }
        : directoryScope;
    const customerType = typeof req.query.customerType === 'string' ? req.query.customerType : undefined;
    const contractCustomerProfile = req.query.purpose === 'contract' ? contractCustomerProfileReadyWhere : {};
    const where: Prisma.CrmCustomerWhereInput = {
      AND: [scope, id === undefined ? customerSearchFilter(req.query.search) : { id }, { customerType }, contractCustomerProfile],
    };
    const customers = await prisma.crmCustomer.findMany({
      where, select: { ...customerOptionSelect, ...contractCustomerProfileSelect }, orderBy: customerDirectoryOrder,
      take: id === undefined ? customerPageSize(req.query.limit, 20, 30) : 1,
    });
    res.json({
      success: true,
      data: customers.map(({ phoneNumbers, isProspectiveContact, activityCategory, ...customer }) => ({
        ...customer, phone: phoneNumbers[0]?.number ?? null,
        ...(firstSaleSelection && { profileReady: isContractCustomerProfileReady({ ...customer, isProspectiveContact, activityCategory }) }),
      })),
    });
  } catch (error) {
    console.error('Get CRM customer options error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

const firstSaleCustomerAccess = [protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.SALES_CONTRACTS_CREATE, FEATURE_PERMISSIONS.EDIT),
  customerDirectoryAccess, ordinaryCustomerCreationGuard(prisma)];

const firstSaleCustomerSelect = (db: Prisma.TransactionClient) => ({
  ...contractCustomerProfileSelect, ...crmRelationshipSelect(db),
  ...customerOwnershipSelect, customerType: true, companyName: true, nationalCode: true, phoneNumbers: customerDisplayPhone,
} satisfies Prisma.CrmCustomerSelect);

const firstSaleCustomerResponse = (customer: Prisma.CrmCustomerGetPayload<{ select: ReturnType<typeof firstSaleCustomerSelect> }>) => ({
  id: customer.id,
  name: `${customer.firstName} ${customer.lastName}`.trim(),
  firstName: customer.firstName,
  lastName: customer.lastName,
  customerType: customer.customerType,
  activityCategory: customer.activityCategory,
  companyName: customer.companyName,
  nationalCode: customer.nationalCode,
  phone: customer.phoneNumbers[0]?.number ?? null,
  relationshipStage: effectiveCrmRelationshipStage(customer),
  profileReady: isContractCustomerProfileReady(customer),
});

router.get('/first-sale-customers/:id', ...firstSaleCustomerAccess, async (req: any, res: Response, next: NextFunction) => {
  try {
    const projectHandoff = await readyProjectForContract(prisma, req, req.params.id);
    const scope = projectHandoff ? { activeCard: { isNot: null } } : await buildCustomerScope(req, true);
    const customer = await prisma.crmCustomer.findFirst({
      where: { AND: [scope, { id: req.params.id, partnerOwnerProfileId: null }] }, select: firstSaleCustomerSelect(prisma),
    });
    if (!customer) { res.status(404).json({ success: false, error: 'مخاطب در دسترس نیست.' }); return; }
    res.json({ success: true, data: firstSaleCustomerResponse(customer) });
  } catch (error) { next(error); }
});

router.put('/first-sale-customers/:id', ...firstSaleCustomerAccess, async (req: any, res: Response, next: NextFunction) => {
  try {
    const { firstName, lastName, customerType, activityCategory } = req.body ?? {};
    const category = customerActivityCategorySchema.safeParse(activityCategory);
    if (typeof firstName !== 'string' || !firstName.trim() || typeof lastName !== 'string' || !lastName.trim()
      || !['Individual', 'Company', 'Government'].includes(customerType) || !category.success) {
      res.status(400).json({ success: false, error: 'اطلاعات الزامی مشتری را تکمیل کنید.' });
      return;
    }
    const data = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${req.params.id} FOR UPDATE`;
      if (typeof req.query.potentialProjectId === 'string') {
        await tx.$queryRaw`SELECT id FROM crm_potential_projects WHERE id = ${req.query.potentialProjectId} FOR UPDATE`;
      }
      await assertOrdinaryCustomerCreator(tx, req.user.id);
      const actor = await tx.user.findUnique({ where: { id: req.user.id }, select: { id: true, role: true, isActive: true } });
      if (!actor?.isActive) {
        res.status(403).json({ success: false, error: 'مجوز تکمیل اطلاعات مخاطب وجود ندارد.' });
        return;
      }
      const currentUser = { ...req.user, ...actor };
      await lockCrmPermissionRows(tx, actor, [FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.CRM_CUSTOMERS_VIEW_ALL,
        FEATURES.CRM_CUSTOMERS_ASSIGN_OWNER]);
      await lockCrmPermissionRows(tx, actor, [FEATURES.SALES_CONTRACTS_CREATE, FEATURES.SALES_CUSTOMERS_VIEW,
        FEATURES.SALES_CUSTOMERS_ASSIGN_OWNER], WORKSPACES.SALES);
      if (!await hasCurrentWorkspaceEdit(tx, actor, WORKSPACES.SALES)
        || !await resolveAnyFeaturePermission(tx, currentUser, [FEATURES.SALES_CONTRACTS_CREATE], FEATURE_PERMISSIONS.EDIT)
        || !await resolveAnyFeaturePermission(tx, currentUser, customerDirectoryFeatures, FEATURE_PERMISSIONS.VIEW)) {
        res.status(403).json({ success: false, error: 'مجوز تکمیل اطلاعات مخاطب وجود ندارد.' });
        return;
      }
      const [capabilities, canAssignOwner] = await Promise.all([
        customerManagementCapabilities(tx, actor.id), canAssignCustomerOwner({ user: currentUser }, tx),
      ]);
      const projectHandoff = await readyProjectForContract(tx, { user: currentUser, query: req.query }, req.params.id);
      const scope = projectHandoff ? {} : customerScopeForActor({ userId: actor.id, canAssignOwner,
        role: !capabilities.canViewAllCustomers && actor.role === 'ADMIN' ? 'USER' : actor.role,
        canViewAll: capabilities.canViewAllCustomers });
      const customer = await tx.crmCustomer.findFirst({
        where: { ...scope, id: req.params.id, partnerOwnerProfileId: null, activeCard: { isNot: null } },
        select: firstSaleCustomerSelect(tx),
      });
      if (!customer) {
        res.status(404).json({ success: false, error: 'مخاطب در دسترس نیست.' });
        return;
      }
      if (!projectHandoff && !await ensureOwnershipOrDeny({ user: currentUser }, res, customer, 'first_sale_profile', tx)) return;
      if (isContractCustomerProfileReady(customer)) return firstSaleCustomerResponse(customer);

      const updated = await tx.crmCustomer.update({
        where: { id: customer.id },
        data: { firstName: firstName.trim(), lastName: lastName.trim(), customerType, activityCategory: category.data,
          updatedBy: req.user.id },
        select: firstSaleCustomerSelect(tx),
      });
      await recordCustomerActivityCategory(tx, customer.id, req.user.id, customer.activityCategory, category.data);
      return firstSaleCustomerResponse(updated);
    });
    if (data) res.json({ success: true, data });
  } catch (error) {
    if (error instanceof PartnerCustomerRouteRequiredError) {
      res.status(409).json({ success: false, code: error.code, error: error.message }); return;
    }
    next(error);
  }
});

router.get('/customers', protect, customerDirectoryAccess, async (req: any, res: Response) => {
  try {
    const page = customerPageSize(req.query.page, 1, 21474836);
    const limit = customerPageSize(req.query.limit, 10, 100);
    const skip = (page - 1) * limit;
    const search = req.query.search;
    const status = req.query.status as string;
    const customerType = req.query.customerType as string;

    // Build where clause
    const [capabilities, canAssign] = await Promise.all([
      customerManagementCapabilities(prisma, req.user.id),
      canAssignCustomerOwner(req),
    ]);
    const whereClause = await buildCustomerScope(req, true, {
      canAssignOwner: canAssign, canViewAll: capabilities.canViewAllCustomers,
    });
    if (req.query.ownership === 'internal') whereClause.partnerOwnerProfileId = null;
    if (req.query.ownership === 'partner') {
      if (!capabilities.canViewAllCustomers) { res.status(403).json({ success: false, error: 'مجوز مشاهده همه مشتریان لازم است.' }); return; }
      whereClause.partnerOwnerProfileId = { not: null };
    }
    if (['true', 'false'].includes(req.query.isBlacklisted)) whereClause.isBlacklisted = req.query.isBlacklisted === 'true';
    if (['true', 'false'].includes(req.query.isLocked)) whereClause.isLocked = req.query.isLocked === 'true';
    
    if (search) Object.assign(whereClause, customerSearchFilter(search, true));

    if (status) whereClause.status = status;
    if (customerType) whereClause.customerType = customerType;
    if (req.query.trustCategory) {
      if (!['NORMAL', 'SPECIAL'].includes(String(req.query.trustCategory))) { res.status(400).json({ success: false, error: 'دسته مشتری معتبر نیست.' }); return; }
      whereClause.trustCategory = String(req.query.trustCategory);
      whereClause.partnerOwnerProfileId = null;
    }

    const directoryView = req.query.view === 'directory';
    const managementFlags = (customer: { partnerOwnerProfileId: string | null; ownerUserId: string | null }) => ({
      managementReadOnly: Boolean(customer.partnerOwnerProfileId || (req.user.role !== 'ADMIN' && customer.ownerUserId !== req.user.id && !canAssign)),
      canManageCustomerCard: Boolean(customer.partnerOwnerProfileId) && req.user.role === 'ADMIN',
    });
    const pageQuery = { where: whereClause, skip, take: limit, orderBy: customerDirectoryOrder };
    const customers = directoryView
      ? (await prisma.crmCustomer.findMany({ ...pageQuery, select: customerDirectorySelect }))
        .map(({ _count, ...customer }) => ({ ...customer, projectCount: _count.projectAddresses, ...managementFlags(customer) }))
      : (await prisma.crmCustomer.findMany({
          ...pageQuery,
          include: {
            primaryContact: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
                position: true
              }
            },
            contacts: {
              where: { isActive: true },
              select: {
                id: true,
                firstName: true,
                lastName: true,
                email: true,
                phone: true,
                position: true,
                isPrimary: true,
                isActive: true
              }
            },
            projectAddresses: {
              where: { isActive: true },
              select: {
                id: true,
                customerId: true,
                address: true,
                city: true,
                projectName: true,
                projectType: true,
                projectManagerName: true,
                projectManagerNumber: true,
                marketerFirstName: true,
                marketerLastName: true,
                marketerPhoneNumber: true
              }
            },
            phoneNumbers: {
              where: { isActive: true },
              select: {
                id: true,
                number: true,
                type: true,
                isPrimary: true
              }
            },
            ownerUser: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                username: true
              }
            },
            _count: {
              select: {
                leads: true,
                communications: true,
                salesContracts: true
              }
            }
          },
        })).map(customer => {
          const flags = managementFlags(customer);
          return flags.managementReadOnly ? managedCustomerResponse(customer, flags.canManageCustomerCard) : customer;
        });

    const [total, blacklisted, locked] = await Promise.all([
      prisma.crmCustomer.count({ where: whereClause }),
      prisma.crmCustomer.count({ where: { ...whereClause, isBlacklisted: true } }),
      prisma.crmCustomer.count({ where: { ...whereClause, isLocked: true } }),
    ]);

    res.json({
      success: true,
      data: customers,
      permissions: { canViewAllCustomers: capabilities.canViewAllCustomers, canDeleteCustomers: capabilities.canDeleteCustomers },
      summary: { blacklisted, locked },
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get CRM customers error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

const customerManagementEndpoint = (handler: (req: any) => Promise<unknown>) => async (req: any, res: Response) => {
  try { res.json({ success: true, data: await handler(req) }); }
  catch (error) {
    if (error instanceof CustomerManagementError) res.status(error.status).json({ success: false, code: error.code, error: error.message });
    else if (error instanceof Prisma.PrismaClientKnownRequestError && ['P2034', 'P2003'].includes(error.code)) {
      res.status(409).json({ success: false, code: 'CUSTOMER_DELETE_PREVIEW_STALE', error: 'اطلاعات یا سوابق مشتری همزمان تغییر کرد؛ پیش‌نمایش را دوباره بررسی کنید.' });
    }
    else { console.error('Customer management command failed', error); res.status(500).json({ success: false, error: 'خطا در پردازش درخواست؛ دوباره تلاش کنید.' }); }
  }
};
router.put('/customers/:id/admin-card', protect, customerManagementEndpoint(async req =>
  managedCustomerResponse(await updateAdminPartnerCustomerCard(prisma, req.user.id, req.params.id, 'EDIT', req.body), true)));
router.post('/customers/:id/crm-actions', protect, customerManagementEndpoint(req => prisma.$transaction(tx =>
  mutatePartnerCustomerCrm(tx, req.user.id, req.params.id, req.body), { timeout: 30000 })));
router.get('/customers/:id/contracts/:caseId/finance', protect, customerManagementEndpoint(req =>
  readPartnerCustomerContractFinance(prisma, req.user.id, req.params.id, req.params.caseId)));
router.get('/customers/:id/deletion-preview', protect, customerManagementEndpoint(req =>
  previewCustomerDeletion(prisma, req.user.id, req.params.id)));
router.delete('/customers/:id', protect, customerManagementEndpoint(req => prisma.$transaction(tx =>
  deleteCustomerInTransaction(tx, { actorId: req.user.id, customerId: req.params.id,
    reason: req.body?.reason, confirmed: req.body?.confirmed, previewToken: req.body?.previewToken }),
  { isolationLevel: Prisma.TransactionIsolationLevel.Serializable })));

// @desc    Get CRM customer by ID
// @route   GET /api/crm/customers/:id
// @access  Private/CRM or Sales Customer View Access
const customerCreditEndpoint = (write: boolean) => async (req: any, res: Response) => {
  try {
    const scope = await buildCustomerScope(req, true);
    const customer = await prisma.crmCustomer.findFirst({ where: { AND: [scope, { id: req.params.id, partnerOwnerProfileId: null }] }, select: { id: true } });
    if (!customer) { res.status(404).json({ success: false, error: 'مشتری مستقیم سبلان یافت نشد.' }); return; }
    const data = write ? await prisma.$transaction(tx => updateCustomerCreditPolicy(tx, req.user.id, customer.id, req.body))
      : await customerCreditBalance(prisma, customer.id);
    res.json({ success: true, data: { ...data, canManage: await canManageCustomerCredit(prisma, req.user.id) } });
  } catch (error) {
    res.status(error instanceof CustomerCreditError ? error.status : 500).json({ success: false,
      error: error instanceof CustomerCreditError ? error.message : 'اطلاعات اعتبار مشتری دریافت یا ثبت نشد.' });
  }
};
router.get('/customers/:id/credit', protect, requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.CRM_CUSTOMERS_VIEW_ALL, FEATURES.SALES_CUSTOMERS_VIEW], FEATURE_PERMISSIONS.VIEW), customerCreditEndpoint(false));
router.get('/customers/:id/buyer-items', protect, requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.CRM_CUSTOMERS_VIEW_ALL, FEATURES.SALES_CUSTOMERS_VIEW], FEATURE_PERMISSIONS.VIEW), buyerItemsEndpoint(false));
router.put('/customers/:id/credit', protect, requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.CRM_CUSTOMERS_VIEW_ALL], FEATURE_PERMISSIONS.VIEW), customerCreditEndpoint(true));

router.get('/customers/:id', protect, requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_VIEW, FEATURES.CRM_CUSTOMERS_VIEW_ALL, FEATURES.SALES_CUSTOMERS_VIEW], FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response): Promise<void> => {
  try {
    const projectHandoff = await readyProjectForContract(prisma, req, req.params.id);
    const scope = projectHandoff ? { partnerOwnerProfileId: null, activeCard: { isNot: null } } : await buildCustomerScope(req, true);
    const managed = await prisma.crmCustomer.findFirst({ where: { AND: [scope, { id: req.params.id }] },
      include: { contacts: true, phoneNumbers: true, projectAddresses: true,
        ownerUser: { select: { id: true, firstName: true, lastName: true, username: true } } } });
    if (!managed) { res.status(404).json({ success: false, error: 'Customer not found' }); return; }
    if (managed.partnerOwnerProfileId) {
      const data = await prisma.$transaction(tx => readPartnerCustomerCrm(tx, req.user.id, managed.id), { timeout: 30000 });
      res.json({ success: true, data }); return;
    }
    if ((req.user.role !== 'ADMIN' && managed.ownerUserId !== req.user.id && !(await canAssignCustomerOwner(req)))) {
      res.json({ success: true, data: managedCustomerResponse(managed, Boolean(managed.partnerOwnerProfileId) && req.user.role === 'ADMIN') }); return;
    }

    const customer = await prisma.crmCustomer.findFirst({
      where: { id: req.params.id, partnerOwnerProfileId: null },
      include: {
        primaryContact: true,
        contacts: {
          where: { isActive: true }
        },
        projectAddresses: {
          where: { isActive: true },
          select: {
            id: true,
            customerId: true,
            address: true,
            city: true,
            projectName: true,
            projectType: true,
            projectManagerName: true,
            projectManagerNumber: true,
            marketerFirstName: true,
            marketerLastName: true,
            marketerPhoneNumber: true
          }
        },
        phoneNumbers: {
          where: { isActive: true }
        },
        ownerUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true
          }
        },
        leads: {
          orderBy: { createdAt: 'desc' }
        },
        potentialProjects: {
          where: { isActive: true },
          include: projectInclude,
          orderBy: { updatedAt: 'desc' }
        },
        communications: {
          orderBy: { createdAt: 'desc' },
          take: 10
        },
        salesContracts: {
          orderBy: { createdAt: 'desc' },
          take: 5,
          include: {
            createdByUser: {
              select: {
                firstName: true,
                lastName: true
              }
            }
          }
        }
      }
    });
    if (!customer) {
      res.status(404).json({
        success: false,
        error: 'Customer not found'
      });
      return;
    }

    res.json({
      success: true,
      data: customer
    });
  } catch (error) {
    if (error instanceof CustomerManagementError) { res.status(error.status).json({ success: false, code: error.code, error: error.message }); return; }
    console.error('Get CRM customer error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

router.post('/prospective-contacts', protect, ordinaryCustomerCreationGuard(prisma), requireAnyFeatureAccess([
  FEATURES.CRM_CUSTOMERS_CREATE, FEATURES.SALES_CUSTOMERS_CREATE,
], FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  if (!name) {
    res.status(400).json({ success: false, error: 'نام مخاطب را وارد کنید.' });
    return;
  }
  const suppliedPhone = typeof req.body?.phone === 'string' ? req.body.phone : '';
  if (validateRequiredIranianMobileNumber(suppliedPhone)) {
    res.status(400).json({ success: false, error: 'شماره موبایل باید ۱۱ رقم باشد و با ۰۹ شروع شود.' });
    return;
  }
  const phone = normalizePhoneNumber(suppliedPhone);

  try {
    const userId = req.user.id;
    const visibleScope = await ordinaryCustomerDirectoryReadScope(req);
    const phoneNumbers = [{ number: phone }];
    const customer = await prisma.$transaction(async tx => {
      await assertOrdinaryCustomerCreator(tx, userId);
      await lockCustomerPhones(tx, phoneNumbers);
      const duplicates = await findDuplicateCustomers({ phoneNumbers }, tx);
      if (duplicates.length > 0) {
        if (!visibleScope) throw new DuplicateCustomerError([]);
        const visibleIds = await visibleDuplicateIds(tx, visibleScope, duplicates);
        throw new DuplicateCustomerError(duplicates.filter(match => visibleIds.has(match.id)));
      }
      return tx.crmCustomer.create({
        data: {
          // Keep the supplied display name without guessing family-name boundaries.
          firstName: name,
          lastName: '',
          relationshipStage: 'IDENTIFIED',
          isProspectiveContact: true,
          ownerUserId: userId,
          createdBy: userId,
          updatedBy: userId,
          phoneNumbers: { create: { number: phone, type: 'mobile', isPrimary: true } },
        },
        select: { id: true, relationshipStage: true },
      });
    });
    res.status(201).json({ success: true, data: { ...customer, name, phone } });
  } catch (error) {
    if (error instanceof DuplicateCustomerError) {
      res.status(409).json({
        success: false, code: 'DUPLICATE_CUSTOMER', error: 'این شماره موبایل قبلاً در CRM ثبت شده است.',
        data: { matches: error.matches.map(duplicateCustomerSummary) },
      });
      return;
    }
    if (error instanceof PartnerCustomerRouteRequiredError) {
      res.status(409).json({ success: false, code: error.code, error: error.message });
      return;
    }
    console.error('Create CRM prospective contact error:', error);
    res.status(500).json({ success: false, error: 'Server error' });
  }
});

// @desc    Create new CRM customer
// @route   POST /api/crm/customers
// @access  Private/CRM Workspace
router.post('/customers', protect, ordinaryCustomerCreationGuard(prisma), requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_CREATE, FEATURES.SALES_CUSTOMERS_CREATE], FEATURE_PERMISSIONS.EDIT), [
  body('firstName').notEmpty().withMessage('First name is required'),
  body('lastName').notEmpty().withMessage('Last name is required'),
  body('customerType').notEmpty().withMessage('Customer type is required'),
  body('activityCategory').custom(value => customerActivityCategorySchema.safeParse(value).success).withMessage('دسته‌بندی فعالیت مشتری الزامی است؛ یکی از گزینه‌ها را انتخاب کنید.'),
  body('nationalCode').optional().custom((value, { req }) => {
    const normalized = typeof value === 'string' ? normalizeDigits(value) : '';
    const expectedLength = req.body?.customerType === 'Individual' ? 10 : 11;
    if (normalized && normalized.length !== expectedLength) {
      throw new Error(expectedLength === 10
        ? 'National code must be 10 digits'
        : 'Legal national identifier must be 11 digits');
    }
    return true;
  }),
], async (req: any, res: Response): Promise<void> => {
  try {
    if (DEBUG_LOGS) {
      console.log('Received customer data:', JSON.stringify(req.body, null, 2));
    }
    
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      if (DEBUG_LOGS) {
        console.log('Validation errors:', errors.array());
      }
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const {
      // Basic Information
      firstName,
      lastName,
      companyName,
      customerType,
      activityCategory,
      industry,
      status,
      
      // Contact Information
      nationalCode,
      homeAddress,
      homeNumber,
      workAddress,
      workNumber,
      
      // Project Management
      projectManagerName,
      projectManagerNumber,

      // Referrer Information
      referrerFirstName,
      referrerLastName,
      referrerPhoneNumber,
      
      // Brand Information
      brandName,
      brandNameDescription,
      
      // Security & Access Control
      isBlacklisted,
      isLocked,
      
      // Legacy Fields (for backward compatibility)
      address,
      city,
      country,
      communicationPreferences,
      customFields,
      
      // Related Data
      projectAddresses,
      phoneNumbers,
      primaryContact
    } = req.body;

    const phoneValidationError = validatePhoneNumbersPayload(phoneNumbers);
    const projectManagerPhoneError = validateOptionalIranianMobileNumber(projectManagerNumber);
    const referrerPhoneError = validateOptionalIranianMobileNumber(referrerPhoneNumber);
    const projectAddressPhoneError = Array.isArray(projectAddresses)
      ? projectAddresses.find((addr: any) => validateOptionalIranianMobileNumber(addr?.projectManagerNumber))
      : null;
    const projectAddressMarketerPhoneError = Array.isArray(projectAddresses)
      ? projectAddresses.find((addr: any) => validateOptionalIranianMobileNumber(addr?.marketerPhoneNumber))
      : null;
    if (phoneValidationError || projectManagerPhoneError || referrerPhoneError || projectAddressPhoneError || projectAddressMarketerPhoneError) {
      res.status(400).json({
        success: false,
        error: phoneValidationError || projectManagerPhoneError || referrerPhoneError || 'Contact phone number must be 11 digits and start with 09'
      });
      return;
    }

    const normalizedNationalCode = normalizeNationalCode(nationalCode) || null;

    // Create customer with all related data
    if (DEBUG_LOGS) {
      console.log('Creating customer with data:', {
        firstName,
        lastName,
        companyName,
        customerType,
        industry,
        status,
        nationalCode: normalizedNationalCode,
        homeAddress,
        homeNumber,
        workAddress,
        workNumber,
        projectManagerName,
        projectManagerNumber,
        referrerFirstName,
        referrerLastName,
        referrerPhoneNumber,
        brandName,
        brandNameDescription,
        isBlacklisted,
        isLocked,
        projectAddresses: projectAddresses?.length || 0,
        phoneNumbers: phoneNumbers?.length || 0
      });
    }
    
    let customer;
    try {
      customer = await prisma.$transaction(async tx => {
        await assertOrdinaryCustomerCreator(tx, req.user.id);
        await lockCustomerPhones(tx, phoneNumbers);
        const duplicates = await findDuplicateCustomers({ nationalCode, phoneNumbers }, tx);
        if (duplicates.length > 0) throw new DuplicateCustomerError(duplicates);
        const created = await tx.crmCustomer.create({
            data: {
            // Basic Information
            firstName,
            lastName,
            companyName,
            customerType,
            activityCategory,
            industry,
            status: status || 'Active',
        
            // Contact Information
            nationalCode: normalizedNationalCode,
            homeAddress,
            homeNumber: normalizeDigits(homeNumber) || null,
            workAddress,
            workNumber: normalizeDigits(workNumber) || null,
        
            // Project Management
            projectManagerName,
            projectManagerNumber: normalizeOptionalIranianMobileNumber(projectManagerNumber),

            // Referrer Information
            referrerFirstName,
            referrerLastName,
            referrerPhoneNumber: normalizeOptionalIranianMobileNumber(referrerPhoneNumber),
        
            // Brand Information
            brandName,
            brandNameDescription,
        
            // Security & Access Control
            isBlacklisted: isBlacklisted || false,
            isLocked: isLocked || false,
            ownerUserId: req.user.id,
            createdBy: req.user.id,
            updatedBy: req.user.id,
        
            // Legacy Fields (for backward compatibility)
            address: address || null,
            city: city || null,
            country: country || 'ایران',
            communicationPreferences: communicationPreferences || null,
            customFields: customFields || null,
        
            // Related Data
            projectAddresses: projectAddresses && projectAddresses.length > 0 ? {
              create: projectAddresses.map((addr: any) => ({
                address: addr.address,
                city: normalizeNullableText(addr.city),
                postalCode: addr.postalCode || null,
                projectName: addr.projectName || null,
                projectType: addr.projectType || null,
                projectManagerName: addr.projectManagerName || null,
                projectManagerNumber: normalizeOptionalIranianMobileNumber(addr.projectManagerNumber),
                marketerFirstName: addr.marketerFirstName || null,
                marketerLastName: addr.marketerLastName || null,
                marketerPhoneNumber: normalizeOptionalIranianMobileNumber(addr.marketerPhoneNumber),
                isActive: true
              }))
            } : undefined,
        
            phoneNumbers: phoneNumbers && phoneNumbers.length > 0 ? {
              create: phoneNumbers.map((phone: any) => ({
                number: normalizePhoneNumber(phone.number),
                type: String(phone.type || 'mobile').toLowerCase(),
                isPrimary: phone.isPrimary || false,
                isActive: true
              }))
            } : undefined,
        
            contacts: primaryContact ? {
              create: {
                ...primaryContact,
                isPrimary: true
              }
            } : undefined
          },
          include: {
            primaryContact: true,
            contacts: true,
            projectAddresses: true,
            phoneNumbers: true,
            ownerUser: {
              select: {
                id: true,
                firstName: true,
                lastName: true,
                username: true
              }
            }
          }
        });

        // Update primary contact reference if provided
        if (primaryContact && created.contacts.length > 0) {
          await tx.crmCustomer.update({
            where: { id: created.id },
            data: {
              primaryContactId: created.contacts[0].id
            }
          });
        }
        await recordCustomerActivityCategory(tx, created.id, req.user.id, null, activityCategory);
        return created;
      });
    } catch (prismaError: any) {
      if (prismaError instanceof DuplicateCustomerError) {
        const prospectiveMatches = prismaError.matches.filter(match => match.isProspectiveContact);
        if (prospectiveMatches.length === 0) {
          sendDuplicateCustomer(res, prismaError);
          return;
        }
        const scope = await ordinaryCustomerDirectoryReadScope(req);
        const visibleIds = scope ? await visibleDuplicateIds(prisma, scope, prospectiveMatches) : new Set<string>();
        sendDuplicateCustomer(res, new DuplicateCustomerError(prismaError.matches.filter(match =>
          !match.isProspectiveContact || visibleIds.has(match.id))));
        return;
      }
      if (prismaError instanceof PartnerCustomerRouteRequiredError) {
        res.status(409).json({ success: false, code: prismaError.code, error: prismaError.message });
        return;
      }
      console.error('Prisma error creating customer:', prismaError);
      res.status(400).json({
        success: false,
        error: 'Database error',
        details: prismaError.message
      });
      return;
    }

    const updatedCustomer = await prisma.crmCustomer.findUnique({
      where: { id: customer.id },
      include: {
        primaryContact: true,
        contacts: true,
        projectAddresses: true,
        phoneNumbers: true
      }
    });

    res.status(201).json({
      success: true,
      data: updatedCustomer
    });
  } catch (error) {
    console.error('Create CRM customer error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Update CRM customer
// @route   PUT /api/crm/customers/:id
// @access  Private/CRM Workspace
router.put('/customers/:id', protect, requireAnyFeatureAccess([FEATURES.CRM_CUSTOMERS_EDIT, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('activityCategory').custom(value => customerActivityCategorySchema.safeParse(value).success).withMessage('دسته‌بندی فعالیت مشتری الزامی است؛ یکی از گزینه‌ها را انتخاب کنید.'),
  body('firstName').optional({ values: 'null' }).custom((value) => {
    if (value !== undefined && !normalizeNullableText(value)) {
      throw new Error('First name cannot be empty');
    }
    return true;
  }),
  body('lastName').optional({ values: 'null' }).custom((value) => {
    if (value !== undefined && !normalizeNullableText(value)) {
      throw new Error('Last name cannot be empty');
    }
    return true;
  }),
  body('customerType').optional({ values: 'null' }).custom((value) => {
    if (!value) return true;
    if (!['Individual', 'Company', 'Government', 'Collaborative'].includes(String(value))) {
      throw new Error('Invalid customer type');
    }
    return true;
  }),
  body('status').optional({ values: 'null' }).custom((value) => {
    if (!value) return true;
    if (!['Active', 'Inactive', 'Prospect', 'Lead'].includes(String(value))) {
      throw new Error('Invalid customer status');
    }
    return true;
  }),
  body('nationalCode').optional({ values: 'null' }).custom((value) => {
    const normalized = normalizeNationalCode(value);
    if (normalized && normalized.length !== 10) {
      throw new Error('National code must be 10 digits');
    }
    return true;
  }),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: req.params.id },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'update_customer'))) return;

    const bodyPayload = req.body || {};
    const projectManagerPhoneError = validateOptionalIranianMobileNumber(bodyPayload.projectManagerNumber);
    const referrerPhoneError = validateOptionalIranianMobileNumber(bodyPayload.referrerPhoneNumber);
    if (projectManagerPhoneError || referrerPhoneError) {
      res.status(400).json({
        success: false,
        error: projectManagerPhoneError || referrerPhoneError,
        details: [{
          path: projectManagerPhoneError ? 'projectManagerNumber' : 'referrerPhoneNumber',
          msg: projectManagerPhoneError || referrerPhoneError
        }]
      });
      return;
    }

    const updateData: any = {};
    const nullableTextFields = [
      'companyName',
      'industry',
      'brandName',
      'brandNameDescription',
      'homeAddress',
      'workAddress',
      'projectManagerName',
      'referrerFirstName',
      'referrerLastName'
    ];

    if ('firstName' in bodyPayload) updateData.firstName = normalizeNullableText(bodyPayload.firstName);
    if ('lastName' in bodyPayload) updateData.lastName = normalizeNullableText(bodyPayload.lastName);
    if ('customerType' in bodyPayload && bodyPayload.customerType) updateData.customerType = bodyPayload.customerType;
    if ('status' in bodyPayload && bodyPayload.status) updateData.status = bodyPayload.status;
    nullableTextFields.forEach((field) => {
      if (field in bodyPayload) updateData[field] = normalizeNullableText(bodyPayload[field]);
    });
    if ('nationalCode' in bodyPayload) updateData.nationalCode = normalizeNationalCode(bodyPayload.nationalCode) || null;
    if ('homeNumber' in bodyPayload) updateData.homeNumber = normalizeDigits(bodyPayload.homeNumber) || null;
    if ('workNumber' in bodyPayload) updateData.workNumber = normalizeDigits(bodyPayload.workNumber) || null;
    if ('projectManagerNumber' in bodyPayload) {
      updateData.projectManagerNumber = normalizeOptionalIranianMobileNumber(bodyPayload.projectManagerNumber);
    }
    if ('referrerPhoneNumber' in bodyPayload) {
      updateData.referrerPhoneNumber = normalizeOptionalIranianMobileNumber(bodyPayload.referrerPhoneNumber);
    }
    if ('isBlacklisted' in bodyPayload) updateData.isBlacklisted = Boolean(bodyPayload.isBlacklisted);
    if ('isLocked' in bodyPayload) updateData.isLocked = Boolean(bodyPayload.isLocked);

    if (('firstName' in updateData && !updateData.firstName) || ('lastName' in updateData && !updateData.lastName)) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: [{ msg: 'First name and last name cannot be empty' }]
      });
      return;
    }

    const updatedCustomer = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${req.params.id} FOR UPDATE`;
      const current = await tx.crmCustomer.findUnique({
        where: { id: req.params.id },
        select: { ...customerOwnershipSelect, activityCategory: true },
      });
      if (!(await ensureOwnershipOrDeny(req, res, current, 'update_customer', tx)) || !current) return null;
      const updated = await tx.crmCustomer.update({
        where: { id: req.params.id },
        data: { ...updateData, activityCategory: bodyPayload.activityCategory, updatedBy: req.user.id },
        include: { primaryContact: true, contacts: true }
      });
      await recordCustomerActivityCategory(tx, current.id, req.user.id, current.activityCategory, bodyPayload.activityCategory);
      return updated;
    });
    if (!updatedCustomer) return;

    res.json({
      success: true,
      data: updatedCustomer
    });
  } catch (error) {
    reportWriteRequestFailure(res, error);
    console.error('Update CRM customer error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Assign CRM customer owner
// @route   PUT /api/crm/customers/:id/owner
// @access  Private/CRM or Sales Customer Owner Assignment
router.put('/customers/:id/owner', protect, async (req: any, res: Response): Promise<void> => {
  try {
    if (!(await canAssignCustomerOwner(req))) {
      res.status(403).json({
        success: false,
        error: 'Access denied: customer owner assignment permission is required'
      });
      return;
    }

    const ownerUserId = req.body?.ownerUserId || null;
    if (ownerUserId) {
      const owner = await prisma.user.findUnique({
        where: { id: ownerUserId },
        select: { id: true }
      });

      if (!owner) {
        res.status(404).json({
          success: false,
          error: 'Owner user not found'
        });
        return;
      }
    }

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: req.params.id },
      select: { id: true }
    });

    if (!customer) {
      res.status(404).json({
        success: false,
        error: 'Customer not found'
      });
      return;
    }

    const updatedCustomer = await prisma.crmCustomer.update({
      where: { id: req.params.id },
      data: {
        ownerUserId,
        updatedBy: req.user.id
      },
      include: {
        ownerUser: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true
          }
        },
        primaryContact: true,
        contacts: true,
        projectAddresses: true,
        phoneNumbers: true
      }
    });

    res.json({
      success: true,
      data: updatedCustomer
    });
  } catch (error) {
    console.error('Assign CRM customer owner error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== PROJECT ADDRESSES ====================

// @desc    Add project address to customer
// @route   POST /api/crm/customers/:customerId/project-addresses
// @access  Private/CRM Workspace
router.post('/customers/:customerId/project-addresses', protect, requireAnyFeatureAccess([FEATURES.CRM_PROJECT_ADDRESSES_CREATE, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('address').notEmpty().withMessage('Address is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const { customerId } = req.params;
    const {
      address,
      city,
      postalCode,
      projectName,
      projectType,
      projectManagerName,
      projectManagerNumber,
      marketerFirstName,
      marketerLastName,
      marketerPhoneNumber
    } = req.body;
    const projectManagerPhoneError = validateOptionalIranianMobileNumber(projectManagerNumber);
    const marketerPhoneError = validateOptionalIranianMobileNumber(marketerPhoneNumber);
    if (projectManagerPhoneError || marketerPhoneError) {
      res.status(400).json({
        success: false,
        error: projectManagerPhoneError || marketerPhoneError
      });
      return;
    }

    // Check if customer exists
    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'create_project_address'))) return;

    const projectAddress = await prisma.projectAddress.create({
      data: {
        customerId,
        address,
        city: normalizeNullableText(city),
        postalCode,
        projectName,
        projectType,
        projectManagerName,
        projectManagerNumber: normalizeOptionalIranianMobileNumber(projectManagerNumber),
        marketerFirstName,
        marketerLastName,
        marketerPhoneNumber: normalizeOptionalIranianMobileNumber(marketerPhoneNumber),
        isActive: true
      }
    });

    res.status(201).json({
      success: true,
      data: projectAddress
    });
  } catch (error) {
    console.error('Add project address error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Update project address
// @route   PUT /api/crm/customers/:customerId/project-addresses/:projectId
// @access  Private/CRM Workspace
router.put('/customers/:customerId/project-addresses/:projectId', protect, requireAnyFeatureAccess([FEATURES.CRM_PROJECT_ADDRESSES_EDIT, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('address').notEmpty().withMessage('Address is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const { customerId, projectId } = req.params;
    const {
      address,
      city,
      postalCode,
      projectName,
      projectType,
      projectManagerName,
      projectManagerNumber,
      marketerFirstName,
      marketerLastName,
      marketerPhoneNumber
    } = req.body;
    const projectManagerPhoneError = validateOptionalIranianMobileNumber(projectManagerNumber);
    const marketerPhoneError = validateOptionalIranianMobileNumber(marketerPhoneNumber);
    if (projectManagerPhoneError || marketerPhoneError) {
      res.status(400).json({
        success: false,
        error: projectManagerPhoneError || marketerPhoneError
      });
      return;
    }

    // Check if customer exists
    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'update_project_address'))) return;

    // Check if project exists
    const existingProject = await prisma.projectAddress.findFirst({
      where: { id: projectId, customerId }
    });

    if (!existingProject) {
      res.status(404).json({
        success: false,
        error: 'Project not found'
      });
      return;
    }

    const projectAddress = await prisma.projectAddress.update({
      where: { id: projectId },
      data: {
        address,
        city: normalizeNullableText(city),
        postalCode,
        projectName,
        projectType,
        projectManagerName,
        projectManagerNumber: normalizeOptionalIranianMobileNumber(projectManagerNumber),
        marketerFirstName,
        marketerLastName,
        marketerPhoneNumber: normalizeOptionalIranianMobileNumber(marketerPhoneNumber)
      }
    });

    res.json({
      success: true,
      data: projectAddress
    });
  } catch (error) {
    console.error('Update project address error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Soft delete project address
// @route   DELETE /api/crm/customers/:customerId/project-addresses/:projectId
// @access  Private/CRM or Sales Customer Edit Access
router.delete('/customers/:customerId/project-addresses/:projectId', protect, requireAnyFeatureAccess([FEATURES.CRM_PROJECT_ADDRESSES_DELETE, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const { customerId, projectId } = req.params;

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'delete_project_address'))) return;

    const existingProject = await prisma.projectAddress.findFirst({
      where: { id: projectId, customerId }
    });

    if (!existingProject) {
      res.status(404).json({
        success: false,
        error: 'Project not found'
      });
      return;
    }

    const projectAddress = await prisma.projectAddress.update({
      where: { id: projectId },
      data: { isActive: false }
    });

    res.json({
      success: true,
      data: projectAddress
    });
  } catch (error) {
    console.error('Delete project address error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== PHONE NUMBERS ====================

// @desc    Add phone number to customer
// @route   POST /api/crm/customers/:customerId/phone-numbers
// @access  Private/CRM Workspace
router.post('/customers/:customerId/phone-numbers', protect, requireAnyFeatureAccess([FEATURES.CRM_PHONE_NUMBERS_CREATE, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('number').notEmpty().withMessage('Phone number is required'),
  body('type').notEmpty().withMessage('Phone type is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const { customerId } = req.params;
    const { number, type, isPrimary } = req.body;
    const phoneValidationError = validateRequiredIranianMobileNumber(number);
    if (phoneValidationError) {
      res.status(400).json({
        success: false,
        error: phoneValidationError
      });
      return;
    }
    const normalizedNumber = normalizePhoneNumber(number);

    // Check if customer exists
    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'create_phone_number'))) return;

    // If setting as primary, unset other primary numbers
    if (isPrimary) {
      await prisma.phoneNumber.updateMany({
        where: { customerId, isPrimary: true },
        data: { isPrimary: false }
      });
    }

    const phoneNumber = await prisma.phoneNumber.create({
      data: {
        customerId,
        number: normalizedNumber,
        type: normalizePhoneType(type),
        isPrimary: isPrimary || false,
        isActive: true
      }
    });

    res.status(201).json({
      success: true,
      data: phoneNumber
    });
  } catch (error) {
    console.error('Add phone number error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Update phone number
// @route   PUT /api/crm/customers/:customerId/phone-numbers/:phoneId
// @access  Private/CRM or Sales Customer Edit Access
router.put('/customers/:customerId/phone-numbers/:phoneId', protect, requireAnyFeatureAccess([FEATURES.CRM_PHONE_NUMBERS_EDIT, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('number').notEmpty().withMessage('Phone number is required'),
  body('type').notEmpty().withMessage('Phone type is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const { customerId, phoneId } = req.params;
    const { number, type, isPrimary } = req.body;
    const phoneValidationError = validateRequiredIranianMobileNumber(number);
    if (phoneValidationError) {
      res.status(400).json({
        success: false,
        error: phoneValidationError
      });
      return;
    }
    const normalizedNumber = normalizePhoneNumber(number);

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'update_phone_number'))) return;

    const existingPhone = await prisma.phoneNumber.findFirst({
      where: { id: phoneId, customerId }
    });

    if (!existingPhone) {
      res.status(404).json({
        success: false,
        error: 'Phone number not found'
      });
      return;
    }

    if (isPrimary) {
      await prisma.phoneNumber.updateMany({
        where: { customerId, isPrimary: true, NOT: { id: phoneId } },
        data: { isPrimary: false }
      });
    }

    const phoneNumber = await prisma.phoneNumber.update({
      where: { id: phoneId },
      data: {
        number: normalizedNumber,
        type: normalizePhoneType(type),
        isPrimary: Boolean(isPrimary),
        isActive: true
      }
    });

    res.json({
      success: true,
      data: phoneNumber
    });
  } catch (error) {
    console.error('Update phone number error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Soft delete phone number
// @route   DELETE /api/crm/customers/:customerId/phone-numbers/:phoneId
// @access  Private/CRM or Sales Customer Edit Access
router.delete('/customers/:customerId/phone-numbers/:phoneId', protect, requireAnyFeatureAccess([FEATURES.CRM_PHONE_NUMBERS_DELETE, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const { customerId, phoneId } = req.params;

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'delete_phone_number'))) return;

    const existingPhone = await prisma.phoneNumber.findFirst({
      where: { id: phoneId, customerId }
    });

    if (!existingPhone) {
      res.status(404).json({
        success: false,
        error: 'Phone number not found'
      });
      return;
    }

    const activePhoneCount = await prisma.phoneNumber.count({
      where: { customerId, isActive: true }
    });

    if (existingPhone.isActive && activePhoneCount <= 1) {
      res.status(400).json({
        success: false,
        error: 'At least one active phone number is required'
      });
      return;
    }

    const phoneNumber = await prisma.phoneNumber.update({
      where: { id: phoneId },
      data: {
        isActive: false,
        isPrimary: false
      }
    });

    res.json({
      success: true,
      data: phoneNumber
    });
  } catch (error) {
    console.error('Delete phone number error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== BLACKLIST/LOCK MANAGEMENT ====================

// @desc    Toggle customer blacklist status
// @route   PUT /api/crm/customers/:id/blacklist
// @access  Private/CRM Workspace (Manager/Admin only)
router.put('/customers/:id/blacklist', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.ADMIN), requireFeatureAccess(FEATURES.CRM_CUSTOMERS_BLACKLIST, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const customer = await prisma.crmCustomer.findUnique({
      where: { id: req.params.id },
      select: { id: true, ownerUserId: true, partnerOwnerProfileId: true, isBlacklisted: true }
    });
    if (customer?.partnerOwnerProfileId) {
      res.json({ success: true, data: managedCustomerResponse(await updateAdminPartnerCustomerCard(prisma, req.user.id, req.params.id, 'BLACKLIST'), true) }); return;
    }
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'toggle_blacklist'))) return;

    const updatedCustomer = await prisma.crmCustomer.update({
      where: { id: req.params.id },
      data: {
        isBlacklisted: !customer!.isBlacklisted
      },
      include: {
        primaryContact: true,
        contacts: true,
        projectAddresses: true,
        phoneNumbers: true
      }
    });

    res.json({
      success: true,
      data: updatedCustomer,
      message: `Customer ${updatedCustomer.isBlacklisted ? 'blacklisted' : 'removed from blacklist'} successfully`
    });
  } catch (error) {
    if (error instanceof CustomerManagementError) { res.status(error.status).json({ success: false, code: error.code, error: error.message }); return; }
    console.error('Toggle blacklist error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Toggle customer lock status
// @route   PUT /api/crm/customers/:id/lock
// @access  Private/CRM Workspace (Manager/Admin only)
router.put('/customers/:id/lock', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.ADMIN), requireFeatureAccess(FEATURES.CRM_CUSTOMERS_LOCK, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const customer = await prisma.crmCustomer.findUnique({
      where: { id: req.params.id },
      select: { id: true, ownerUserId: true, partnerOwnerProfileId: true, isLocked: true }
    });
    if (customer?.partnerOwnerProfileId) {
      res.json({ success: true, data: managedCustomerResponse(await updateAdminPartnerCustomerCard(prisma, req.user.id, req.params.id, 'LOCK'), true) }); return;
    }
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'toggle_lock'))) return;

    const updatedCustomer = await prisma.crmCustomer.update({
      where: { id: req.params.id },
      data: {
        isLocked: !customer!.isLocked
      },
      include: {
        primaryContact: true,
        contacts: true,
        projectAddresses: true,
        phoneNumbers: true
      }
    });

    res.json({
      success: true,
      data: updatedCustomer,
      message: `Customer ${updatedCustomer.isLocked ? 'locked' : 'unlocked'} successfully`
    });
  } catch (error) {
    if (error instanceof CustomerManagementError) { res.status(error.status).json({ success: false, code: error.code, error: error.message }); return; }
    console.error('Toggle lock error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== CRM CONTACTS ====================

// @desc    Add contact to customer
// @route   POST /api/crm/customers/:customerId/contacts
// @access  Private/CRM Workspace
router.post('/customers/:customerId/contacts', protect, requireAnyFeatureAccess([FEATURES.CRM_CONTACTS_CREATE, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('firstName').notEmpty().withMessage('First name is required'),
  body('lastName').notEmpty().withMessage('Last name is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const { customerId } = req.params;
    const { firstName, lastName, position, email, phone, mobile, isPrimary } = req.body;

    // Check if customer exists
    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'create_contact'))) return;

    const contact = await prisma.crmContact.create({
      data: {
        customerId,
        firstName,
        lastName,
        position,
        email,
        phone,
        mobile,
        isPrimary: isPrimary || false
      }
    });

    // If this is set as primary, update customer's primary contact
    if (isPrimary) {
      await prisma.crmContact.updateMany({
        where: { customerId, isPrimary: true, NOT: { id: contact.id } },
        data: { isPrimary: false }
      });
      await prisma.crmCustomer.update({
        where: { id: customerId },
        data: { primaryContactId: contact.id }
      });
    }

    res.status(201).json({
      success: true,
      data: contact
    });
  } catch (error) {
    console.error('Add CRM contact error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Update CRM contact
// @route   PUT /api/crm/customers/:customerId/contacts/:contactId
// @access  Private/CRM or Sales Customer Edit Access
router.put('/customers/:customerId/contacts/:contactId', protect, requireAnyFeatureAccess([FEATURES.CRM_CONTACTS_EDIT, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), [
  body('firstName').notEmpty().withMessage('First name is required'),
  body('lastName').notEmpty().withMessage('Last name is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const { customerId, contactId } = req.params;
    const { firstName, lastName, position, email, phone, mobile, isPrimary } = req.body;

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: customerOwnershipSelect
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'update_contact'))) return;

    const existingContact = await prisma.crmContact.findFirst({
      where: { id: contactId, customerId }
    });

    if (!existingContact) {
      res.status(404).json({
        success: false,
        error: 'Contact not found'
      });
      return;
    }

    if (isPrimary) {
      await prisma.crmContact.updateMany({
        where: { customerId, isPrimary: true, NOT: { id: contactId } },
        data: { isPrimary: false }
      });
    }

    const contact = await prisma.crmContact.update({
      where: { id: contactId },
      data: {
        firstName,
        lastName,
        position,
        email,
        phone,
        mobile,
        isPrimary: Boolean(isPrimary),
        isActive: true
      }
    });

    if (isPrimary) {
      await prisma.crmCustomer.update({
        where: { id: customerId },
        data: { primaryContactId: contact.id }
      });
    } else if (existingContact.isPrimary) {
      await prisma.crmCustomer.update({
        where: { id: customerId },
        data: { primaryContactId: null }
      });
    }

    res.json({
      success: true,
      data: contact
    });
  } catch (error) {
    console.error('Update CRM contact error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Soft delete CRM contact
// @route   DELETE /api/crm/customers/:customerId/contacts/:contactId
// @access  Private/CRM or Sales Customer Edit Access
router.delete('/customers/:customerId/contacts/:contactId', protect, requireAnyFeatureAccess([FEATURES.CRM_CONTACTS_DELETE, FEATURES.SALES_CUSTOMERS_EDIT], FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const { customerId, contactId } = req.params;

    const customer = await prisma.crmCustomer.findUnique({
      where: { id: customerId },
      select: { ...customerOwnershipSelect, primaryContactId: true }
    });
    if (!(await ensureOwnershipOrDeny(req, res, customer, 'delete_contact'))) return;

    const existingContact = await prisma.crmContact.findFirst({
      where: { id: contactId, customerId }
    });

    if (!existingContact) {
      res.status(404).json({
        success: false,
        error: 'Contact not found'
      });
      return;
    }

    const contact = await prisma.crmContact.update({
      where: { id: contactId },
      data: {
        isActive: false,
        isPrimary: false
      }
    });

    if (customer?.primaryContactId === contactId) {
      await prisma.crmCustomer.update({
        where: { id: customerId },
        data: { primaryContactId: null }
      });
    }

    res.json({
      success: true,
      data: contact
    });
  } catch (error) {
    console.error('Delete CRM contact error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== CRM LEADS ====================

// @desc    Get all CRM leads
// @route   GET /api/crm/leads
// @access  Private/CRM Workspace
router.get('/leads', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.CRM_LEADS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const skip = (page - 1) * limit;
    const status = req.query.status as string;
    const source = req.query.source as string;

    // Build where clause
    let whereClause: any = {};
    
    if (status) whereClause.status = status;
    if (source) whereClause.source = source;

    const leads = await prisma.crmLead.findMany({
      where: whereClause,
      skip,
      take: limit,
      include: {
        customer: {
          select: {
            id: true,
            companyName: true,
            customerType: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    const total = await prisma.crmLead.count({ where: whereClause });

    res.json({
      success: true,
      data: leads,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get CRM leads error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Create new CRM lead
// @route   POST /api/crm/leads
// @access  Private/CRM Workspace
router.post('/leads', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.CRM_LEADS_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('companyName').notEmpty().withMessage('Company name is required'),
  body('contactName').notEmpty().withMessage('Contact name is required'),
  body('source').notEmpty().withMessage('Source is required'),
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
      return;
    }

    const {
      customerId,
      source,
      status,
      score,
      companyName,
      contactName,
      email,
      phone,
      notes,
      assignedTo,
      expectedValue,
      probability
    } = req.body;

    if (customerId) {
      const customer = await prisma.crmCustomer.findUnique({ where: { id: customerId }, select: customerOwnershipSelect });
      if (!await ensureOwnershipOrDeny(req, res, customer, 'lead-create')) return;
    }
    const lead = await prisma.crmLead.create({
      data: {
        customerId,
        source,
        status: status || 'New',
        score: score || 0,
        companyName,
        contactName,
        email,
        phone,
        notes,
        assignedTo,
        expectedValue: expectedValue ? parseFloat(expectedValue) : null,
        probability: probability || 0
      },
      include: {
        customer: {
          select: {
            id: true,
            companyName: true,
            customerType: true
          }
        }
      }
    });

    res.status(201).json({
      success: true,
      data: lead
    });
  } catch (error) {
    console.error('Create CRM lead error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== CRM POTENTIAL PROJECTS ====================

router.get('/potential-projects', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.CRM_POTENTIAL_PROJECTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response): Promise<void> => {
  try {
    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
    const skip = (page - 1) * limit;
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || '').trim();
    const sellerId = String(req.query.sellerId || '').trim();
    const workType = String(req.query.workType || '').trim();
    const scope = String(req.query.scope || '').trim();
    const canManage = await canManageCrmPipeline(req);

    const where: any = { isActive: true, partnerRevision: null };
    if (typeof req.query.customerId === 'string' && req.query.customerId) where.customerId = req.query.customerId;
    if (status) where.status = status;
    if (scope === 'pipeline') where.status = { notIn: ['برنده شده', 'از دست رفته'], ...(status ? { equals: status } : {}) };
    if (workType) where.workType = workType;
    if (sellerId && canManage) where.responsibleSellerId = sellerId;
    if (scope === 'mine' || (!canManage && req.user?.role !== 'ADMIN')) where.responsibleSellerId = req.user.id;
    if (search) {
      where.AND = [ordinaryProjectSearch(search)];
    }

    const [projects, total] = await Promise.all([
      prisma.crmPotentialProject.findMany({
        where,
        skip,
        take: limit,
        include: projectInclude,
        orderBy: { updatedAt: 'desc' }
      }),
      prisma.crmPotentialProject.count({ where })
    ]);

    res.json({
      success: true,
      data: projects.map(ordinaryCrmResponse),
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      permissions: { canManage }
    });
  } catch (error) {
    console.error('Get CRM potential projects error:', error);
    res.status(500).json({ success: false, error: 'خطا در دریافت پروژه‌های احتمالی' });
  }
});

router.get('/potential-projects/:id', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.CRM_POTENTIAL_PROJECTS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response): Promise<void> => {
  try {
    const project = await ensureProjectAccessOrDeny(req, res, req.params.id);
    if (!project) return;
    const showEvidence = await hasFeaturePermission(req.user, [FEATURES.CRM_FOLLOW_UPS_VIEW], 'view') &&
      !await prisma.partnerProfile.findUnique({ where: { userId: req.user.id }, select: { id: true } });

    const [followUps, nextActions, timeline] = await Promise.all([
      prisma.crmFollowUpReport.findMany({
        where: { potentialProjectId: project.id },
        include: { ...followUpInclude, attachments: showEvidence ? followUpAttachmentInclude : false },
        orderBy: { happenedAt: 'desc' },
        take: 25
      }),
      prisma.crmNextAction.findMany({
        where: { potentialProjectId: project.id },
        include: nextActionInclude,
        orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
        take: 25
      }),
      prisma.crmTimelineEvent.findMany({
        where: { potentialProjectId: project.id },
        include: {
          actor: { select: { id: true, firstName: true, lastName: true, username: true } }
        },
        orderBy: { createdAt: 'desc' },
        take: 30
      })
    ]);

    res.json({ success: true, data: { project: ordinaryCrmResponse(project),
      followUps: followUps.map(ordinaryCrmResponse), nextActions: nextActions.map(ordinaryCrmResponse), timeline } });
  } catch (error) {
    console.error('Get CRM potential project error:', error);
    res.status(500).json({ success: false, error: 'خطا در دریافت جزئیات پروژه احتمالی' });
  }
});

router.post('/potential-projects', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.CRM_POTENTIAL_PROJECTS_CREATE, FEATURE_PERMISSIONS.EDIT), [
  body('customerId').notEmpty().withMessage('انتخاب مخاطب/مشتری الزامی است'),
  body('title').notEmpty().withMessage('عنوان پروژه الزامی است'),
  body('responsibleSellerId').notEmpty().withMessage('فروشنده مسئول الزامی است'),
  body('status').notEmpty().withMessage('وضعیت پروژه الزامی است'),
  body('workType').notEmpty().withMessage('نوع کار/معامله الزامی است')
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      return;
    }

    const canManage = await canManageCrmPipeline(req);
    const responsibleSellerId = String(req.body.responsibleSellerId);
    if (responsibleSellerId !== req.user.id && req.user.role !== 'ADMIN' && !canManage) {
      res.status(403).json({ success: false, error: 'فقط مدیر CRM می‌تواند پروژه را برای فروشنده دیگری ثبت کند.' });
      return;
    }

    const project = await createOrdinaryCrmProject(prisma, { actorId: req.user.id, responsibleSellerId,
      data: {
          customerId: req.body.customerId,
          title: String(req.body.title).trim(),
          status: String(req.body.status || 'جدید'),
          workType: String(req.body.workType),
          address: normalizeNullableText(req.body.address),
          estimatedValue: parseOptionalDecimal(req.body.estimatedValue),
          probability: parseOptionalInt(req.body.probability),
          expectedCloseDate: parseOptionalDate(req.body.expectedCloseDate),
          description: normalizeNullableText(req.body.description),
          source: normalizeNullableText(req.body.source)
      } });

    if (!project) {
      res.status(404).json({ success: false, error: 'مخاطب یا فروشنده داخلی فعال پیدا نشد.' });
      return;
    }

    res.status(201).json({ success: true, data: ordinaryCrmResponse(project) });
  } catch (error) {
    console.error('Create CRM potential project error:', error);
    res.status(500).json({ success: false, error: 'خطا در ایجاد پروژه احتمالی' });
  }
});

router.put('/potential-projects/:id', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.CRM_POTENTIAL_PROJECTS_EDIT, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const project = await ensureProjectAccessOrDeny(req, res, req.params.id);
    if (!project) return;

    const data: any = {
      title: req.body.title !== undefined ? String(req.body.title).trim() : undefined,
      status: req.body.status !== undefined ? String(req.body.status) : undefined,
      workType: req.body.workType !== undefined ? String(req.body.workType) : undefined,
      address: req.body.address !== undefined ? normalizeNullableText(req.body.address) : undefined,
      estimatedValue: req.body.estimatedValue !== undefined ? parseOptionalDecimal(req.body.estimatedValue) : undefined,
      probability: req.body.probability !== undefined ? parseOptionalInt(req.body.probability) : undefined,
      expectedCloseDate: req.body.expectedCloseDate !== undefined ? parseOptionalDate(req.body.expectedCloseDate) : undefined,
      description: req.body.description !== undefined ? normalizeNullableText(req.body.description) : undefined,
      source: req.body.source !== undefined ? normalizeNullableText(req.body.source) : undefined,
      lostReason: req.body.lostReason !== undefined ? normalizeNullableText(req.body.lostReason) : undefined,
      dormantReason: req.body.dormantReason !== undefined ? normalizeNullableText(req.body.dormantReason) : undefined,
      revisitDate: req.body.revisitDate !== undefined ? parseOptionalDate(req.body.revisitDate) : undefined,
      wonSalesContractId: req.body.wonSalesContractId !== undefined ? normalizeNullableText(req.body.wonSalesContractId) : undefined
    };

    if (data.status === 'از دست رفته' && !data.lostReason && !project.lostReason) {
      res.status(400).json({ success: false, error: 'ثبت دلیل از دست رفتن پروژه الزامی است.' });
      return;
    }
    if (data.status === 'راکد' && !data.dormantReason && !project.dormantReason) {
      res.status(400).json({ success: false, error: 'ثبت دلیل راکد شدن پروژه الزامی است.' });
      return;
    }
    if (data.status === 'برنده شده' && !data.wonSalesContractId && !project.wonSalesContractId) {
      res.status(400).json({ success: false, error: 'پروژه فقط با اتصال به قرارداد فروش می‌تواند برنده شده شود.' });
      return;
    }

    Object.keys(data).forEach((key) => data[key] === undefined && delete data[key]);

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.crmPotentialProject.update({
        where: { id: project.id },
        data,
        include: projectInclude
      });

      await tx.crmTimelineEvent.create({
        data: {
          customerId: next.customerId,
          potentialProjectId: next.id,
          actorId: req.user.id,
          eventType: 'updated',
          title: 'به‌روزرسانی پروژه احتمالی',
          description: next.status !== project.status ? `تغییر وضعیت از ${project.status} به ${next.status}` : next.title
        }
      });

      return next;
    });

    res.json({ success: true, data: ordinaryCrmResponse(updated) });
  } catch (error) {
    console.error('Update CRM potential project error:', error);
    res.status(500).json({ success: false, error: 'خطا در به‌روزرسانی پروژه احتمالی' });
  }
});

router.put('/potential-projects/:id/reassign', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN, FEATURE_PERMISSIONS.EDIT), [
  body('responsibleSellerId').notEmpty().withMessage('فروشنده مسئول جدید الزامی است'),
  body('reason').notEmpty().withMessage('دلیل تغییر مسئول الزامی است')
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      return;
    }

    const project = await ensureProjectAccessOrDeny(req, res, req.params.id);
    if (!project) return;

    const canReassign = req.user?.role === 'ADMIN' || await canManageCrmPipeline(req);
    if (!canReassign) {
      res.status(403).json({ success: false, error: 'فقط مدیر CRM یا مدیر سیستم می‌تواند مسئول پروژه را تغییر دهد.' });
      return;
    }

    const reassigned = await reassignOrdinaryCrmProject(prisma, { projectId: project.id,
      nextSellerId: String(req.body.responsibleSellerId), actorId: req.user.id, reason: String(req.body.reason) });
    if (!reassigned.ok) {
      if (reassigned.code === 'DESTINATION_NOT_FOUND' || reassigned.code === 'NOT_FOUND') {
        res.status(404).json({ success: false, error: 'پروژه یا فروشنده جدید پیدا نشد یا غیرفعال است.' });
      } else if (reassigned.code === 'FORBIDDEN') {
        res.status(403).json({ success: false, error: 'اختیار جاری تغییر مسئول پروژه وجود ندارد.' });
      } else res.status(409).json({ success: false, error: 'مسئول پروژه هم‌زمان تغییر کرده است.' });
      return;
    }

    res.json({ success: true, data: ordinaryCrmResponse(reassigned.project) });
  } catch (error) {
    console.error('Reassign CRM potential project error:', error);
    res.status(500).json({ success: false, error: 'خطا در تغییر مسئول پروژه احتمالی' });
  }
});

// ==================== CRM FOLLOW-UPS AND NEXT ACTIONS ====================

const followUpReadAccess = [protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW),
  requireFeatureAccess(FEATURES.CRM_FOLLOW_UPS_VIEW, FEATURE_PERMISSIONS.VIEW)];
const followUpEditAccess = [requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT),
  requireFeatureAccess(FEATURES.CRM_FOLLOW_UPS_CREATE, FEATURE_PERMISSIONS.EDIT)];
const hasPartnerProfile = (database: Prisma.TransactionClient, id: string) =>
  database.partnerProfile.findUnique({ where: { userId: id }, select: { id: true } });

type FollowUpActor = LockedCrmActor & { firstName: string; lastName: string; username: string };

export async function lockFollowUpReviewActor(tx: Prisma.TransactionClient, actorId: string, action: 'review' | 'correct') {
  const [actor] = await tx.$queryRaw<FollowUpActor[]>`
    SELECT id, role::text AS role, "isActive", "firstName", "lastName", username FROM users WHERE id = ${actorId} FOR UPDATE`;
  if (!actor?.isActive || await hasPartnerProfile(tx, actor.id)) return null;
  const managedFeature = FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN;
  const viewFeature = FEATURES.CRM_FOLLOW_UPS_VIEW;
  const createFeature = FEATURES.CRM_FOLLOW_UPS_CREATE;
  await lockCrmPermissionRows(tx, actor, [managedFeature, viewFeature, ...(action === 'correct' ? [createFeature] : [])]);
  const currentAccess = await getEffectiveUserAccess(tx, { userId: actor.id, userRole: actor.role });
  const workspace = currentAccess.workspaces.find(item => item.workspace === WORKSPACES.CRM)?.permission;
  const canEdit = workspace === 'edit' || workspace === 'admin';
  const canView = (canEdit || workspace === 'view') && currentAccess.features.some(item => item.feature === viewFeature);
  if (!canView || (action === 'correct' && (!canEdit ||
    !currentAccess.features.some(item => item.feature === createFeature && item.permission !== 'view')))) return null;
  const canManage = await hasFeaturePermission(actor, [managedFeature], 'edit', tx);
  return action === 'review' && !canManage ? null : { actor, canManage };
}

const followUpHistoryResponse = <T extends { reviewState: { revision: number; pendingAt: Date | null } | null }>(
  { reviewState, ...report }: T,
) => ({ ...ordinaryCrmResponse(report), ...visibleFollowUpReviewState(reviewState) });

router.use('/cancelled-sale-relationship-reviews', createCrmCancelledSaleRelationshipReviews({
  canReadQueue: async req => Boolean(req.user && !await hasPartnerProfile(prisma, req.user.id) && await canManageCrmPipeline(req)),
  lockReviewActor: (tx, actorId) => lockFollowUpReviewActor(tx, actorId, 'review'),
}));

router.get('/follow-up-contacts/:id', ...followUpReadAccess, async (req: any, res: Response): Promise<void> => {
  try {
    if (await hasPartnerProfile(prisma, req.user.id)) {
      res.status(403).json({ success: false, error: 'گزارش پیگیری در بخش فروش همکاری در دسترس است.' });
      return;
    }
    const canManage = await canManageCrmPipeline(req);
    const readScope = canManage ? null : await ordinaryCustomerDirectoryReadScope(req);
    const contact = await prisma.crmCustomer.findFirst({
      where: {
        id: req.params.id, partnerOwnerProfileId: null, activeCard: { isNot: null },
        ...(!canManage && { OR: [
          ...(readScope ? [readScope] : []),
          { ownerUserId: req.user.id },
          { ownerUserId: null, createdBy: req.user.id },
          { potentialProjects: { some: { responsibleSellerId: req.user.id, partnerRevision: null } } },
        ] }),
      },
      select: { id: true, firstName: true, lastName: true, companyName: true, ...crmRelationshipSelect(prisma) },
    });
    if (!contact) {
      res.status(404).json({ success: false, error: 'مخاطب در دسترس نیست.' });
      return;
    }
    const { salesContracts, relationshipStage, ...identity } = contact;
    res.json({ success: true, data: { ...identity, relationshipStage: effectiveCrmRelationshipStage({ relationshipStage, salesContracts }) } });
  } catch (error) {
    console.error('Get CRM follow-up contact failed:', error);
    res.status(500).json({ success: false, error: 'دریافت اطلاعات مخاطب انجام نشد.' });
  }
});

const ordinaryFollowUpActor = registerFollowUpMediaRoutes(router, {
  canManage: canManageCrmPipeline,
  readScope: ordinaryFollowUpScope,
  lockReviewer: async (tx, actorId) => Boolean((await lockFollowUpReviewActor(tx, actorId, 'review'))?.canManage),
});

router.get('/follow-ups', ...followUpReadAccess, async (req: any, res: Response): Promise<void> => {
  try {
    if (await hasPartnerProfile(prisma, req.user.id)) {
      res.status(403).json({ success: false, error: 'گزارش پیگیری در بخش فروش همکاری در دسترس است.' });
      return;
    }
    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 20, 1), 100);
    const skip = (page - 1) * limit;
    const canManage = await canManageCrmPipeline(req);
    const pending = req.query.review === 'pending';
    if (pending && !canManage) {
      res.status(403).json({ success: false, error: 'دسترسی به صف بررسی پیگیری‌ها وجود ندارد.' });
      return;
    }
    const where = ordinaryFollowUpScope(req.user.id, canManage);
    if (req.query.customerId) where.customerId = String(req.query.customerId);
    if (req.query.potentialProjectId) where.potentialProjectId = String(req.query.potentialProjectId);
    if (pending) where.reviewState = { is: { pendingAt: { not: null } } };

    const [followUps, total] = await Promise.all([
      prisma.crmFollowUpReport.findMany({
        where,
        include: { ...followUpInclude, reviewState: followUpReviewStateSelect },
        skip,
        take: limit,
        orderBy: pending ? [{ reviewState: { pendingAt: 'asc' } }, { id: 'asc' }] : [{ happenedAt: 'desc' }, { id: 'asc' }]
      }),
      prisma.crmFollowUpReport.count({ where })
    ]);

    res.json({ success: true, data: followUps.map(followUpHistoryResponse), permissions: { canReview: canManage },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    console.error('Get CRM follow-ups error:', error);
    res.status(500).json({ success: false, error: 'خطا در دریافت گزارش‌های پیگیری' });
  }
});

router.get('/follow-ups/:id', ...followUpReadAccess, async (req: any, res: Response): Promise<void> => {
  try {
    if (await hasPartnerProfile(prisma, req.user.id)) {
      res.status(403).json({ success: false, error: 'گزارش پیگیری در بخش فروش همکاری در دسترس است.' });
      return;
    }
    const canManage = await canManageCrmPipeline(req);
    const record = await prisma.crmFollowUpReport.findFirst({
      where: { id: req.params.id, ...ordinaryFollowUpScope(req.user.id, canManage) },
      include: { ...followUpInclude, attachments: followUpAttachmentInclude, reviewState: followUpReviewStateSelect, ...followUpReviewHistory,
        customer: { select: { ...followUpInclude.customer.select, ...crmRelationshipSelect(prisma), relationshipStageVersion: true } } },
    });
    if (!record) {
      res.status(404).json({ success: false, error: 'گزارش پیگیری پیدا نشد.' });
      return;
    }
    const { salesContracts, ...contact } = record.customer;
    const effectiveContact = { ...contact, relationshipStage: effectiveCrmRelationshipStage({ ...contact, salesContracts }) };
    const report = followUpHistoryResponse({ ...record, customer: effectiveContact });
    res.json({ success: true, data: { ...report, canReview: canManage && report.reviewStatus !== 'REVIEWED',
      canCorrect: record.sellerId === req.user.id, canWithdraw: canManage,
      canApplyAssessment: canApplyFollowUpAssessment(effectiveContact) } });
  } catch (error) {
    console.error('Get CRM follow-up error:', error);
    res.status(500).json({ success: false, error: 'خطا در دریافت گزارش پیگیری' });
  }
});

type FollowUpWriteResult =
  | { status: 201; data: unknown }
  | { status: 403 | 404 | 409; code: string; error: string };

const followUpRevisionConflict = { status: 409, code: 'FOLLOW_UP_REVIEW_STALE',
  error: 'نسخه یا وضعیت بررسی گزارش تغییر کرده است. گزارش را دوباره باز کنید.' } as const;
const followUpStageConflict = { status: 409, code: 'FOLLOW_UP_RELATIONSHIP_STALE',
  error: 'سطح فعلی مخاطب تغییر کرده است. گزارش را دوباره باز کنید.' } as const;
const followUpWriteForbidden = { status: 403, code: 'FOLLOW_UP_REVIEW_FORBIDDEN',
  error: 'مجوز انجام این عملیات برای این گزارش وجود ندارد.' } as const;
const followUpNotFound = { status: 404, code: 'FOLLOW_UP_NOT_FOUND', error: 'گزارش پیگیری پیدا نشد.' } as const;

const mutateFollowUpHistory = (actorId: string, reportId: string, input:
  | { action: 'review'; data: ReturnType<typeof followUpReviewInput.parse> }
  | { action: 'correct'; data: ReturnType<typeof followUpCorrectionInput.parse> },
): Promise<FollowUpWriteResult> => prisma.$transaction(async tx => {
  if (!await lockFollowUpReviewContext(tx, reportId)) return followUpNotFound;
  const access = await lockFollowUpReviewActor(tx, actorId, input.action);
  if (!access) return followUpWriteForbidden;
  const record = await tx.crmFollowUpReport.findFirst({
    where: { id: reportId, ...ordinaryFollowUpScope(actorId, access.canManage) },
    select: { sellerId: true, reviewState: followUpReviewStateSelect,
      customer: { select: { id: true, partnerOwnerProfileId: true, ...crmRelationshipSelect(tx), relationshipStageVersion: true } } },
  });
  if (!record) return followUpNotFound;
  const { actor } = access;
  const witness = { id: actor.id, firstName: actor.firstName, lastName: actor.lastName, username: actor.username };
  const { revision, reviewStatus } = visibleFollowUpReviewState(record.reviewState);
  if (input.action === 'correct' && record.sellerId !== actorId) return followUpWriteForbidden;
  if (revision !== input.data.revision || (input.action === 'review' && reviewStatus === 'REVIEWED')) return followUpRevisionConflict;

  if (input.action === 'correct') {
    const correction = await tx.crmFollowUpCorrection.create({
      data: { reportId, revision: revision + 1, author: witness, text: input.data.text },
    });
    const pendingAt = correction.createdAt;
    await tx.crmFollowUpReviewState.upsert({
      where: { reportId },
      create: { reportId, revision: correction.revision, pendingAt },
      update: { revision: correction.revision, pendingAt },
    });
    return { status: 201, data: correction };
  }

  const { assessedStage, applyToRelationship, relationshipStageVersion } = input.data;
  if (applyToRelationship) {
    if (record.customer.relationshipStageVersion !== relationshipStageVersion ||
      !canApplyFollowUpAssessment({
        ...record.customer, relationshipStage: effectiveCrmRelationshipStage(record.customer),
      })) return followUpStageConflict;
    await tx.crmCustomer.update({
      where: { id: record.customer.id },
      data: { relationshipStage: assessedStage, relationshipStageVersion: { increment: 1 } },
    });
  }
  const review = await tx.crmFollowUpReview.create({
    data: { reportId, revision, reviewer: witness, assessedStage, appliedToRelationship: applyToRelationship },
  });
  await tx.crmFollowUpReviewState.upsert({
    where: { reportId }, create: { reportId, revision }, update: { pendingAt: null },
  });
  return { status: 201, data: review };
});

router.post('/follow-ups/:id/reviews', ...followUpReadAccess, async (req: any, res: Response): Promise<void> => {
  try {
    if (!await canManageCrmPipeline(req) || await hasPartnerProfile(prisma, req.user.id)) {
      res.status(403).json({ success: false, ...followUpWriteForbidden });
      return;
    }
    const input = followUpReviewInput.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ success: false, error: 'اطلاعات ارزیابی گزارش معتبر نیست.' });
      return;
    }
    const result = await mutateFollowUpHistory(req.user.id, req.params.id, { action: 'review', data: input.data });
    res.status(result.status).json({ success: result.status === 201, ...result });
  } catch (error) {
    console.error('Review CRM follow-up error:', error);
    res.status(500).json({ success: false, error: 'خطا در ثبت بررسی گزارش پیگیری' });
  }
});

router.post('/follow-ups/:id/corrections', ...followUpReadAccess, ...followUpEditAccess, async (req: any, res: Response): Promise<void> => {
  try {
    const input = followUpCorrectionInput.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ success: false, error: 'متن اصلاحیه گزارش معتبر نیست.' });
      return;
    }
    const result = await mutateFollowUpHistory(req.user.id, req.params.id, { action: 'correct', data: input.data });
    res.status(result.status).json({ success: result.status === 201, ...result });
  } catch (error) {
    console.error('Correct CRM follow-up error:', error);
    res.status(500).json({ success: false, error: 'خطا در ثبت اصلاحیه گزارش پیگیری' });
  }
});

router.post('/follow-ups', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.CRM_FOLLOW_UPS_CREATE, FEATURE_PERMISSIONS.EDIT), ordinaryFollowUpActor, [
  body('mode').optional().equals('quick'),
  body('customerId').notEmpty().withMessage('انتخاب مخاطب/مشتری الزامی است'),
  body('communicationType').isString().bail().trim().notEmpty().withMessage('نوع ارتباط الزامی است'),
  body('workType').if((_value, { req }) => req.body.mode !== 'quick').notEmpty().withMessage('نوع کار/معامله الزامی است'),
  body('happenedAt').if((_value, { req }) => req.body.mode !== 'quick').notEmpty().withMessage('زمان پیگیری الزامی است'),
  body('summary').if((_value, { req }) => req.body.mode !== 'quick').isString().bail().trim().notEmpty().withMessage('خلاصه اتفاقات الزامی است'),
  body('outcome').if((_value, { req }) => req.body.mode !== 'quick').isString().bail().trim().notEmpty().withMessage('نتیجه پیگیری الزامی است')
], async (req: any, res: Response): Promise<void> => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      res.status(400).json({ success: false, error: 'Validation failed', details: errors.array() });
      return;
    }

    const quick = req.body.mode === 'quick';
    const hasNextAction = req.body.hasNextAction !== false;
    const next = req.body.nextAction;
    const happenedAt = parseOptionalDate(req.body.happenedAt);
    const dueAt = parseOptionalDate(next?.dueAt);
    const summary = normalizeNullableText(req.body.summary) ?? '';
    const outcome = normalizeNullableText(req.body.outcome) ?? '';
    const instructions = typeof next?.instructions === 'string' ? next.instructions.trim() : '';
    const nextTitle = quick ? instructions.slice(0, 180) : normalizeNullableText(next?.title);
    const nextCommunication = quick ? normalizeNullableText(next?.communicationType) ?? req.body.communicationType : next?.communicationType;
    if (hasNextAction && (!nextTitle || !dueAt || !nextCommunication || !instructions)) {
      res.status(400).json({ success: false, error: 'اقدام بعدی برای پیگیری فعال الزامی است.' });
      return;
    }
    if (quick && ((req.body.happenedAt && !happenedAt) || (req.body.summary != null && typeof req.body.summary !== 'string')
      || (req.body.workType != null && typeof req.body.workType !== 'string')
      || summary.length > 10_000 || instructions.length > 10_000)) {
      res.status(400).json({ success: false, error: 'زمان و متن گزارش پیگیری را بررسی کنید.' });
      return;
    }

    let project: any = null;
    if (req.body.potentialProjectId) {
      project = await ensureProjectAccessOrDeny(req, res, String(req.body.potentialProjectId));
      if (!project) return;
      if (project.customerId !== String(req.body.customerId)) {
        res.status(400).json({ success: false, error: 'پروژه احتمالی به مخاطب انتخاب‌شده تعلق ندارد.' });
        return;
      }
    }
    const stagedMedia = await prepareFollowUpMedia(req.body.attachmentTokens, req.user.id);
    if (!summary && !stagedMedia.some(media => media.file.kind === 'AUDIO')) {
      res.status(400).json({ success: false, error: 'یادداشت یا خلاصه صوتی پیگیری را وارد کنید.' });
      return;
    }
    const report = await prisma.$transaction(async (tx) => {
      const customerId = String(req.body.customerId);
      await tx.$queryRaw`SELECT id FROM crm_customers WHERE id = ${customerId} FOR UPDATE`;
      if (project) await tx.$queryRaw`SELECT id FROM crm_potential_projects WHERE id = ${project.id} FOR UPDATE`;
      await assertOrdinaryCustomerCreator(tx, req.user.id);
      const actor = await tx.user.findUnique({ where: { id: req.user.id }, select: { id: true, role: true, isActive: true } });
      if (!actor?.isActive) return false;
      await lockCrmPermissionRows(tx, actor, [FEATURES.CRM_FOLLOW_UPS_CREATE, FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN]);
      if (!await hasCurrentWorkspaceEdit(tx, actor, WORKSPACES.CRM) || !await resolveAnyFeaturePermission(tx,
        { ...req.user, ...actor }, [FEATURES.CRM_FOLLOW_UPS_CREATE], FEATURE_PERMISSIONS.EDIT)) return false;
      const canManage = actor.role === 'ADMIN' ||
        await hasFeaturePermission(actor, [FEATURES.CRM_POTENTIAL_PROJECTS_REASSIGN], 'edit', tx);
      if (project) {
        project = await tx.crmPotentialProject.findFirst({
          where: { id: project.id, partnerRevision: null, customerId,
            ...(canManage ? {} : { responsibleSellerId: actor.id }) },
          select: { id: true, customerId: true, workType: true, responsibleSellerId: true },
        });
        if (!project) return null;
      }
      const workType = quick && project ? project.workType : normalizeNullableText(req.body.workType);
      const contactScope = canManage ? {} : customerScopeForActor({
        userId: actor.id, role: actor.role, canAssignOwner: false,
      });
      const customer = project ? { id: project.customerId } : await tx.crmCustomer.findFirst({
        where: {
          ...contactScope, id: customerId, partnerOwnerProfileId: null,
          activeCard: { isNot: null },
        },
        select: { id: true },
      });
      if (!customer) return null;
      const created = await tx.crmFollowUpReport.create({
        data: {
          customerId: customer.id,
          potentialProjectId: project?.id || null,
          sellerId: req.user.id,
          reviewState: { create: { revision: 1, pendingAt: new Date() } },
          communicationType: String(req.body.communicationType),
          workType,
          happenedAt: happenedAt ?? new Date(),
          summary,
          outcome,
          hasNextAction,
          noNextActionReason: hasNextAction ? null : normalizeNullableText(req.body.noNextActionReason)
        },
        select: { id: true }
      });
      await bindFollowUpMedia(tx, created.id, stagedMedia);

      if (hasNextAction) {
        await tx.crmNextAction.create({
          data: {
            customerId: customer.id,
            potentialProjectId: project?.id || null,
            followUpReportId: created.id,
            assignedToId: project?.responsibleSellerId || req.user.id,
            title: nextTitle!,
            communicationType: String(nextCommunication),
            workType: quick ? workType : normalizeNullableText(next.workType || req.body.workType),
            dueAt: dueAt!,
            instructions
          }
        });
      }

      await tx.crmTimelineEvent.create({
        data: {
          customerId: customer.id,
          potentialProjectId: project?.id || null,
          actorId: req.user.id,
          eventType: 'follow_up',
          title: 'ثبت گزارش پیگیری',
          description: outcome || summary || null
        }
      });

      return created;
    });

    if (report === false) {
      res.status(403).json({ success: false, error: 'مجوز ثبت گزارش پیگیری وجود ندارد.' });
      return;
    }
    if (!report) {
      res.status(404).json({ success: false, error: 'مخاطب یا پروژه برای ثبت پیگیری در دسترس نیست.' });
      return;
    }
    const fullReport = await prisma.crmFollowUpReport.findUnique({
      where: { id: report.id },
      include: followUpInclude
    });

    res.status(201).json({ success: true, data: fullReport ? ordinaryCrmResponse(fullReport) : null });
  } catch (error) {
    if (error instanceof FollowUpMediaInputError || error instanceof PartnerCustomerRouteRequiredError) {
      res.status(error instanceof FollowUpMediaInputError ? 400 : 403).json({ success: false, error: error.message });
      return;
    }
    console.error('Create CRM follow-up error:', error);
    res.status(500).json({ success: false, error: 'خطا در ثبت گزارش پیگیری' });
  }
});

router.get('/next-actions', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.CRM_NEXT_ACTIONS_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response): Promise<void> => {
  try {
    const canManage = await canManageCrmPipeline(req);
    const where: any = { ...ordinaryCrmRelatedVisibility };
    if (req.query.status) where.status = String(req.query.status);
    if (req.query.due === 'overdue') {
      const startOfToday = new Date();
      startOfToday.setHours(0, 0, 0, 0);
      where.status = 'باز';
      where.dueAt = { lt: startOfToday };
    }
    if (req.query.customerId) where.customerId = String(req.query.customerId);
    if (req.query.potentialProjectId) where.potentialProjectId = String(req.query.potentialProjectId);
    if (!canManage && req.user?.role !== 'ADMIN') where.assignedToId = req.user.id;

    const page = Math.max(parseInt(req.query.page as string) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit as string) || 100, 1), 100);
    const [actions, total] = await Promise.all([prisma.crmNextAction.findMany({
      where,
      include: nextActionInclude,
      orderBy: [{ status: 'asc' }, { dueAt: 'asc' }],
      skip: (page - 1) * limit,
      take: limit
    }), prisma.crmNextAction.count({ where })]);

    res.json({ success: true, data: actions.map(ordinaryCrmResponse), pagination: { page, limit, total, pages: Math.ceil(total / limit) } });
  } catch (error) {
    console.error('Get CRM next actions error:', error);
    res.status(500).json({ success: false, error: 'خطا در دریافت اقدام‌های بعدی' });
  }
});

router.put('/next-actions/:id/complete', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.EDIT), requireFeatureAccess(FEATURES.CRM_NEXT_ACTIONS_EDIT, FEATURE_PERMISSIONS.EDIT), async (req: any, res: Response): Promise<void> => {
  try {
    const action = await findOrdinaryCrmNextAction(prisma, req.params.id);
    if (!action) {
      res.status(404).json({ success: false, error: 'اقدام بعدی پیدا نشد.' });
      return;
    }
    if (req.user?.role !== 'ADMIN' && action.assignedToId !== req.user.id && !(await canManageCrmPipeline(req))) {
      res.status(403).json({ success: false, error: 'فقط مسئول اقدام، مدیر CRM یا مدیر سیستم می‌تواند آن را تکمیل کند.' });
      return;
    }

    const updated = await prisma.crmNextAction.update({
      where: { id: action.id },
      data: { status: 'انجام شده', completedAt: new Date(), completedBy: req.user.id },
      include: nextActionInclude
    });

    await prisma.crmTimelineEvent.create({
      data: {
        customerId: action.customerId,
        potentialProjectId: action.potentialProjectId,
        actorId: req.user.id,
        eventType: 'next_action_completed',
        title: 'تکمیل اقدام بعدی',
        description: action.title
      }
    });

    res.json({ success: true, data: ordinaryCrmResponse(updated) });
  } catch (error) {
    console.error('Complete CRM next action error:', error);
    res.status(500).json({ success: false, error: 'خطا در تکمیل اقدام بعدی' });
  }
});

// ==================== CRM DASHBOARD ====================

// @desc    Get CRM dashboard statistics
// @route   GET /api/crm/dashboard
// @access  Private/CRM Workspace
router.get('/dashboard', protect, requireWorkspaceAccess(WORKSPACES.CRM, WORKSPACE_PERMISSIONS.VIEW), requireFeatureAccess(FEATURES.CRM_DASHBOARD_VIEW, FEATURE_PERMISSIONS.VIEW), async (req: any, res: Response) => {
  try {
    const canManage = await canManageCrmPipeline(req);
    const now = new Date();
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const endOfToday = new Date(now);
    endOfToday.setHours(23, 59, 59, 999);
    const projectScope: any = { partnerRevision: null,
      ...(canManage || req.user?.role === 'ADMIN' ? {} : { responsibleSellerId: req.user.id }) };
    const actionScope: any = { ...ordinaryCrmRelatedVisibility,
      ...(canManage || req.user?.role === 'ADMIN' ? {} : { assignedToId: req.user.id }) };

    const [
      totalCustomers,
      activeCustomers,
      totalProjects,
      overdueActions,
      overdueCount,
      todayActions,
      upcomingActions,
      recentCustomers,
      recentProjects,
      projectsByStatus,
      projectsBySeller,
      wonProjects,
      lostProjects,
      dormantProjects,
      pipelineValue,
      recentTimeline
    ] = await Promise.all([
      prisma.crmCustomer.count({ where: { partnerOwnerProfileId: null } }),
      prisma.crmCustomer.count({ where: { status: 'Active', partnerOwnerProfileId: null } }),
      prisma.crmPotentialProject.count({ where: { isActive: true, ...projectScope } }),
      prisma.crmNextAction.findMany({
        where: { status: 'باز', dueAt: { lt: startOfToday }, ...actionScope },
        include: nextActionInclude,
        orderBy: { dueAt: 'asc' },
        take: 20
      }),
      prisma.crmNextAction.count({ where: { status: 'باز', dueAt: { lt: startOfToday }, ...actionScope } }),
      prisma.crmNextAction.findMany({
        where: { status: 'باز', dueAt: { gte: startOfToday, lte: endOfToday }, ...actionScope },
        include: nextActionInclude,
        orderBy: { dueAt: 'asc' },
        take: 20
      }),
      prisma.crmNextAction.findMany({
        where: { status: 'باز', dueAt: { gt: endOfToday }, ...actionScope },
        include: nextActionInclude,
        orderBy: { dueAt: 'asc' },
        take: 20
      }),
      prisma.crmCustomer.findMany({
        where: { partnerOwnerProfileId: null },
        take: 5,
        orderBy: { createdAt: 'desc' },
        include: {
          primaryContact: {
            select: {
              firstName: true,
              lastName: true
            }
          }
        }
      }),
      prisma.crmPotentialProject.findMany({
        where: { isActive: true, ...projectScope },
        take: 5,
        orderBy: { updatedAt: 'desc' },
        include: projectInclude
      }),
      prisma.crmPotentialProject.groupBy({
        by: ['status'],
        where: { isActive: true, ...projectScope },
        _count: { _all: true }
      }),
      prisma.crmPotentialProject.groupBy({
        by: ['responsibleSellerId'],
        where: { isActive: true, ...projectScope },
        _count: { _all: true }
      }),
      prisma.crmPotentialProject.count({ where: { isActive: true, status: 'برنده شده', ...projectScope } }),
      prisma.crmPotentialProject.count({ where: { isActive: true, status: 'از دست رفته', ...projectScope } }),
      prisma.crmPotentialProject.count({ where: { isActive: true, status: 'راکد', ...projectScope } }),
      prisma.crmPotentialProject.aggregate({
        where: { isActive: true, status: { notIn: ['برنده شده', 'از دست رفته'] }, ...projectScope },
        _sum: { estimatedValue: true }
      }),
      prisma.crmTimelineEvent.findMany({
        where: { ...ordinaryCrmRelatedVisibility,
          ...(projectScope.responsibleSellerId
            ? { potentialProject: { partnerRevision: null, responsibleSellerId: projectScope.responsibleSellerId } }
            : {}) },
        include: {
          actor: { select: { id: true, firstName: true, lastName: true, username: true } },
          customer: { select: { id: true, partnerOwnerProfileId: true, firstName: true, lastName: true, companyName: true } },
          potentialProject: { select: { id: true, customerTransferSnapshot: true, title: true, status: true } }
        },
        orderBy: { createdAt: 'desc' },
        take: 10
      })
    ]);

    const sellerIds = projectsBySeller.map((row) => row.responsibleSellerId).filter(Boolean);
    const sellers = sellerIds.length
      ? await prisma.user.findMany({
          where: { id: { in: sellerIds } },
          select: { id: true, firstName: true, lastName: true, username: true }
        })
      : [];
    const sellerMap = new Map(sellers.map((seller) => [seller.id, fullName(seller)]));

    res.json({
      success: true,
      data: {
        permissions: { canManage },
        customers: {
          total: totalCustomers,
          active: activeCustomers
        },
        projects: {
          total: totalProjects,
          byStatus: projectsByStatus.map((row) => ({ status: row.status, count: row._count._all })),
          bySeller: projectsBySeller.map((row) => ({
            sellerId: row.responsibleSellerId,
            sellerName: sellerMap.get(row.responsibleSellerId) || 'نامشخص',
            count: row._count._all
          })),
          won: wonProjects,
          lost: lostProjects,
          dormant: dormantProjects,
          estimatedPipelineValue: pipelineValue._sum.estimatedValue || 0
        },
        nextActions: {
          overdueCount,
          overdue: overdueActions.map(ordinaryCrmResponse),
          today: todayActions.map(ordinaryCrmResponse),
          upcoming: upcomingActions.map(ordinaryCrmResponse)
        },
        recentCustomers,
        recentProjects: recentProjects.map(ordinaryCrmResponse),
        recentTimeline: recentTimeline.map(ordinaryCrmResponse)
      }
    });
  } catch (error) {
    console.error('Get CRM dashboard error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

export default router;
