import { Router, type Response } from 'express';
import { prisma } from '../lib/prisma';
import { protect } from '../middleware/auth';
import { requireWorkspaceAccess, WORKSPACES, WORKSPACE_PERMISSIONS, type WorkspaceRequest } from '../middleware/workspace';
import { readCommitments, readCommitmentDetails, readPersonalCommitments, saveTarget } from '../services/sellerCommitments/service';
import { compareCommitments, readAssignmentTargets, saveBulkTargets } from '../services/sellerCommitments/management';
import { CommitmentError } from '../services/sellerCommitments/types';
import { salesReportAccessFor } from './salesReportAccess';

const router = Router();
router.use(protect, requireWorkspaceAccess(WORKSPACES.SALES, WORKSPACE_PERMISSIONS.VIEW));

const respond = (work: (req: WorkspaceRequest) => Promise<unknown>) => async (req: WorkspaceRequest, res: Response) => {
  try {
    res.json({success: true, data: await work(req)});
  } catch (error) {
    if (error instanceof CommitmentError) res.status(error.status).json({success: false, error: error.message});
    else {
      console.error('Seller commitments request failed', error);
      res.status(500).json({success: false, error: 'دریافت یا ثبت تعهد فروش انجام نشد.'});
    }
  }
};

router.get('/', respond(req => readCommitments(prisma, salesReportAccessFor(req), req.query)));
router.get('/personal', respond(req => readPersonalCommitments(prisma, salesReportAccessFor(req))));
router.get('/details', respond(req => readCommitmentDetails(prisma, salesReportAccessFor(req), req.query)));
router.get('/comparison', respond(req => compareCommitments(prisma, salesReportAccessFor(req), req.query)));
router.get('/targets', respond(req => readAssignmentTargets(prisma, salesReportAccessFor(req), req.query)));
router.put('/targets', respond(req => saveBulkTargets(prisma, salesReportAccessFor(req), req.body)));
router.put('/target', respond(req => saveTarget(prisma, salesReportAccessFor(req), req.body || {})));

export default router;
