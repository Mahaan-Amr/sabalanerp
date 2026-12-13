import { Router, type Response } from 'express';
import { prisma } from '../lib/prisma';
import { protect } from '../middleware/auth';
import { requireWorkspaceAccess, WORKSPACES, WORKSPACE_PERMISSIONS, type WorkspaceRequest } from '../middleware/workspace';
import { readCommitments, readCommitmentDetails, readPersonalCommitments, saveTarget } from '../services/sellerCommitments/service';
import { compareCommitments, readAssignmentTargets, saveBulkTargets } from '../services/sellerCommitments/management';
import { CommitmentError } from '../services/sellerCommitments/types';
import { changeGoalIndicator, createGoalIndicator, readGoalCatalog } from '../services/sellerGoals/indicators';
import { assignSellerGoals, changeSellerGoal, listSellerGoals, previewSellerGoal, readSellerGoal } from '../services/sellerGoals/goals';
import { changeTeamGoal, createTeamGoal, listTeamGoals, readTeamGoalHistory } from '../services/sellerGoals/teamGoals';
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

router.get('/team-goals', respond(req => listTeamGoals(prisma, salesReportAccessFor(req), req.query)));
router.post('/team-goals', respond(req => createTeamGoal(prisma, salesReportAccessFor(req), req.body)));
router.get('/team-goals/:id/history', respond(req => readTeamGoalHistory(prisma, salesReportAccessFor(req), req.params.id)));
router.put('/team-goals/:id', respond(req => changeTeamGoal(prisma, salesReportAccessFor(req), req.params.id, req.body, false)));
router.delete('/team-goals/:id', respond(req => changeTeamGoal(prisma, salesReportAccessFor(req), req.params.id, req.body, true)));

router.get('/configurable/catalog', respond(req => readGoalCatalog(prisma, salesReportAccessFor(req))));
router.post('/configurable/indicators', respond(req => createGoalIndicator(prisma, salesReportAccessFor(req), req.body)));
router.put('/configurable/indicators/:id', respond(req => changeGoalIndicator(prisma, salesReportAccessFor(req), req.params.id, req.body, false)));
router.delete('/configurable/indicators/:id', respond(req => changeGoalIndicator(prisma, salesReportAccessFor(req), req.params.id, req.body, true)));
router.get('/configurable/goals', respond(req => listSellerGoals(prisma, salesReportAccessFor(req), req.query)));
router.get('/configurable/goals/:id', respond(req => readSellerGoal(prisma, salesReportAccessFor(req), req.params.id)));
router.post('/configurable/goals', respond(req => assignSellerGoals(prisma, salesReportAccessFor(req), req.body)));
router.put('/configurable/goals/:id', respond(req => changeSellerGoal(prisma, salesReportAccessFor(req), req.params.id, req.body, false)));
router.delete('/configurable/goals/:id', respond(req => changeSellerGoal(prisma, salesReportAccessFor(req), req.params.id, req.body, true)));
router.post('/configurable/preview', respond(req => previewSellerGoal(prisma, salesReportAccessFor(req), req.body)));

export default router;
