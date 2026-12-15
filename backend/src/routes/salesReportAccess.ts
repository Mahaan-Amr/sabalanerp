import { WORKSPACE_PERMISSIONS, type WorkspaceRequest } from '../middleware/workspace';
import type { SalesReportAccess } from '../services/salesReportingService';

export const salesReportAccessFor = (req: WorkspaceRequest): SalesReportAccess => ({
  userId: req.user!.id,
  role: req.user!.role,
  departmentId: req.user!.departmentId,
  canManage: req.user!.role === 'ADMIN' || req.workspacePermission === WORKSPACE_PERMISSIONS.ADMIN,
  canCompany: req.user!.role === 'ADMIN',
  canOpenSalesSource: true,
});
