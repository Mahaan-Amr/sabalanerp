import { requireHrFeature } from '../middleware/hrAuthorization';
import { prisma } from '../lib/prisma';
import express, { Response } from 'express';
import { body, validationResult } from 'express-validator';
import { PrismaClient } from '@prisma/client';
import { protect, authorize } from '../middleware/auth';
import { requireWorkspaceAccess, WORKSPACE_PERMISSIONS, WORKSPACES, getUserWorkspaces, resolveWorkspacePermission } from '../middleware/workspace';

const router = express.Router();
// Legacy administrative writers obey the same operation checkbox as the canonical editor.
router.use((req, res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  return protect(req, res, () => requireHrFeature('AUTHORITY_RESPONSIBILITY_ADMINISTRATION', 'ADMIN')(req, res, next));
});

const isManager = (req: any) => req.user?.role === 'MANAGER';
const isAdminPermissionLevel = (permissionLevel?: string) =>
  permissionLevel === WORKSPACE_PERMISSIONS.ADMIN;
const rejectLegacyHrWriter = (res: Response) => res.status(409).json({
  success: false,
  message: 'ثبت مجوز منابع انسانی از این مسیر متوقف شده است. مدیر سامانه باید مجوز را از بخش مدیریت دسترسی منابع انسانی ثبت کند تا سابقه و تاریخ اعتبار آن حفظ شود.',
});

// ==================== WORKSPACE PERMISSIONS ====================

// @desc    Get user's accessible workspaces
// @route   GET /api/workspace-permissions/user-workspaces
// @access  Private
router.get('/user-workspaces', protect, async (req: any, res: Response) => {
  try {
    const workspaces = await getUserWorkspaces(req.user.id, req.user.role);

    res.json({
      success: true,
      data: workspaces,
      // Global admins retain operational dispatch access. The financial dashboard
      // requires the same explicit profile checked by requireWorkspaceAccess.
      ...(req.user.role === 'ADMIN' && {
        hasAccountingProfile: Boolean(await resolveWorkspacePermission(prisma, req.user, WORKSPACES.ACCOUNTING)),
      }),
    });
  } catch (error) {
    console.error('Get user workspaces error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Get all workspace permissions (Admin only)
// @route   GET /api/workspace-permissions
// @access  Private/Admin
router.get('/', protect, authorize('ADMIN', 'MANAGER'), async (req: any, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const skip = (page - 1) * limit;
    const userId = req.query.userId as string;
    const workspace = req.query.workspace as string;

    // Build where clause
    let whereClause: any = {};

    if (isManager(req) && userId) {
      const targetUser = await prisma.user.findUnique({
        where: { id: userId },
        select: { role: true }
      });
      if (targetUser?.role === 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Managers cannot access admin permissions'
        });
      }
    }
    
    if (userId) whereClause.userId = userId;
    if (workspace) whereClause.workspace = workspace;

    if (isManager(req)) {
      whereClause.user = { role: { not: 'ADMIN' } };
    }

    const permissions = await prisma.workspacePermission.findMany({
      where: whereClause,
      skip,
      take: limit,
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            username: true,
            role: true
          }
        },
        granter: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true
          }
        }
      },
      orderBy: {
        createdAt: 'desc'
      }
    });

    const total = await prisma.workspacePermission.count({ where: whereClause });

    res.json({
      success: true,
      data: permissions,
      pagination: {
        page,
        limit,
        total,
        pages: Math.ceil(total / limit)
      }
    });
  } catch (error) {
    console.error('Get workspace permissions error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Grant workspace permission to user
// @route   POST /api/workspace-permissions
// @access  Private/Admin
router.post('/', protect, authorize('ADMIN', 'MANAGER'), [
  body('userId').notEmpty().withMessage('User ID is required'),
  body('workspace').isIn(Object.values(WORKSPACES)).withMessage('Invalid workspace'),
  body('permissionLevel').isIn(Object.values(WORKSPACE_PERMISSIONS)).withMessage('Invalid permission level'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { userId, workspace, permissionLevel, expiresAt } = req.body;
    if (workspace === WORKSPACES.HR) return rejectLegacyHrWriter(res);

    // Check if user exists
    const user = await prisma.user.findUnique({
      where: { id: userId }
    });

    if (!user) {
      return res.status(404).json({
        success: false,
        error: 'User not found'
      });
    }

    if (req.user.role === 'MANAGER' && user.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot grant permissions to admin users'
      });
    }

    if (isManager(req) && isAdminPermissionLevel(permissionLevel)) {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot grant admin-level permissions'
      });
    }

    // Check if permission already exists
    const existingPermission = await prisma.workspacePermission.findUnique({
      where: {
        userId_workspace: {
          userId,
          workspace
        }
      }
    });

    let permission;
    if (existingPermission) {
      // Update existing permission
      permission = await prisma.workspacePermission.update({
        where: {
          userId_workspace: {
            userId,
            workspace
          }
        },
        data: {
          permissionLevel,
          grantedBy: req.user.id,
          grantedAt: new Date(),
          expiresAt: expiresAt ? new Date(expiresAt) : null,
          isActive: true
        },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              username: true,
              role: true
            }
          },
          granter: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              username: true
            }
          }
        }
      });
    } else {
      // Create new permission
      permission = await prisma.workspacePermission.create({
        data: {
          userId,
          workspace,
          permissionLevel,
          grantedBy: req.user.id,
          expiresAt: expiresAt ? new Date(expiresAt) : null
        },
        include: {
          user: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              email: true,
              username: true,
              role: true
            }
          },
          granter: {
            select: {
              id: true,
              firstName: true,
              lastName: true,
              username: true
            }
          }
        }
      });
    }

    console.info('[workspace-permissions] user workspace permission upserted', {
      actorId: req.user.id,
      targetUserId: userId,
      workspace,
      permissionLevel,
      mode: existingPermission ? 'update' : 'create'
    });

    res.status(201).json({
      success: true,
      data: permission
    });
  } catch (error) {
    console.error('Grant workspace permission error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Revoke workspace permission
// @route   DELETE /api/workspace-permissions/:id
// @access  Private/Admin
// @desc    Update workspace permission
// @route   PUT /api/workspace-permissions/:id
// @access  Private/Admin/Manager
router.put('/:id', protect, authorize('ADMIN', 'MANAGER'), [
  body('permissionLevel').optional().isIn(Object.values(WORKSPACE_PERMISSIONS)).withMessage('Invalid permission level'),
  body('expiresAt').optional().isISO8601().withMessage('Invalid expiration date'),
  body('isActive').optional().isBoolean().withMessage('Invalid active status'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { id } = req.params;
    const { permissionLevel, expiresAt, isActive } = req.body;

    const permission = await prisma.workspacePermission.findUnique({
      where: { id }
    });

    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permission not found'
      });
    }
    if (permission.workspace === WORKSPACES.HR) return rejectLegacyHrWriter(res);

    const targetUser = await prisma.user.findUnique({
      where: { id: permission.userId }
    });

    if (req.user.role === 'MANAGER' && targetUser?.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot modify admin permissions'
      });
    }

    if (isManager(req) && isAdminPermissionLevel(permission.permissionLevel)) {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot modify admin-level permissions'
      });
    }

    if (isManager(req) && isAdminPermissionLevel(permissionLevel)) {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot grant admin-level permissions'
      });
    }

    const updatedPermission = await prisma.workspacePermission.update({
      where: { id },
      data: {
        ...(permissionLevel && { permissionLevel }),
        ...(expiresAt !== undefined && { expiresAt: expiresAt ? new Date(expiresAt) : null }),
        ...(isActive !== undefined && { isActive }),
        grantedBy: req.user.id,
        grantedAt: new Date()
      },
      include: {
        user: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            email: true,
            username: true,
            role: true
          }
        },
        granter: {
          select: {
            id: true,
            firstName: true,
            lastName: true,
            username: true
          }
        }
      }
    });

    console.info('[workspace-permissions] user workspace permission updated', {
      actorId: req.user.id,
      permissionId: id,
      targetUserId: permission.userId,
      workspace: permission.workspace,
      permissionLevel: permissionLevel ?? permission.permissionLevel
    });

    res.json({
      success: true,
      data: updatedPermission
    });
  } catch (error) {
    console.error('Update workspace permission error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Revoke workspace permission
// @route   DELETE /api/workspace-permissions/:id
// @access  Private/Admin/Manager
router.delete('/:id', protect, authorize('ADMIN', 'MANAGER'), async (req: any, res: Response) => {
  try {
    const permission = await prisma.workspacePermission.findUnique({
      where: { id: req.params.id }
    });

    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permission not found'
      });
    }
    if (permission.workspace === WORKSPACES.HR) return rejectLegacyHrWriter(res);

    const targetUser = await prisma.user.findUnique({
      where: { id: permission.userId }
    });

    if (req.user.role === 'MANAGER' && targetUser?.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot revoke admin permissions'
      });
    }

    if (isManager(req) && isAdminPermissionLevel(permission.permissionLevel)) {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot revoke admin-level permissions'
      });
    }

    await prisma.workspacePermission.delete({
      where: { id: req.params.id }
    });

    console.info('[workspace-permissions] user workspace permission deleted', {
      actorId: req.user.id,
      permissionId: req.params.id,
      targetUserId: permission.userId,
      workspace: permission.workspace
    });

    res.json({
      success: true,
      message: 'Permission revoked successfully'
    });
  } catch (error) {
    console.error('Revoke workspace permission error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// ==================== ROLE WORKSPACE PERMISSIONS ====================

// @desc    Get all role workspace permissions
// @route   GET /api/workspace-permissions/role-permissions
// @access  Private/Admin
router.get('/role-permissions', protect, authorize('ADMIN', 'MANAGER'), async (req: any, res: Response) => {
  try {
    const role = req.query.role as string;
    const workspace = req.query.workspace as string;
    const whereClause: any = {};

    if (workspace) whereClause.workspace = workspace;
    if (role) whereClause.role = role;

    if (isManager(req)) {
      if (role === 'ADMIN') {
        return res.status(403).json({
          success: false,
          error: 'Managers cannot access admin role permissions'
        });
      }
      whereClause.role = { not: 'ADMIN' };
      if (role && role !== 'ADMIN') {
        whereClause.role = role;
      }
    }

    const permissions = await prisma.roleWorkspacePermission.findMany({
      where: whereClause,
      orderBy: [
        { role: 'asc' },
        { workspace: 'asc' }
      ]
    });

    res.json({
      success: true,
      data: permissions
    });
  } catch (error) {
    console.error('Get role workspace permissions error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Set role workspace permission
// @route   POST /api/workspace-permissions/role-permissions
// @access  Private/Admin
router.post('/role-permissions', protect, authorize('ADMIN'), [
  body('role').notEmpty().withMessage('Role is required'),
  body('workspace').isIn(Object.values(WORKSPACES)).withMessage('Invalid workspace'),
  body('permissionLevel').isIn(Object.values(WORKSPACE_PERMISSIONS)).withMessage('Invalid permission level'),
], async (req: any, res: Response) => {
  try {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({
        success: false,
        error: 'Validation failed',
        details: errors.array()
      });
    }

    const { role, workspace, permissionLevel } = req.body;

    if (req.user.role === 'MANAGER' && role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot modify admin role permissions'
      });
    }

    // Check if permission already exists
    const existingPermission = await prisma.roleWorkspacePermission.findUnique({
      where: {
        role_workspace: {
          role,
          workspace
        }
      }
    });

    let permission;
    if (existingPermission) {
      // Update existing permission
      permission = await prisma.roleWorkspacePermission.update({
        where: {
          role_workspace: {
            role,
            workspace
          }
        },
        data: {
          permissionLevel,
          isActive: true
        }
      });
    } else {
      // Create new permission
      permission = await prisma.roleWorkspacePermission.create({
        data: {
          role,
          workspace,
          permissionLevel
        }
      });
    }

    console.info('[workspace-permissions] role workspace permission upserted', {
      actorId: req.user.id,
      role,
      workspace,
      permissionLevel,
      mode: existingPermission ? 'update' : 'create'
    });

    res.status(201).json({
      success: true,
      data: permission
    });
  } catch (error) {
    console.error('Set role workspace permission error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Update role workspace permission
// @route   PUT /api/workspace-permissions/role-permissions/:id
// @access  Private/Admin/Manager
router.put('/role-permissions/:id', protect, authorize('ADMIN'), [
  body('permissionLevel').optional().isIn(Object.values(WORKSPACE_PERMISSIONS)).withMessage('Invalid permission level'),
  body('isActive').optional().isBoolean().withMessage('Invalid active status')
], async (req: any, res: Response) => {
  try {
    const { id } = req.params;
    const { permissionLevel, isActive } = req.body;

    const permission = await prisma.roleWorkspacePermission.findUnique({
      where: { id }
    });

    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permission not found'
      });
    }

    if (req.user.role === 'MANAGER' && permission.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot modify admin role permissions'
      });
    }

    const updatedPermission = await prisma.roleWorkspacePermission.update({
      where: { id },
      data: {
        ...(permissionLevel && { permissionLevel }),
        ...(isActive !== undefined && { isActive })
      }
    });

    console.info('[workspace-permissions] role workspace permission updated', {
      actorId: req.user.id,
      permissionId: id,
      role: permission.role,
      workspace: permission.workspace,
      permissionLevel: permissionLevel ?? permission.permissionLevel
    });

    res.json({
      success: true,
      data: updatedPermission
    });
  } catch (error) {
    console.error('Update role workspace permission error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

// @desc    Remove role workspace permission
// @route   DELETE /api/workspace-permissions/role-permissions/:id
// @access  Private/Admin
router.delete('/role-permissions/:id', protect, authorize('ADMIN'), async (req: any, res: Response) => {
  try {
    const permission = await prisma.roleWorkspacePermission.findUnique({
      where: { id: req.params.id }
    });

    if (!permission) {
      return res.status(404).json({
        success: false,
        error: 'Permission not found'
      });
    }

    if (req.user.role === 'MANAGER' && permission.role === 'ADMIN') {
      return res.status(403).json({
        success: false,
        error: 'Managers cannot modify admin role permissions'
      });
    }

    await prisma.roleWorkspacePermission.delete({
      where: { id: req.params.id }
    });

    console.info('[workspace-permissions] role workspace permission deleted', {
      actorId: req.user.id,
      permissionId: req.params.id,
      role: permission.role,
      workspace: permission.workspace
    });

    res.json({
      success: true,
      message: 'Role permission removed successfully'
    });
  } catch (error) {
    console.error('Remove role workspace permission error:', error);
    res.status(500).json({
      success: false,
      error: 'Server error'
    });
  }
});

export default router;
