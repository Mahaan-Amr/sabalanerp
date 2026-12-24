import { loadHrAuthorizationSnapshot } from '../services/hrAuthorizationService';
import { evaluateHrAuthorization } from '../services/hrAuthorizationPolicy';
import { DuplicatePersonnelError, PersonnelRegistrationError, registerPersonnel } from '../services/hrPersonnelRegistration';
import { assertPersonnelIdentityVersion, correctPersonnelIdentity, personnelIdentityVersion, PersonnelIdentityError } from '../services/hrPersonnelIdentity';
import { publishRealtime } from '../services/realtimePublisher';
import { prisma } from '../lib/prisma';
import express, { Request, Response } from 'express';
import { body, validationResult } from 'express-validator';
import { Prisma, PrismaClient, UserRole } from '@prisma/client';
import { protect, authorize, AuthRequest } from '../middleware/auth';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { WORKSPACE_PERMISSIONS, WORKSPACES } from '../middleware/workspace';
import { FEATURE_PERMISSIONS, FEATURE_WORKSPACE_MAP, FEATURES } from '../middleware/feature';
import { newOpaqueToken, revokeSessions, revokeUsersSessions, serializeSession } from '../services/identitySessionService';
import { selectionVersionHash } from '../services/personnelBulkPolicy';
import { resolveExistingPersonnelLink } from '../services/hrPersonnelBoundary';
import { assertUserCanBeDeleted, collectUserDeletionBlockers, UserDeletionPolicyError } from '../services/userDeletionPolicy';
import { canAssignSystemRole } from '../services/userRoleAdministrationPolicy';

const router = express.Router();
// Match both HR exceptional registration and user-account linking authority.
async function canRegisterPersonnel(userId: string) {
  const at = new Date();
  const snapshot = await loadHrAuthorizationSnapshot(prisma, userId, at);
  return evaluateHrAuthorization(snapshot, {
    workspaceLevel: 'VIEW', feature: { code: 'PERSONNEL', level: 'VIEW' },
    actionPermissionCodes: ['ARCHIVE_RECRUITMENT_CASE'],
  }, at).allowed && evaluateHrAuthorization(snapshot, {
    workspaceLevel: 'ADMIN', feature: { code: 'USER_ADMINISTRATION', level: 'ADMIN' },
    systemRoles: ['ADMIN', 'MANAGER'],
  }, at).allowed;
}

router.get('/personnel-registration/access', protect, authorize('ADMIN', 'MANAGER'), async (req: AuthRequest, res, next) => {
  try {
    res.json({ success: true, data: { allowed: await canRegisterPersonnel(req.user!.id) } });
  } catch (error) { next(error); }
});

const CUID_REGEX = /^c[a-z0-9]{24}$/;
const FEATURE_EXCEPTION_PERMISSION_LEVELS = [
  FEATURE_PERMISSIONS.VIEW,
  FEATURE_PERMISSIONS.EDIT
];
const provenanceSelect = {
  creationSource: true,
  creatorAttributionKind: true,
  createdByUserId: true,
  creatorDisplayNameSnapshot: true,
  creatorUsernameSnapshot: true,
  creatorAttributionReason: true,
  creatorAttributedAt: true,
  erasedAt: true,
  createdByUser: { select: { id: true, firstName: true, lastName: true, username: true, erasedAt: true, erasedDisplayName: true } },
};

const getFeatureWorkspace = (feature: string): string | null => {
  if (!Object.values(FEATURES).includes(feature as any)) {
    return null;
  }
  return FEATURE_WORKSPACE_MAP[feature as keyof typeof FEATURE_WORKSPACE_MAP] || null;
};

const hasAdminPermissionLevel = (permissions: Array<{ permissionLevel?: string }>) =>
  permissions.some((permission) => permission.permissionLevel === WORKSPACE_PERMISSIONS.ADMIN);

const normalizePhone = (value?: string | null) => {
  const trimmed = String(value || '').trim();
  if (!trimmed) return null;
  return trimmed
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replace(/[٠-٩]/g, (digit) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(digit)))
    .replace(/[\s\-().]/g, '');
};

const personnelSelect = {
  id: true,
  updatedAt: true,
  firstName: true,
  lastName: true,
  isActive: true,
  department: {
    select: {
      id: true,
      name: true,
      namePersian: true,
    }
  },
  workSchedules: {
    include: { days: { orderBy: { weekday: 'asc' as const } } },
    orderBy: { effectiveFrom: 'desc' as const },
    take: 1
  }
};

// @desc    Get all users
// @route   GET /api/users
// @access  Private/Admin
router.get('/', protect, authorize('ADMIN', 'MANAGER'), async (req: AuthRequest, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const skip = (page - 1) * limit;

    const search = String(req.query.search || '').trim();
    const departmentId = String(req.query.departmentId || '').trim();
    const requestedRole = String(req.query.role || '').trim();
    const role = Object.values(UserRole).includes(requestedRole as UserRole) ? requestedRole as UserRole : undefined;
    const status = String(req.query.status || '').trim();
    const roleFilters: Prisma.UserWhereInput[] = [];
    if (req.user?.role === 'MANAGER') roleFilters.push({ role: { not: 'ADMIN' } });
    if (role) roleFilters.push({ role });
    const whereClause: Prisma.UserWhereInput = {
      erasedAt: null,
      ...(roleFilters.length ? { AND: roleFilters } : {}),
      ...(departmentId ? { departmentId } : {}),
      ...(status === 'active' ? { isActive: true } : status === 'inactive' ? { isActive: false } : {}),
      ...(search ? {
        OR: [
          { firstName: { contains: search, mode: 'insensitive' } },
          { lastName: { contains: search, mode: 'insensitive' } },
          { email: { contains: search, mode: 'insensitive' } },
          { username: { contains: search, mode: 'insensitive' } },
        ],
      } : {}),
    };

    const users = await prisma.user.findMany({
      where: whereClause,
      skip,
      take: limit,
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        ...provenanceSelect,
        department: {
          select: {
            id: true,
            name: true,
            namePersian: true,
          }
        },
        profile: true,
        personnel: { select: personnelSelect },
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    const total = await prisma.user.count({ where: whereClause });

    res.json({
      success: true,
      data: users,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get users error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Create new user (Admin only)
// @route   POST /api/users
// @access  Private/Admin
router.post('/', protect, authorize('ADMIN', 'MANAGER'), [
  body('email').isEmail().normalizeEmail(),
  body('username').isLength({ min: 3 }).trim().escape(),
  body('password').isLength({ min: 6 }),
  body('firstName').trim().escape(),
  body('lastName').trim().escape(),
  body('phone').optional({ values: 'falsy' }).isString().trim(),
  body('role').optional().isIn(['USER', 'MODERATOR', 'ADMIN', 'SALES', 'MANAGER']),
  body('departmentId')
    .optional({ values: 'falsy' })
    .isString()
    .custom((value) => CUID_REGEX.test(value))
    .withMessage('Invalid department ID'),
  body('isActive').optional().isBoolean(),
  body('personnelMode').optional().isString().isIn(['none', 'existing', 'create', 'auto']),
  body('personnelId').optional({ values: 'falsy' }).isString(),
  body('workspacePermissions').optional().isArray(),
  body('workspacePermissions.*.workspace')
    .optional()
    .isIn(Object.values(WORKSPACES))
    .withMessage('Invalid workspace'),
  body('workspacePermissions.*.permissionLevel')
    .optional()
    .isIn(Object.values(WORKSPACE_PERMISSIONS))
    .withMessage('Invalid workspace permission level'),
  body('workspacePermissions.*.expiresAt')
    .optional({ values: 'falsy' })
    .isISO8601()
    .withMessage('Invalid workspace permission expiration date'),
  body('featurePermissions').optional().isArray(),
  body('featurePermissions.*.workspace')
    .optional()
    .isIn(Object.values(WORKSPACES))
    .withMessage('Invalid feature workspace'),
  body('featurePermissions.*.feature')
    .optional()
    .isIn(Object.values(FEATURES))
    .withMessage('Invalid feature'),
  body('featurePermissions.*.permissionLevel')
    .optional()
    .isIn(FEATURE_EXCEPTION_PERMISSION_LEVELS)
    .withMessage('Feature exceptions only support view or edit'),
  body('featurePermissions.*.expiresAt')
    .optional({ values: 'falsy' })
    .isISO8601()
    .withMessage('Invalid feature permission expiration date'),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { 
      email, 
      username, 
      password, 
      firstName, 
      lastName, 
      phone,
      role = 'USER',
      departmentId,
      isActive = true,
      personnelMode = 'none',
      personnelId,
      workspacePermissions = [],
      featurePermissions = []
    } = req.body;

    if (req.body.workSchedule !== undefined) {
      return res.status(409).json({
        success: false,
        code: 'HR_WORK_SCHEDULE_OWNED',
        error: 'برنامه کاری از مدیریت کاربر قابل تغییر نیست؛ آن را در پرونده پرسنلی منابع انسانی ثبت کنید.',
        canonicalPath: '/dashboard/hr/personnel'
      });
    }

    if (personnelMode === 'auto') {
      return res.status(409).json({
        success: false,
        code: 'LEGACY_PERSONNEL_AUTO_CREATION_DISABLED',
        error: 'ساخت خودکار پرسنل از حساب کاربری متوقف شده است؛ حالت بدون اتصال یا اتصال به پرسنل موجود را انتخاب کنید.',
        canonicalPath: '/dashboard/hr/personnel'
      });
    }

    if (personnelMode === 'existing' && !personnelId) {
      return res.status(400).json({ success: false, error: 'برای اتصال حساب، انتخاب پرسنل موجود الزامی است.' });
    }

    const creatingPersonnel = personnelMode === 'create';
    const registration = req.body.newPersonnel;
    const registrationKind = registration?.kind === undefined ? 'EXCEPTIONAL' : registration.kind;
    if (creatingPersonnel) {
      if (!await canRegisterPersonnel(req.user!.id)) {
        return res.status(403).json({ success: false, error: 'مجوز ثبت و اتصال پرونده پرسنلی را ندارید.' });
      }
      if (personnelId || !registration || !['ACTIVE', 'PLANNED'].includes(registration.status)
          || !['EXCEPTIONAL', 'DIRECT_HIRE'].includes(registrationKind)
          || typeof registration.effectiveFrom !== 'string' || typeof registration.positionId !== 'string'
          || (registrationKind === 'EXCEPTIONAL' && (typeof registration.reason !== 'string' || typeof registration.sourceCategory !== 'string'))) {
        return res.status(400).json({ success: false, error: 'اطلاعات ثبت همزمان پرونده پرسنلی معتبر نیست.' });
      }
    }

    const normalizedWorkspacePermissions = Array.from(
      new Map(
        (Array.isArray(workspacePermissions) ? workspacePermissions : [])
          .filter((permission) => permission?.workspace && permission?.permissionLevel)
          .map((permission) => [permission.workspace, permission])
      ).values()
    );
    const normalizedFeaturePermissions = Array.from(
      new Map(
        (Array.isArray(featurePermissions) ? featurePermissions : [])
          .filter((permission) => permission?.workspace && permission?.feature && permission?.permissionLevel)
          .map((permission) => [`${permission.workspace}:${permission.feature}`, permission])
      ).values()
    );

    for (const permission of normalizedFeaturePermissions) {
      const expectedWorkspace = getFeatureWorkspace(permission.feature);
      if (!expectedWorkspace || expectedWorkspace !== permission.workspace) {
        return res.status(400).json({
          success: false,
          error: `Workspace "${permission.workspace}" is not valid for feature "${permission.feature}"`
        });
      }
      if (permission.permissionLevel === FEATURE_PERMISSIONS.ADMIN) {
        return res.status(400).json({
          success: false,
          error: 'Feature exceptions only support view or edit'
        });
      }
    }

    if (departmentId) {
      const department = await prisma.department.findUnique({
        where: { id: departmentId },
        select: { id: true, isActive: true }
      });

      if (!department || !department.isActive) {
        return res.status(400).json({
          success: false,
          error: 'Department not found or inactive'
        });
      }
    }

    if (role && !canAssignSystemRole({
      actorRole: req.user!.role,
      targetRole: 'USER',
      requestedRole: role,
    })) {
      return res.status(403).json({
        success: false,
        error: 'Managers may create users with non-admin roles but cannot create administrator accounts'
      });
    }

    if (
      req.user?.role === 'MANAGER' &&
      (hasAdminPermissionLevel(normalizedWorkspacePermissions as Array<{ permissionLevel?: string }>) ||
        hasAdminPermissionLevel(normalizedFeaturePermissions as Array<{ permissionLevel?: string }>))
    ) {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot grant admin-level permissions'
      });
    }

    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [
          { email },
          { username }
        ]
      }
    });

    if (existingUser) {
      return res.status(400).json({
        success: false,
        error: 'User already exists with this email or username'
      });
    }

    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);
    const normalizedPhone = normalizePhone(phone);
    const creationActor = await prisma.user.findUniqueOrThrow({ where: { id: req.user!.id }, select: { firstName: true, lastName: true, username: true } });

    const user = await prisma.$transaction(async (tx) => {
      let linkedPersonnelId: string | null = null;
      if (creatingPersonnel) {
        const personnel = await registerPersonnel(tx, {
          firstName, lastName,
          nationalCode: registration.nationalCode,
          employeeNumber: registration.employeeNumber,
          status: registration.status,
          effectiveFrom: registration.effectiveFrom,
          positionId: registration.positionId,
          sourceCategory: registration.sourceCategory,
          reason: registration.reason,
          confirmDuplicate: registration.confirmDuplicate,
        }, req.user!.id, { departmentId: departmentId || null, kind: registrationKind });
        linkedPersonnelId = personnel.id;
      } else if (personnelMode === 'existing' || personnelId) {
        linkedPersonnelId = await resolveExistingPersonnelLink(tx, { personnelId });
      }

      const createdUser = await tx.user.create({
        data: {
          email,
          username,
          password: hashedPassword,
          firstName,
          lastName,
          role,
          departmentId: departmentId || null,
          personnelId: linkedPersonnelId,
          isActive,
          creationSource: 'MANAGED',
          creatorAttributionKind: 'AUTOMATIC',
          createdByUserId: req.user!.id,
          creatorDisplayNameSnapshot: `${creationActor.firstName} ${creationActor.lastName}`.trim(),
          creatorUsernameSnapshot: creationActor.username,
          creatorAttributedAt: new Date(),
          ...(normalizedPhone && {
            profile: {
              create: {
                phone: normalizedPhone
              }
            }
          }),
        },
        select: {
          id: true,
          email: true,
          username: true,
          firstName: true,
          lastName: true,
          role: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
          ...provenanceSelect,
          department: {
            select: {
              id: true,
              name: true,
              namePersian: true,
            }
          },
          profile: true,
          personnel: { select: personnelSelect },
        }
      });

      if (normalizedWorkspacePermissions.length > 0) {
        await tx.workspacePermission.createMany({
          data: normalizedWorkspacePermissions.map((permission) => ({
            userId: createdUser.id,
            workspace: permission.workspace,
            permissionLevel: permission.permissionLevel,
            grantedBy: req.user?.id,
            expiresAt: permission.expiresAt ? new Date(permission.expiresAt) : null
          }))
        });
      }

      if (normalizedFeaturePermissions.length > 0) {
        await tx.featurePermission.createMany({
          data: normalizedFeaturePermissions.map((permission) => ({
            userId: createdUser.id,
            workspace: permission.workspace,
            feature: permission.feature,
            permissionLevel: permission.permissionLevel,
            grantedBy: req.user?.id,
            expiresAt: permission.expiresAt ? new Date(permission.expiresAt) : null
          }))
        });
      }

      return {
        ...createdUser,
        permissionSummary: {
          workspacePermissions: normalizedWorkspacePermissions.length,
          featurePermissions: normalizedFeaturePermissions.length
        }
      };
    }, creatingPersonnel ? { isolationLevel: Prisma.TransactionIsolationLevel.Serializable } : undefined);

    if (creatingPersonnel) publishRealtime('hr.personnel.changed', {});
    res.status(201).json({
      success: true,
      data: user
    });
  } catch (error: any) {
    if (req.body.personnelMode === 'create') {
      if (error instanceof DuplicatePersonnelError) {
        return res.status(409).json({ success: false, code: 'DUPLICATE_PERSONNEL_CONFIRMATION_REQUIRED', error: error.message, duplicate: error.duplicate });
      }
      if (error.code === 'P2002') return res.status(409).json({ success: false, error: 'کد ملی، شماره پرسنلی یا شناسه حساب تکراری است. پرونده‌های موجود را بررسی کنید.' });
      if (error.code === 'P2034') return res.status(409).json({ success: false, error: 'اطلاعات همزمان تغییر کرد. دوباره تلاش کنید.' });
      if (error instanceof PersonnelRegistrationError) {
        return res.status(400).json({ success: false, error: error.message });
      }
    }
    console.error('Create user error:', error);
    res.status(error.message?.includes('پرسنل') ? 409 : 500).json({
      success: false,
      error: error.message?.includes('پرسنل') ? error.message : 'Server error during user creation'
    });
  }
});

const USER_BULK_OPERATIONS = ['ACTIVATE', 'DEACTIVATE', 'ASSIGN_ROLE', 'ASSIGN_DEPARTMENT', 'APPLY_WORKSPACE_PERMISSIONS'];

router.post('/bulk/preview', protect, authorize('ADMIN', 'MANAGER'), [body('ids').isArray({ min: 1, max: 500 }), body('operation').isIn(USER_BULK_OPERATIONS)], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Bulk selection or operation is invalid' });
  if (req.user!.role !== 'ADMIN' && ['ASSIGN_ROLE', 'APPLY_WORKSPACE_PERMISSIONS'].includes(req.body.operation)) return res.status(403).json({ success: false, error: 'Only administrators can perform this bulk operation' });
  const ids = Array.from(new Set(req.body.ids.map(String))) as string[];
  const records = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, updatedAt: true, role: true, isActive: true, erasedAt: true } });
  const eligible: any[] = [];
  const conflicting: any[] = [];
  const activeAdmins = await prisma.user.count({ where: { role: 'ADMIN', isActive: true, erasedAt: null } });
  const selectedActiveAdmins = records.filter((item) => item.role === 'ADMIN' && item.isActive).length;
  const removesAdministratorAccess = req.body.operation === 'DEACTIVATE'
    || (req.body.operation === 'ASSIGN_ROLE' && req.body.role !== 'ADMIN');
  for (const record of records) {
    const reason = record.erasedAt ? 'ERASED_ACCOUNT'
      : record.id === req.user!.id && removesAdministratorAccess ? 'CANNOT_AFFECT_SELF'
        : req.user!.role === 'MANAGER' && record.role === 'ADMIN' ? 'MANAGER_CANNOT_AFFECT_ADMIN'
          : record.role === 'ADMIN' && record.isActive && removesAdministratorAccess && activeAdmins <= selectedActiveAdmins ? 'CANNOT_REMOVE_LAST_ADMIN'
            : null;
    (reason ? conflicting : eligible).push(reason ? { id: record.id, reason } : { id: record.id });
  }
  const preview = { selected: records.map(({ id }) => ({ id })), eligible, skipped: ids.filter((id) => !records.some((record) => record.id === id)).map((id) => ({ id, reason: 'NOT_FOUND' })), conflicting, selectionHash: selectionVersionHash(records) };
  const previewToken = newOpaqueToken();
  await prisma.userBulkOperation.create({ data: { actorId: req.user!.id, operation: req.body.operation, previewToken, selectionHash: preview.selectionHash, status: 'PREVIEWED', requestedData: req.body, previewData: preview } });
  res.json({ success: true, data: { ...preview, previewToken } });
});

router.post('/bulk/execute', protect, authorize('ADMIN', 'MANAGER'), [body('previewToken').isString().notEmpty()], async (req: AuthRequest, res: Response) => {
  const stored = await prisma.userBulkOperation.findFirst({ where: { previewToken: req.body.previewToken, actorId: req.user!.id, status: 'PREVIEWED' } });
  if (!stored) return res.status(404).json({ success: false, error: 'Bulk preview not found or already used' });
  const preview: any = stored.previewData;
  const requested: any = stored.requestedData || {};
  const selectedIds = preview.selected.map((item: any) => item.id);
  const eligibleIds = preview.eligible.map((item: any) => item.id);
  try {
    const result = await prisma.$transaction(async (tx) => {
      const claimed = await tx.userBulkOperation.updateMany({ where: { id: stored.id, status: 'PREVIEWED' }, data: { status: 'EXECUTING' } });
      if (claimed.count !== 1) throw new Error('Bulk preview has already been used');
      const current = await tx.user.findMany({ where: { id: { in: selectedIds } }, select: { id: true, updatedAt: true, role: true, isActive: true, erasedAt: true } });
      if (current.length !== selectedIds.length || selectionVersionHash(current) !== stored.selectionHash) throw new Error('Bulk preview is stale; refresh and confirm again');
      const removesAdministratorAccess = stored.operation === 'DEACTIVATE'
        || (stored.operation === 'ASSIGN_ROLE' && requested.role !== 'ADMIN');
      if (current.some((item) => eligibleIds.includes(item.id) && item.id === req.user!.id && removesAdministratorAccess)) throw new Error('Bulk preview is stale; refresh and confirm again');
      if (req.user!.role === 'MANAGER' && current.some((item) => eligibleIds.includes(item.id) && item.role === 'ADMIN')) throw new Error('Bulk preview is stale; refresh and confirm again');
      if (removesAdministratorAccess) {
        const selectedActiveAdmins = current.filter((item) => eligibleIds.includes(item.id) && item.role === 'ADMIN' && item.isActive).length;
        if (selectedActiveAdmins) {
          const activeAdmins = await tx.user.count({ where: { role: 'ADMIN', isActive: true, erasedAt: null } });
          if (activeAdmins <= selectedActiveAdmins) throw new Error('Bulk preview is stale; refresh and confirm again');
        }
      }
      const userAuditSelect = { id: true, role: true, isActive: true, departmentId: true, personnelId: true, workspacePermissions: { select: { workspace: true, permissionLevel: true, expiresAt: true }, orderBy: { workspace: 'asc' as const } } };
      const before = await tx.user.findMany({ where: { id: { in: eligibleIds } }, select: userAuditSelect });
      if (stored.operation === 'ACTIVATE') await tx.user.updateMany({ where: { id: { in: eligibleIds } }, data: { isActive: true } });
      if (stored.operation === 'DEACTIVATE') {
        await tx.user.updateMany({ where: { id: { in: eligibleIds } }, data: { isActive: false } });
        await revokeUsersSessions(tx, { userIds: eligibleIds, actorId: req.user!.id, reason: 'USER_BULK_DEACTIVATION' });
      }
      if (stored.operation === 'ASSIGN_ROLE') {
        if (!['USER', 'MODERATOR', 'ADMIN', 'SALES', 'MANAGER'].includes(requested.role)) throw new Error('Invalid role');
        await tx.user.updateMany({ where: { id: { in: eligibleIds } }, data: { role: requested.role } });
      }
      if (stored.operation === 'ASSIGN_DEPARTMENT') {
        const department = requested.departmentId ? await tx.department.findFirst({ where: { id: requested.departmentId, isActive: true } }) : null;
        if (requested.departmentId && !department) throw new Error('Selected department is unavailable');
        await tx.user.updateMany({ where: { id: { in: eligibleIds } }, data: { departmentId: requested.departmentId || null } });
        const personnelIds = before.map((item) => item.personnelId).filter(Boolean) as string[];
        if (personnelIds.length) await tx.personnel.updateMany({ where: { id: { in: personnelIds } }, data: { departmentId: requested.departmentId || null } });
      }
      if (stored.operation === 'APPLY_WORKSPACE_PERMISSIONS') {
        const permissions = Array.isArray(requested.workspacePermissions) ? requested.workspacePermissions : [];
        await tx.workspacePermission.deleteMany({ where: { userId: { in: eligibleIds } } });
        if (permissions.length) await tx.workspacePermission.createMany({ data: eligibleIds.flatMap((userId: string) => permissions.map((permission: any) => ({ userId, workspace: permission.workspace, permissionLevel: permission.permissionLevel, grantedBy: req.user!.id, expiresAt: permission.expiresAt ? new Date(permission.expiresAt) : null }))) });
      }
      const after = await tx.user.findMany({ where: { id: { in: eligibleIds } }, select: userAuditSelect });
      const resultData = { operation: stored.operation, applied: after.map((item) => ({ id: item.id, before: before.find((old) => old.id === item.id), after: item })), skipped: preview.skipped, conflicting: preview.conflicting };
      await tx.userBulkOperation.update({ where: { id: stored.id }, data: { status: 'COMPLETED', confirmedAt: new Date(), resultData } });
      return resultData;
    }, { isolationLevel: 'Serializable' });
    res.json({ success: true, data: result });
  } catch (error: any) {
    const stale = error.message?.includes('stale') || error.message?.includes('already been used') || error.code === 'P2034';
    if (stale) await prisma.userBulkOperation.updateMany({ where: { id: stored.id, status: 'PREVIEWED' }, data: { status: 'STALE' } });
    res.status(stale ? 409 : 400).json({ success: false, error: stale ? 'Bulk preview is stale; refresh and confirm again' : error.message || 'Bulk execution failed' });
  }
});

// @desc    Get user by ID
// @route   GET /api/users/:id
// @access  Private
router.get('/:id', protect, async (req: AuthRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        email: true,
        username: true,
        firstName: true,
        lastName: true,
        role: true,
        isActive: true,
        createdAt: true,
        updatedAt: true,
        mustChangePassword: true,
        ...provenanceSelect,
        department: {
          select: {
            id: true,
            name: true,
            namePersian: true,
          }
        },
        profile: true,
        personnel: { select: personnelSelect },
      }
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    // Users can only view their own profile unless they're admin or manager
    if (req.user!.id !== user.id && !['ADMIN', 'MANAGER'].includes(req.user!.role)) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to view this user'
      });
    }

    if (req.user!.role === 'MANAGER' && user.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot view admin users'
      });
    }

    res.json({
      success: true,
      data: { ...user, identityVersion: personnelIdentityVersion(user.personnel, user) }
    });
  } catch (error) {
    console.error('Get user error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Update user
// @route   PUT /api/users/:id
// @access  Private
router.put('/:id', protect, authorize('ADMIN', 'MANAGER'), [
  body('firstName').optional().isString().trim().isLength({ min: 1, max: 100 }),
  body('lastName').optional().isString().trim().isLength({ min: 1, max: 100 }),
  body('email').optional().isEmail().normalizeEmail(),
  body('username').optional().isLength({ min: 3 }).trim().escape(),
  body('phone').optional({ values: 'falsy' }).isString().trim(),
  body('role').optional().isIn(['USER', 'MODERATOR', 'ADMIN', 'SALES', 'MANAGER']),
  body('departmentId')
    .optional({ values: 'falsy' })
    .isString()
    .custom((value) => CUID_REGEX.test(value))
    .withMessage('Invalid department ID'),
  body('isActive').optional().isBoolean(),
  body('personnelMode').optional().isIn(['none', 'existing', 'auto']),
  body('personnelId').optional({ values: 'falsy' }).isString(),
], async (req: AuthRequest, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { firstName, lastName, email, username, phone, role, departmentId, isActive, personnelMode, personnelId } = req.body;

    if (req.body.workSchedule !== undefined) {
      return res.status(409).json({
        success: false,
        code: 'HR_WORK_SCHEDULE_OWNED',
        error: 'برنامه کاری از مدیریت کاربر قابل تغییر نیست؛ آن را در پرونده پرسنلی منابع انسانی ثبت کنید.',
        canonicalPath: '/dashboard/hr/personnel'
      });
    }

    if (personnelMode === 'auto') {
      return res.status(409).json({
        success: false,
        code: 'LEGACY_PERSONNEL_AUTO_CREATION_DISABLED',
        error: 'ساخت خودکار پرسنل از حساب کاربری متوقف شده است؛ حالت بدون اتصال یا اتصال به پرسنل موجود را انتخاب کنید.',
        canonicalPath: '/dashboard/hr/personnel'
      });
    }

    if (personnelMode === 'existing' && !personnelId) {
      return res.status(400).json({ success: false, error: 'برای اتصال حساب، انتخاب پرسنل موجود الزامی است.' });
    }

    if (departmentId) {
      const department = await prisma.department.findUnique({
        where: { id: departmentId },
        select: { id: true, isActive: true }
      });

      if (!department || !department.isActive) {
        return res.status(400).json({
          success: false,
          error: 'Department not found or inactive'
        });
      }
    }

    // Check if user exists
    const existingUser = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: { personnel: true }
    });

    if (!existingUser) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    // Users can only update their own profile unless they're admin or manager
    if (req.user!.id !== existingUser.id && !['ADMIN', 'MANAGER'].includes(req.user!.role)) {
      return res.status(403).json({
        success: false,
        error: 'Not authorized to update this user'
      });
    }
    if (existingUser.erasedAt) return res.status(409).json({ success: false, error: 'Erased users cannot be changed' });
    if (isActive === false && existingUser.id === req.user!.id) return res.status(409).json({ success: false, error: 'You cannot deactivate your own account' });
    if (isActive === false && existingUser.role === 'ADMIN') {
      const activeAdmins = await prisma.user.count({ where: { role: 'ADMIN', isActive: true, erasedAt: null } });
      if (activeAdmins <= 1) return res.status(409).json({ success: false, error: 'The last active administrator cannot be deactivated' });
    }

    if (req.user!.role === 'MANAGER' && existingUser.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot update admin users'
      });
    }

    if (role && !canAssignSystemRole({
      actorRole: req.user!.role,
      targetRole: existingUser.role,
      requestedRole: role,
    })) {
      return res.status(403).json({
        success: false,
        error: 'Managers may assign non-admin roles but cannot create or modify administrator accounts'
      });
    }

    // Check if email is already taken by another user
    if (email && email !== existingUser.email) {
      const emailExists = await prisma.user.findUnique({
        where: { email }
      });

      if (emailExists) {
        return res.status(400).json({
          success: false,
          error: 'Email already taken'
        });
      }
    }

    if (username && username !== existingUser.username) {
      const usernameExists = await prisma.user.findUnique({
        where: { username }
      });

      if (usernameExists) {
        return res.status(400).json({
          success: false,
          error: 'Username already taken'
        });
      }
    }

    const normalizedPhone = phone !== undefined ? normalizePhone(phone) : undefined;

    const updatedUser = await prisma.$transaction(async (tx) => {
      const current = await tx.user.findUniqueOrThrow({ where: { id: existingUser.id }, include: { personnel: true } });
      const hasNames = firstName !== undefined || lastName !== undefined;
      if (hasNames) assertPersonnelIdentityVersion(req.body.expectedIdentityVersion, current.personnel, current);
      const nameChanged = (firstName !== undefined && firstName !== current.firstName) || (lastName !== undefined && lastName !== current.lastName);
      if (hasNames && ((!String(firstName ?? current.firstName).trim()) || (!String(lastName ?? current.lastName).trim()))) throw new PersonnelIdentityError(400, 'INVALID_PERSONNEL_NAME', 'نام و نام خانوادگی الزامی است.');
      if (nameChanged && personnelMode === 'existing' && personnelId !== current.personnelId) throw new PersonnelIdentityError(409, 'PERSONNEL_RELINK_CONFLICT', 'ابتدا اتصال پرسنلی را ذخیره کنید؛ سپس نام فرد را ویرایش کنید.');
      if (nameChanged && current.personnelId) {
        await correctPersonnelIdentity(tx, { personnelId: current.personnelId, actorUserId: req.user!.id, source: 'USER', expectedVersion: req.body.expectedIdentityVersion, fields: { firstName: firstName ?? current.firstName, lastName: lastName ?? current.lastName } });
      }
      const removesActiveAdministrator = current.role === 'ADMIN' && current.isActive
        && ((role && role !== 'ADMIN') || isActive === false);
      if (removesActiveAdministrator) {
        const activeAdmins = await tx.user.count({ where: { role: 'ADMIN', isActive: true, erasedAt: null } });
        if (activeAdmins <= 1) throw new Error('The last active administrator cannot lose administrator access');
      }
      const shouldRelink = personnelMode === 'existing' && personnelId;
      const linkedPersonnelId = shouldRelink
        ? await resolveExistingPersonnelLink(tx, { personnelId, currentUserId: existingUser.id })
        : current.personnelId;

      const updated = await tx.user.update({
        where: { id: req.params.id },
        data: {
          ...(firstName && { firstName }),
          ...(lastName && { lastName }),
          ...(email && { email }),
          ...(username && { username }),
          // PostgreSQL UPDATE OF role guards also run for unchanged values.
          // Full profile forms must not turn ordinary edits into role writes.
          ...(role && role !== current.role && { role }),
          personnelId: linkedPersonnelId,
          ...(departmentId !== undefined && { departmentId: departmentId || null }),
          ...(isActive !== undefined && { isActive }),
          ...(normalizedPhone !== undefined && {
            profile: {
              upsert: {
                create: { phone: normalizedPhone },
                update: { phone: normalizedPhone }
              }
            }
          }),
        },
        select: {
          id: true,
          email: true,
          username: true,
          firstName: true,
          lastName: true,
          role: true,
          isActive: true,
          createdAt: true,
          updatedAt: true,
          mustChangePassword: true,
          ...provenanceSelect,
          department: {
            select: {
              id: true,
              name: true,
              namePersian: true,
            }
          },
          profile: true,
          personnel: { select: personnelSelect },
        }
      });
      if (isActive === false) await revokeSessions(tx, { userId: existingUser.id, actorId: req.user!.id, reason: 'USER_DEACTIVATED' });
      return updated;
    }, { isolationLevel: 'Serializable' });

    if (firstName !== undefined || lastName !== undefined) publishRealtime('hr.personnel.changed', {});
    res.json({
      success: true,
      data: updatedUser
    });
  } catch (error: any) {
    if (error instanceof PersonnelIdentityError) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2034') return res.status(409).json({ success: false, code: 'PERSONNEL_IDENTITY_CONFLICT', error: 'اطلاعات هم‌زمان تغییر کرده است؛ صفحه را به‌روزرسانی کنید.' });
    if (error instanceof Prisma.PrismaClientUnknownRequestError && error.message.includes('incompatible authority or responsibility for irreversible Partner persona')) {
      return res.status(409).json({ success: false, code: 'PARTNER_PERSONA_CONFLICT', error: 'این نقش با حساب همکار سازگار نیست؛ نقش حساب را تغییر ندهید.' });
    }
    console.error('Update user error:', error);
    const conflict = error.message?.includes('پرسنل') || error.message?.includes('last active administrator');
    res.status(conflict ? 409 : 500).json({
      success: false,
      error: conflict ? error.message : 'Server error'
    });
  }
});

router.get('/:id/authentication', protect, authorize('ADMIN'), async (req: AuthRequest, res: Response) => {
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true, email: true, username: true } });
  if (!target) return res.status(404).json({ success: false, error: 'User not found' });
  const tab = String(req.query.tab || 'active');
  if (tab === 'failed') {
    const data = await prisma.authenticationEvent.findMany({
      where: { type: 'LOGIN_FAILED', OR: [{ userId: target.id }, { attemptedIdentifier: { in: [target.email, target.username] } }] },
      orderBy: { createdAt: 'desc' }, take: 200,
    });
    return res.json({ success: true, data });
  }
  const now = new Date();
  const sessions = await prisma.authSession.findMany({
    where: { userId: target.id, ...(tab === 'active' ? { revokedAt: null, idleExpiresAt: { gt: now }, absoluteExpiresAt: { gt: now } } : {}) },
    include: { browserProfile: true, revokedBy: { select: { id: true, firstName: true, lastName: true, username: true } } },
    orderBy: { lastActivityAt: 'desc' }, take: 200,
  });
  res.json({ success: true, data: sessions.map((session) => serializeSession(session)) });
});

router.post('/:id/sessions/:sessionId/revoke', protect, authorize('ADMIN'), [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Revocation reason is required' });
  const count = await revokeSessions(prisma, { userId: req.params.id, actorId: req.user!.id, sessionId: req.params.sessionId, reason: req.body.reason.trim() });
  if (!count) return res.status(404).json({ success: false, error: 'Active session not found' });
  res.json({ success: true });
});

router.post('/:id/sessions/revoke-all', protect, authorize('ADMIN'), [body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Revocation reason is required' });
  const revoked = await revokeSessions(prisma, { userId: req.params.id, actorId: req.user!.id, reason: req.body.reason.trim() });
  res.json({ success: true, data: { revoked } });
});

router.post('/:id/reset-password', protect, authorize('ADMIN'), [
  body('temporaryPassword').isLength({ min: 8 }), body('adminPassword').isString().notEmpty(),
  body('requireChange').optional().isBoolean(),
], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Temporary password must be at least 8 characters' });
  if (req.params.id === req.user!.id) return res.status(409).json({ success: false, error: 'Use your personal password-change action' });
  const [actor, target] = await Promise.all([
    prisma.user.findUnique({ where: { id: req.user!.id }, select: { password: true } }),
    prisma.user.findUnique({ where: { id: req.params.id }, select: { id: true, erasedAt: true } }),
  ]);
  if (!target || target.erasedAt) return res.status(404).json({ success: false, error: 'Active user account not found' });
  if (!actor || !(await bcrypt.compare(req.body.adminPassword, actor.password))) return res.status(403).json({ success: false, error: 'Administrator password is incorrect' });
  const password = await bcrypt.hash(req.body.temporaryPassword, 12);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id: target.id }, data: { password, mustChangePassword: req.body.requireChange === true } });
    await revokeSessions(tx, { userId: target.id, actorId: req.user!.id, reason: 'ADMIN_PASSWORD_RESET' });
    await tx.authenticationEvent.create({ data: { type: 'ADMIN_PASSWORD_RESET', userId: target.id, actorId: req.user!.id } });
  });
  res.json({ success: true });
});

router.post('/:id/creator-attribution', protect, authorize('ADMIN'), [body('creatorId').isString().notEmpty(), body('reason').isString().trim().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Creator and reason are required' });
  const [target, creator] = await Promise.all([
    prisma.user.findUnique({ where: { id: req.params.id } }),
    prisma.user.findUnique({ where: { id: req.body.creatorId } }),
  ]);
  if (!target || !creator) return res.status(404).json({ success: false, error: 'User or creator not found' });
  if (target.creatorAttributionKind !== 'UNKNOWN') return res.status(409).json({ success: false, error: 'Captured creator attribution is immutable' });
  const updated = await prisma.$transaction(async (tx) => {
    const user = await tx.user.update({ where: { id: target.id }, data: {
      createdByUserId: creator.id, creatorAttributionKind: 'MANUAL',
      creatorDisplayNameSnapshot: `${creator.firstName} ${creator.lastName}`.trim(), creatorUsernameSnapshot: creator.username,
      creatorAttributedById: req.user!.id, creatorAttributionReason: req.body.reason.trim(), creatorAttributedAt: new Date(),
    }, select: { id: true, ...provenanceSelect } });
    await tx.authenticationEvent.create({ data: { type: 'HISTORICAL_CREATOR_ATTRIBUTED', userId: target.id, actorId: req.user!.id, reason: req.body.reason.trim(), details: { creatorId: creator.id } } });
    return user;
  });
  res.json({ success: true, data: updated });
});

router.get('/:id/erasure-preview', protect, authorize('ADMIN'), async (req: AuthRequest, res: Response) => {
  const target = await prisma.user.findUnique({ where: { id: req.params.id }, include: { personnel: { select: { id: true, firstName: true, lastName: true } }, _count: { select: {
    authSessions: true, workspacePermissions: true, grantedPermissions: true, createdContracts: true,
    createdSalesContracts: true, createdCrmCustomers: true, missionAssignments: true, attendanceRecords: true,
  } } } });
  if (!target) return res.status(404).json({ success: false, error: 'User not found' });
  res.json({ success: true, data: { id: target.id, displayName: `${target.firstName} ${target.lastName}`.trim(), username: target.username, role: target.role, personnel: target.personnel, references: target._count, blocked: target.id === req.user!.id } });
});

router.post('/:id/erase', protect, authorize('ADMIN'), [body('reason').isString().trim().isLength({ min: 3 }), body('adminPassword').isString().notEmpty()], async (req: AuthRequest, res: Response) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) return res.status(400).json({ success: false, error: 'Reason and administrator password are required' });
  if (req.params.id === req.user!.id) return res.status(409).json({ success: false, error: 'You cannot erase your own account' });
  const [actor, target] = await Promise.all([
    prisma.user.findUnique({ where: { id: req.user!.id }, select: { password: true } }),
    prisma.user.findUnique({ where: { id: req.params.id } }),
  ]);
  if (!target || target.erasedAt) return res.status(404).json({ success: false, error: 'User account not found' });
  if (!actor || !(await bcrypt.compare(req.body.adminPassword, actor.password))) return res.status(403).json({ success: false, error: 'Administrator password is incorrect' });
  if (target.role === 'ADMIN') {
    const activeAdmins = await prisma.user.count({ where: { role: 'ADMIN', isActive: true, erasedAt: null } });
    if (activeAdmins <= 1) return res.status(409).json({ success: false, error: 'The last active administrator cannot be erased' });
  }
  const erasedAt = new Date();
  const displayName = `${target.firstName} ${target.lastName}`.trim() || target.username;
  const randomPassword = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 12);
  await prisma.$transaction(async (tx) => {
    const currentTarget = await tx.user.findUnique({ where: { id: target.id }, select: { role: true, isActive: true, erasedAt: true } });
    if (!currentTarget || currentTarget.erasedAt) throw new Error('User account is no longer available');
    if (currentTarget.role === 'ADMIN' && currentTarget.isActive) {
      const activeAdmins = await tx.user.count({ where: { role: 'ADMIN', isActive: true, erasedAt: null } });
      if (activeAdmins <= 1) throw new Error('The last active administrator cannot be erased');
    }
    await revokeSessions(tx, { userId: target.id, actorId: req.user!.id, reason: 'ACCOUNT_ERASURE' });
    await tx.authSession.deleteMany({ where: { userId: target.id } });
    await tx.recognizedBrowserProfile.deleteMany({ where: { userId: target.id } });
    await tx.notification.deleteMany({ where: { userId: target.id } });
    await tx.authenticationEvent.deleteMany({ where: { userId: target.id, type: { in: ['LOGIN_FAILED', 'LOGIN_SUCCEEDED'] } } });
    await tx.workspacePermission.deleteMany({ where: { userId: target.id } });
    await tx.featurePermission.deleteMany({ where: { userId: target.id } });
    await tx.profile.deleteMany({ where: { userId: target.id } });
    await tx.securityPersonnel.updateMany({ where: { userId: target.id }, data: { isActive: false } });
    await tx.user.update({ where: { id: target.id }, data: {
      email: `deleted-${target.id}@invalid.local`, username: `deleted_${target.id}`, password: randomPassword,
      firstName: 'Deleted', lastName: 'User', isActive: false, mustChangePassword: false, departmentId: null, personnelId: null,
      erasedAt, erasureReason: req.body.reason.trim(), erasedById: req.user!.id,
      erasedDisplayName: displayName, erasedUsernameSnapshot: null,
    } });
    await tx.authenticationEvent.create({ data: { type: 'USER_ACCOUNT_ERASED', userId: target.id, actorId: req.user!.id, reason: req.body.reason.trim(), details: { formerUserId: target.id, displayName, erasedAt: erasedAt.toISOString() } } });
  }, { isolationLevel: 'Serializable' });
  res.json({ success: true });
});

// Hard deletion is limited to unused accounts. Established accounts use the audited erasure workflow above.
router.delete('/:id', protect, authorize('ADMIN'), async (req: AuthRequest, res: Response) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      select: {
        id: true,
        username: true,
        role: true,
        isActive: true,
        personnelId: true,
        securityPersonnel: { select: { id: true } },
        _count: true
      }
    });

    if (!user) {
      return res.status(404).json({ success: false, error: 'User not found' });
    }

    const [adminCount, activeAdminCount] = user.role === 'ADMIN'
      ? await Promise.all([
        prisma.user.count({ where: { role: 'ADMIN' } }),
        prisma.user.count({ where: { role: 'ADMIN', isActive: true } })
      ])
      : [0, 0];

    assertUserCanBeDeleted({
      actor: req.user!,
      target: user,
      confirmationUsername: req.body?.confirmationUsername,
      adminCount,
      activeAdminCount
    });

    const operationalBlockers = collectUserDeletionBlockers(
      user._count as unknown as Record<string, number>,
      { hasSecurityPersonnel: Boolean(user.securityPersonnel) }
    );
    if (operationalBlockers.length > 0) {
      return res.status(409).json({
        success: false,
        code: 'USER_DELETE_OPERATIONAL_HISTORY',
        error: 'این حساب به سوابق عملیاتی متصل است و حذف آن ممکن است داده‌های کاری را از بین ببرد. حساب را غیرفعال کنید.',
        details: { relations: operationalBlockers }
      });
    }

    const cleanup = await prisma.$transaction(async (tx) => {
      const [workspacePermissions, featurePermissions, hiringAuthorities] = await Promise.all([
        tx.workspacePermission.count({ where: { userId: user.id } }),
        tx.featurePermission.count({ where: { userId: user.id } }),
        tx.hrHiringAuthority.count({ where: { userId: user.id } })
      ]);

      await tx.hrHiringAuthority.deleteMany({ where: { userId: user.id } });
      await tx.featurePermission.deleteMany({ where: { userId: user.id } });
      await tx.workspacePermission.deleteMany({ where: { userId: user.id } });
      await tx.user.delete({ where: { id: user.id } });

      return {
        workspacePermissions,
        featurePermissions,
        hiringAuthorities,
        personnelPreserved: Boolean(user.personnelId)
      };
    });

    res.json({
      success: true,
      message: 'حساب کاربری و دسترسی‌های وابسته با موفقیت حذف شدند.',
      data: { deletedUserId: user.id, cleanup }
    });
  } catch (error: any) {
    console.error('Delete user error:', error);
    if (error instanceof UserDeletionPolicyError) {
      return res.status(error.status).json({ success: false, code: error.code, error: error.message });
    }
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2003') {
      return res.status(409).json({
        success: false,
        code: 'USER_DELETE_OPERATIONAL_HISTORY',
        error: 'این حساب به سوابق عملیاتی متصل است و حذف کامل آن امن نیست. ابتدا حساب را غیرفعال کنید یا وابستگی اعلام‌شده را بررسی کنید.',
        details: error.meta
      });
    }
    res.status(500).json({
      success: false,
      code: 'USER_DELETE_FAILED',
      error: 'حذف حساب کاربری ناموفق بود.'
    });
  }
});

export default router;
