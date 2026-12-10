import { randomUUID } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { PrismaClient } from '../../../backend/node_modules/@prisma/client';
import bcrypt from '../../../backend/node_modules/bcryptjs';
import { persianMonthKey } from '../../../backend/src/services/sellerCommitments/month';
import { loginThroughBrowser } from '../../support/browser-login';
import { assertNoHorizontalOverflow } from './design-system';

type ConfigurableJourney = (setup: {
  managerPage: Page; sellerPage: Page; sellerName: string; secondSellerName: string; outsiderName: string; indicatorLabel: string;
  revokeManagerSalesAccess: () => Promise<void>;
}) => Promise<void>;

export async function runCommitmentsJourney(managerPage: Page, sellerPage: Page, configurableJourney?: ConfigurableJourney) {
  const url = process.env.LOCAL_QA_DATABASE_URL || 'postgresql://postgres:sabalanerp-local-only@127.0.0.1:55432/sabalanerp?connection_limit=4&pool_timeout=10';
  const location = new URL(url);
  if (!['localhost','127.0.0.1','postgres'].includes(location.hostname) || !/^\/(?:sabalanerp|sab520_qa_\d+)$/.test(location.pathname))
    throw new Error('Expected the existing local QA database');
  const db = new PrismaClient({datasources: {db: {url}}});
  const [manager, seller, kept, added, outsider] = Array.from({length: 5}, () => randomUUID());
  const ids = [manager, seller, kept, added, outsider];
  const names = ['مدیر آزمون', 'فروشنده اول', 'فروشنده دوم', 'فروشنده سوم', 'فروشنده بیرون'];
  const suffix = randomUUID().slice(0,8);
  const label = (id: string) => names[ids.indexOf(id)] + ' ' + suffix;
  const password = randomUUID();
  const departmentId = randomUUID();
  const customerId = randomUUID();
  const contractId = randomUUID();
  const reference = 'QA-' + suffix;
  const metric = 'مبلغ قراردادهای قطعی';
  let configurableJourneyStarted = false;
  try {
    const hash = await bcrypt.hash(password, 4);
    await db.$transaction(async tx => {
      await tx.department.create({data: {id: departmentId, name: departmentId, namePersian: departmentId}});
      for (const id of ids) await tx.user.create({data: {id, username: id, email: id + '@example.invalid', password: hash,
        firstName: names[ids.indexOf(id)], lastName: suffix, departmentId: id === outsider ? null : departmentId,
        workspacePermissions: {create: {workspace: 'sales', permissionLevel: id === manager ? 'admin' : 'view'}}}});
      await tx.crmCustomer.create({data: {id: customerId, firstName: 'مشتری', lastName: suffix}});
      const contract = await tx.salesContract.create({data: {id: contractId, contractNumber: reference, title: reference,
        titlePersian: reference, content: '', customerId, departmentId, createdBy: seller, responsibleSellerId: seller,
        totalAmount: '240000000000', currency: 'IRR', commercialFlowVersion: 1, commercialRevision: 1,
        salesApprovalRevision: 1, customerAcceptanceRevision: 1, status: 'SIGNED'}});
      await tx.accountingAuditLog.create({data: {action: 'COMMERCIAL_CUSTOMER_PAPER_ACCEPTED', actorId: seller,
        entityType: 'SalesContract', entityId: contractId, contractId, afterState: JSON.parse(JSON.stringify(contract))}});
      const month = persianMonthKey(new Date());
      await tx.sellerCommitmentRevision.createMany({data: [
        {sellerId: seller, metric: 'FINALIZED_CONTRACT', targetToman: '10000000000'},
        {sellerId: kept, metric: 'FINALIZED_CONTRACT', targetToman: '10000000000'},
        {sellerId: seller, metric: 'CASH_RECEIPTS', targetToman: '1000.25'},
      ].map(target => ({...target, month, revision: 1, actorId: manager, requestId: randomUUID()}))});
    });
    const open = async (page: Page, id: string) => {
      await loginThroughBrowser(page, id, password);
      await page.goto('/dashboard/sales');
      await page.getByRole('link', {name: /برنامه و بودجه فروشندگان/}).click();
    };
    await open(managerPage, manager);
    if (configurableJourney) {
      await open(sellerPage, seller);
      configurableJourneyStarted = true;
      await configurableJourney({managerPage, sellerPage, sellerName: label(seller), secondSellerName: label(kept),
        outsiderName: label(outsider), indicatorLabel: 'شمار قرارداد آزمون ' + suffix,
        revokeManagerSalesAccess: async () => {
          await db.workspacePermission.update({where: {userId_workspace: {userId: manager, workspace: 'sales'}},
            data: {permissionLevel: 'none'}});
        },
      });
      return;
    }
    await expect(managerPage.getByRole('combobox', {name: 'ماه شمسی'})).toBeVisible();
    await expect(managerPage.getByRole('combobox', {name: 'سال', exact: true})).toBeVisible();
    const metricFilter = managerPage.getByRole('combobox', {name: 'شاخص مقایسه'});
    await metricFilter.click();
    await managerPage.getByRole('option', {name: 'وصول نقدی', exact: true}).click();
    await expect(metricFilter).toHaveText('وصول نقدی');
    await metricFilter.click();
    await managerPage.getByRole('option', {name: metric, exact: true}).click();
    await expect(managerPage.getByRole('button', {name: /^پیشرفت اهداف فروش/})).toHaveCount(0);
    await managerPage.getByRole('button', {name: 'تعیین گروهی اهداف'}).click();
    const sheet = managerPage.getByRole('dialog', {name: 'تعیین گروهی اهداف'});
    await sheet.getByRole('checkbox', {name: 'همه فروشندگان'}).check();
    await expect(sheet.getByText(label(outsider))).toHaveCount(0);
    await sheet.getByRole('checkbox', {name: metric, exact: true}).check();
    await sheet.getByLabel('هدف هر فروشنده (تومان) · ' + metric).fill('20000000000');
    await sheet.getByRole('button', {name: 'بررسی اهداف'}).click();
    await expect(sheet.getByRole('checkbox', {name: new RegExp(label(kept))})).not.toBeChecked();
    await sheet.getByRole('checkbox', {name: new RegExp(label(seller))}).check();
    await sheet.getByRole('button', {name: 'ثبت اهداف'}).click();
    await expect(sheet).toHaveCount(0);
    const comparison = (id: string) => managerPage.getByRole('group', {name: label(id), exact: true});
    await expect(managerPage.getByText(/^آخرین به‌روزرسانی/)).toBeVisible();
    await expect(comparison(seller)).toContainText('۱۲۰٪');
    await expect(comparison(kept)).toContainText('۱۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان');
    await expect(comparison(added)).toContainText('۲۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان');
    await expect(comparison(outsider)).toHaveCount(0);
    await comparison(added).getByRole('button', {name: 'ویرایش هدف'}).click();
    const edit = managerPage.getByRole('dialog', {name: 'ویرایش هدف'});
    const amount = edit.getByLabel('هدف هر فروشنده (تومان)');
    await amount.fill('0');
    await expect(amount).toHaveAttribute('aria-invalid', 'true');
    await expect(edit.getByRole('button', {name: 'ثبت هدف'})).toBeDisabled();
    await amount.fill('25000000000');
    await edit.getByRole('button', {name: 'ثبت هدف'}).click();
    await expect(comparison(added)).toContainText('۲۵٬۰۰۰٬۰۰۰٬۰۰۰ تومان');

    await sellerPage.setViewportSize({width: 390, height: 844});
    await loginThroughBrowser(sellerPage, seller, password);
    await sellerPage.clock.install();
    await sellerPage.goto('/dashboard/sales');
    const ring = sellerPage.getByRole('button', {name: /^پیشرفت اهداف فروش/});
    const progress = sellerPage.getByRole('region', {name: /^اهداف فروش/});
    await expect(ring).toHaveAttribute('aria-expanded', 'false');
    await expect(ring).toHaveAccessibleName(/۱۲۰٪/);
    const embers = ring.locator('..').locator(':scope > span[aria-hidden="true"]');
    const emberOffset = () => embers.evaluate(element => new DOMMatrix(getComputedStyle(element, '::before').transform).m41);
    const maskedDetails = sellerPage.locator(`[id="${await ring.getAttribute('aria-controls')}"] > div`).first();
    for (const width of [390, 426, 584, 1280]) {
      await sellerPage.setViewportSize({width, height: 844});
      const topbar = sellerPage.locator('[data-dashboard-topbar]');
      const collapsedHeight = (await topbar.boundingBox())!.height;
      await ring.click();
      await expect(progress).toBeVisible();
      const [ringBox, panelBox, headerBox] = await Promise.all([
        ring.boundingBox(), progress.boundingBox(), topbar.boundingBox(),
      ]);
      expect(headerBox!.height).toBe(collapsedHeight);
      expect(panelBox!.x).toBeGreaterThanOrEqual(ringBox!.x + ringBox!.width);
      expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(headerBox!.x + headerBox!.width);
      expect(panelBox!.y).toBeLessThan(ringBox!.y + ringBox!.height / 2);
      expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(headerBox!.y + headerBox!.height);
      if (width <= 426) {
        await expect(progress).toHaveCSS('height', '54px');
        await expect(progress.getByText('قرارداد قطعی', {exact: true})).toBeVisible();
        await expect(progress.getByText('۲۴ میلیارد', {exact: true})).toBeVisible();
        expect(await progress.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
      }
      if (width === 426) {
        await expect.poll(emberOffset).toBeGreaterThan(0);
        await expect(maskedDetails).toHaveCSS('mask-position', '0% 50%');
      }
      await assertNoHorizontalOverflow(sellerPage);
      await ring.click();
      await expect(progress).toBeHidden();
      if (width === 426) {
        await expect.poll(emberOffset).toBeLessThan(0);
        await expect(maskedDetails).toHaveCSS('mask-position', '100% 50%');
      }
    }
    await sellerPage.emulateMedia({reducedMotion: 'reduce'});
    expect(await embers.evaluate(element => getComputedStyle(element, '::before').transitionDuration)).toBe('0s');
    await sellerPage.setViewportSize({width: 390, height: 844});
    await ring.click();
    await expect(progress.getByRole('progressbar', {name: metric})).toHaveAttribute('aria-valuetext', '۱۲۰٪');
    await expect(progress).toContainText('۲۴٬۰۰۰٬۰۰۰٬۰۰۰ تومان');
    await progress.getByRole('button', {name: 'شاخص بعدی · وصول نقدی'}).click();
    await expect(progress.getByRole('progressbar', {name: 'وصول نقدی'})).toHaveAttribute('aria-valuetext', '۰٪');
    await expect(progress).toContainText('۱٬۰۰۰٫۲۵ تومان');
    await sellerPage.clock.fastForward(65_000);
    await expect(progress).toBeVisible();
    await ring.click();
    await expect(progress).toBeHidden();
    await sellerPage.clock.fastForward(60_000);
    await expect(progress).toBeVisible();
    await sellerPage.clock.fastForward(5_000);
    await expect(progress).toBeHidden();
    await sellerPage.getByRole('link', {name: /برنامه و بودجه فروشندگان/}).click();
    await expect(ring).toHaveAccessibleName(/۱۲۰٪/);
    await expect(sellerPage.getByText(/^آخرین به‌روزرسانی/)).toBeVisible();
    const pageContent = sellerPage.locator('[data-dashboard-main]');
    await expect(pageContent.getByText('۱۲۰٪', {exact: true})).toBeVisible();
    await expect(pageContent.getByText('۲۴٬۰۰۰٬۰۰۰٬۰۰۰ تومان', {exact: true})).toBeVisible();
    await expect(sellerPage.getByRole('button', {name: 'تعیین گروهی اهداف'})).toHaveCount(0);
    const details = sellerPage.getByRole('button', {name: 'ریز عملکرد و سابقه'}).first();
    await expect(details).toHaveCSS('direction','rtl');
    await assertNoHorizontalOverflow(sellerPage);
    await details.click();
    const evidence = sellerPage.getByRole('dialog', {name: metric});
    await expect(evidence.getByText(reference, {exact: false})).toBeVisible();
    await expect(evidence.getByText('۲۴٬۰۰۰٬۰۰۰٬۰۰۰ تومان', {exact: true})).toBeVisible();
    await expect(evidence.getByText('۱۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان', {exact: true})).toBeVisible();
    await expect(evidence.getByText('۲۰٬۰۰۰٬۰۰۰٬۰۰۰ تومان', {exact: true})).toBeVisible();
    await assertNoHorizontalOverflow(sellerPage);
    await sellerPage.keyboard.press('Escape');
    await expect(evidence).toHaveCount(0);
    await expect(details).toBeFocused();
  } finally {
    try {
      await db.$transaction(async tx => {
        if (configurableJourneyStarted) {
          await tx.salesTeamGoalRevision.deleteMany({where: {goal: {createdById: manager}}});
          await tx.salesTeamGoalMember.deleteMany({where: {goal: {createdById: manager}}});
          await tx.salesTeamGoal.deleteMany({where: {createdById: manager}});
          const goals = await tx.sellerGoal.findMany({where: {sellerId: {in: ids}}, select: {id: true}});
          await tx.sellerGoalRevision.deleteMany({where: {goalId: {in: goals.map(goal => goal.id)}}});
          await tx.sellerGoal.deleteMany({where: {sellerId: {in: ids}}});
          const indicators = await tx.sellerGoalIndicator.findMany({where: {departmentId}, select: {id: true}});
          await tx.sellerGoalIndicatorVersion.deleteMany({where: {indicatorId: {in: indicators.map(indicator => indicator.id)}}});
          await tx.sellerGoalIndicator.deleteMany({where: {departmentId}});
        }
        await tx.sellerCommitmentRevision.deleteMany({where: {sellerId: {in: ids}}});
        await tx.accountingAuditLog.deleteMany({where: {contractId}});
        await tx.salesContract.deleteMany({where: {id: contractId}});
        await tx.crmCustomer.deleteMany({where: {id: customerId}});
        await tx.workspacePermission.deleteMany({where: {userId: {in: ids}}});
        const sessions = await tx.authSession.findMany({where: {userId: {in: ids}}, select: {id: true}});
        await tx.notificationEvent.deleteMany({where: {resourceType: 'AuthSession', resourceId: {in: sessions.map(row => row.id)}}});
        await tx.authenticationEvent.deleteMany({where: {userId: {in: ids}}});
        await tx.user.deleteMany({where: {id: {in: ids}}});
        await tx.department.deleteMany({where: {id: departmentId}});
      });
    } finally {await db.$disconnect();}
  }
}
