import { expect, test, type Page } from '@playwright/test';
import { loginAsAdmin as login, seedContractNavigation, setViewportAndZoom, waitForStableState } from './support/design-system';

const semanticColors = async (page: Page) =>
  page.locator('.sds-workspace').evaluate((element) => {
    const style = getComputedStyle(element);
    const rootStyle = getComputedStyle(document.documentElement);
    return {
      foreground: style.color,
      primary: rootStyle.getPropertyValue('--sds-text-primary').trim(),
      panel: rootStyle.getPropertyValue('--sds-surface-panel').trim(),
      focus: rootStyle.getPropertyValue('--sds-focus-ring').trim()
    };
  });

test('Sales landing and the first contract step use the minimal shared workflow language', async ({ page }) => {
  // A cold sibling entry can make Next dev fully reload the currently open wizard.
  // Finish that compilation before asserting the intentional document navigation.
  const openCompiledRoute = async (path: string) => {
    const response = await page.request.get(path);
    expect(response.ok()).toBe(true);
    try {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes('net::ERR_ABORTED')) throw error;
      await page.goto(path, { waitUntil: 'domcontentloaded' });
    }
    await expect(page).toHaveURL(new URL(path, page.url()).href);
  };

  test.setTimeout(180_000);
  await login(page);
  await page.goto('/dashboard/sales');

  const landing = page.locator('.sds-landing');
  await expect(landing.getByRole('heading', { name: 'کارهای فروش', exact: true })).toBeVisible();
  await expect(landing.getByRole('link', { name: 'ایجاد قرارداد', exact: true })).toHaveAttribute('href', '/dashboard/sales/contracts/create');
  const landingGradients = new Map<string, string>();
  for (const theme of ['light', 'dark']) {
    await page.evaluate(value => document.documentElement.setAttribute('data-theme', value), theme);
    landingGradients.set(theme, await landing.locator('.sds-landing-header').evaluate(header => getComputedStyle(header).backgroundImage));
  }
  for (const description of [
    'لیست قراردادها، وضعیت امضا، چاپ و تایید',
    'شروع ثبت قرارداد با جریان موبایل‌فرست',
    'ثبت مشتری جدید و تکمیل اطلاعات CRM',
    'افزودن سنگ، ابعاد و قیمت پایه فروش',
    'مرور عملکرد و وضعیت قراردادهای فروش',
  ]) {
    await expect(page.getByText(description, { exact: true })).toHaveCount(0);
  }

  await page.evaluate(() => localStorage.removeItem('contractWizardState'));
  await page.goto('/dashboard/sales/contracts/create');

  const workflow = page.locator('section.sds-workspace[aria-labelledby].sds-glass-workflow');
  await expect(workflow).toBeVisible();
  await expect(workflow.getByText('شماره احتمالی قرارداد', { exact: true })).toBeVisible();

  const progress = workflow.getByRole('navigation', { name: 'مراحل ایجاد قرارداد' });
  await expect(progress.getByRole('button')).toHaveCount(7);
  const progressBox = await progress.boundingBox();
  const stepContentBox = await workflow.locator('.step-content-card').boundingBox();
  expect(progressBox).not.toBeNull();
  expect(stepContentBox).not.toBeNull();
  expect(stepContentBox!.y - (progressBox!.y + progressBox!.height)).toBeGreaterThanOrEqual(16);
  const firstStep = progress.getByRole('button', { name: 'تاریخ قرارداد' });
  const firstStepBox = await firstStep.locator('.sds-workflow-step-icon').boundingBox();
  const firstStepIconBox = await firstStep.locator('svg').boundingBox();
  expect(firstStepBox).not.toBeNull();
  expect(firstStepIconBox).not.toBeNull();
  expect(Math.abs(
    firstStepBox!.x + firstStepBox!.width / 2 -
      (firstStepIconBox!.x + firstStepIconBox!.width / 2),
  )).toBeLessThanOrEqual(1);
  expect(Math.abs(
    firstStepBox!.y + firstStepBox!.height / 2 -
      (firstStepIconBox!.y + firstStepIconBox!.height / 2),
  )).toBeLessThanOrEqual(1);

  const next = workflow.getByRole('button', { name: /^(?:بعدی|ادامه:)/ });
  const previous = workflow.getByRole('button', { name: 'قبلی', exact: true });
  const nextBox = await next.boundingBox();
  const previousBox = await previous.boundingBox();
  expect(nextBox).not.toBeNull();
  expect(previousBox).not.toBeNull();
  expect(nextBox!.x).toBeGreaterThan(previousBox!.x);

  const nextIconBox = await next.locator('svg').boundingBox();
  const nextLabelBox = await next.getByText(/^ادامه:/).boundingBox();
  const previousIconBox = await previous.locator('svg').boundingBox();
  const previousLabelBox = await previous.getByText('قبلی', { exact: true }).boundingBox();
  expect(nextIconBox).not.toBeNull();
  expect(nextLabelBox).not.toBeNull();
  expect(previousIconBox).not.toBeNull();
  expect(previousLabelBox).not.toBeNull();
  expect(nextLabelBox!.x).toBeGreaterThan(nextIconBox!.x);
  expect(previousIconBox!.x).toBeGreaterThan(previousLabelBox!.x);
  expect(Math.abs(
    nextIconBox!.y + nextIconBox!.height / 2 -
      (nextLabelBox!.y + nextLabelBox!.height / 2),
  )).toBeLessThanOrEqual(2);
  expect(Math.abs(
    previousIconBox!.y + previousIconBox!.height / 2 -
      (previousLabelBox!.y + previousLabelBox!.height / 2),
  )).toBeLessThanOrEqual(2);

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  const light = await semanticColors(page);
  const workflowHeader = workflow.locator(':scope > header');
  expect(await workflowHeader.evaluate(header => getComputedStyle(header).backgroundImage)).toBe(landingGradients.get('light'));
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const dark = await semanticColors(page);
  expect(await workflowHeader.evaluate(header => getComputedStyle(header).backgroundImage)).toBe(landingGradients.get('dark'));
  expect(dark.primary).not.toBe(light.primary);
  expect(dark.panel).not.toBe(light.panel);

  await page.setViewportSize({ width: 390, height: 844 });
  const mobileFits = await workflow.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  });
  expect(mobileFits).toBe(true);
  await expect(next).toBeVisible();
  await expect(previous).toBeVisible();

  await page.setViewportSize({ width: 780, height: 844 });
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  expect(await workflow.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
  await page.evaluate(() => { document.documentElement.style.zoom = ''; });

  await page.evaluate(() => localStorage.removeItem('contractWizardState'));
  await openCompiledRoute('/dashboard/sales/contracts/collaboration/create');
  const collaborationWorkflow = page.locator('section.sds-workspace[aria-labelledby].sds-glass-workflow');
  await expect(collaborationWorkflow).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('banner').getByRole('heading', { name: 'قرارداد همکاری در فروش', exact: true })).toBeVisible();

  await page.route('**/sales/contracts/e2e-edit', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          id: 'e2e-edit',
          status: 'DRAFT',
          contractNumber: 'E2E-EDIT',
          accountingEditLocked: false,
          canOpenCorrectionEdit: false,
          contractData: {
            contractKind: 'standard',
            contractDate: '1405/05/05',
            contractNumber: 'E2E-EDIT',
            creatorSequenceNumber: 1002,
            customerId: 'e2e-customer',
            customer: {
              id: 'e2e-customer',
              firstName: 'مشتری',
              lastName: 'آزمایشی',
              customerType: 'PERSON',
              status: 'ACTIVE',
              projectAddresses: [],
              phoneNumbers: [],
              isBlacklisted: false,
              isLocked: false
            },
            projectId: '',
            project: null,
            selectedProductTypeForAddition: null,
            products: [],
            serviceRows: [],
            deliveries: [],
            payment: { payments: [], currency: 'تومان', totalContractAmount: 0 },
            discount: null,
            signature: null
          },
          productGraphProjection: { revision: 0 }
        }
      })
    });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openCompiledRoute('/dashboard/sales/contracts/e2e-edit/edit');
  const editWorkflow = page.locator('section.sds-workspace[aria-labelledby].sds-glass-workflow');
  await expect(page.getByRole('banner').getByRole('heading', { name: 'ویرایش قرارداد', exact: true })).toBeVisible();
  const editProgress = editWorkflow.getByRole('navigation', { name: 'مراحل ویرایش قرارداد' });
  await editProgress.getByRole('button', { name: 'انتخاب مشتری' }).click();
  const createCustomer = editWorkflow.getByRole('button', { name: 'ایجاد مشتری', exact: true }).first();
  const createCustomerIconBox = await createCustomer.locator('svg').boundingBox();
  const createCustomerLabelBox = await createCustomer.getByText('ایجاد مشتری', { exact: true }).boundingBox();
  const createCustomerStyle = await createCustomer.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      paddingInlineStart: style.paddingInlineStart,
      paddingInlineEnd: style.paddingInlineEnd,
    };
  });
  expect(createCustomerIconBox).not.toBeNull();
  expect(createCustomerLabelBox).not.toBeNull();
  expect(Math.abs(
    createCustomerIconBox!.y + createCustomerIconBox!.height / 2 -
      (createCustomerLabelBox!.y + createCustomerLabelBox!.height / 2),
  )).toBeLessThanOrEqual(1);
  const customerNames = editWorkflow.locator('button h4');
  if (await customerNames.count()) {
    expect(await customerNames.evaluateAll((names) => names.every((name) => {
      const color = getComputedStyle(name).color;
      return color !== 'rgb(0, 0, 0)' && color !== 'rgba(0, 0, 0, 1)';
    }))).toBe(true);
  }
  await editProgress.getByRole('button', { name: 'مدیریت پروژه' }).click();
  const createProjectActions = editWorkflow.getByRole('button', { name: 'ایجاد پروژه', exact: true });
  expect(await createProjectActions.count()).toBeGreaterThan(0);
  const createProject = createProjectActions.first();
  await expect(createProject).toBeVisible();
  const createProjectIconBox = await createProject.locator('svg').boundingBox();
  const createProjectLabelBox = await createProject.getByText('ایجاد پروژه', { exact: true }).boundingBox();
  const createProjectStyle = await createProject.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      height: element.getBoundingClientRect().height,
      paddingInlineStart: style.paddingInlineStart,
      paddingInlineEnd: style.paddingInlineEnd,
    };
  });
  expect(createProjectStyle).toEqual(createCustomerStyle);
  expect(createProjectIconBox).not.toBeNull();
  expect(createProjectLabelBox).not.toBeNull();
  expect(Math.abs(
    createProjectIconBox!.y + createProjectIconBox!.height / 2 -
      (createProjectLabelBox!.y + createProjectLabelBox!.height / 2),
  )).toBeLessThanOrEqual(1);
  await expect(editProgress.getByRole('button', { name: 'مدیریت پروژه' })).toHaveAttribute('aria-current', 'step');
  expect(await editWorkflow.locator(':scope > header').evaluate(header => getComputedStyle(header).backgroundImage))
    .toBe(await page.locator('html').getAttribute('data-theme') === 'light' ? landingGradients.get('light') : landingGradients.get('dark'));

  await page.setViewportSize({ width: 390, height: 844 });
  const editStagePicker = editProgress.getByRole('combobox', { name: /مدیریت پروژه/ });
  await editStagePicker.click();
  const editOptions = page.getByRole('listbox', { name: /مدیریت پروژه/ });
  await expect(editOptions).toHaveAttribute('data-erp-dropdown-material', 'glass');
  await editOptions.getByRole('option', { name: 'تاریخ قرارداد' }).click();
  await expect(editProgress.getByRole('combobox', { name: /تاریخ قرارداد/ })).toBeVisible();
});

test('Contract recovery presents takeover as primary and opens a blank independent contract', async ({ page }) => {
  await login(page);
  const currentUser = await page.evaluate(async () => {
    const response = await fetch('/api/auth/me');
    return (await response.json()).data;
  });
  const draftId = 'e2e-owned-creation-draft';
  const recoveryPayload = {
    version: 1,
    updatedAt: Date.now(),
    currentStep: 2,
    contractDateChanged: false,
    wizardData: {
      contractKind: 'standard',
      contractDate: '1405/05/05',
      contractNumber: '',
      creatorSequenceNumber: null,
      customerId: 'e2e-customer',
      customer: null,
      projectId: '',
      project: null,
      selectedProductTypeForAddition: null,
      products: [],
      serviceRows: [],
      deliveries: [],
      payment: { payments: [], currency: 'تومان', totalContractAmount: 0 },
      discount: null,
      signature: null,
    },
  };
  await page.route('**/sales/contract-edit-sessions/creation-draft/discover', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          draftId,
          activeElsewhere: true,
          updatedAt: new Date().toISOString(),
          recovery: {
            scope: { userId: currentUser.id, draftId, schemaVersion: 2, baseRevision: 0 },
            sequence: 1,
            updatedAt: Date.now(),
            payload: recoveryPayload,
          },
        },
      }),
    });
  });
  await page.route(`**/sales/contract-edit-sessions/${draftId}/discard`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });
  await page.evaluate(() => {
    localStorage.removeItem('contractWizardState');
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('sabalan-contract-active-draft:')) localStorage.removeItem(key);
    }
  });
  await page.goto('/dashboard/sales/contracts/create');

  const recovery = page.getByRole('status').filter({
    hasText: 'این قرارداد در محل دیگری در حال ویرایش است',
  });
  await expect(recovery).toBeVisible();
  const takeover = recovery.getByRole('button', { name: 'ادامه ویرایش در اینجا', exact: true });
  const fresh = recovery.getByRole('button', { name: 'ایجاد قرارداد جدید', exact: true });
  await expect(takeover).toBeVisible();
  await expect(fresh).toBeVisible();

  const styles = await Promise.all([takeover, fresh].map((action) => action.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      background: style.backgroundColor,
      border: style.borderColor,
      height: element.getBoundingClientRect().height,
    };
  })));
  expect(styles[0].height).toBeGreaterThanOrEqual(44);
  expect(styles[1].height).toBeGreaterThanOrEqual(44);
  expect(styles[0].background).not.toBe('rgba(0, 0, 0, 0)');
  expect(styles[0].background).not.toBe('transparent');
  expect(styles[0].background).not.toBe(styles[1].background);
  expect(styles[1].border).not.toBe('rgba(0, 0, 0, 0)');
  const lockedDraftId = await page.evaluate(() => Object.entries(localStorage)
    .find(([key]) => key.startsWith('sabalan-contract-active-draft:'))?.[1]);
  expect(lockedDraftId).toBeTruthy();

  await fresh.click();
  await expect(page).toHaveURL(/\/dashboard\/sales\/contracts\/create\?fresh=1$/);
  await expect(recovery).toBeHidden();
  await expect(page.getByRole('navigation', { name: 'مراحل ایجاد قرارداد' })
    .getByRole('button', { name: 'تاریخ قرارداد', exact: true })).toBeVisible();
  const freshDraftId = await page.evaluate(() => Object.entries(localStorage)
    .find(([key]) => key.startsWith('sabalan-contract-active-draft:'))?.[1]);
  expect(freshDraftId).toBeUndefined();
});

test('Guard renders through the semantic interface in both themes and mobile width', async ({ page }) => {
  await login(page);
  await page.goto('/dashboard/security');

  const workspace = page.locator('[data-dashboard-main] .sds-landing-fill');
  await expect(workspace).toHaveCount(1);
  await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: 'داشبورد گارد', exact: true })).toBeVisible();

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'light'));
  const light = await semanticColors(page);
  expect(light.primary).not.toBe('');
  expect(light.panel).not.toBe('');
  expect(light.focus).not.toBe('');

  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  const dark = await semanticColors(page);
  expect(dark.primary).not.toBe(light.primary);
  expect(dark.panel).not.toBe(light.panel);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'بازکردن منوی اصلی' }).click();
  await expect(page.getByRole('dialog', { name: 'گارد' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'بستن منوی اصلی' }).last()).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'گارد' }).getByRole('button', { name: 'تغییر فضای کاری' })).toBeVisible();
  await page.getByRole('button', { name: 'بستن منوی اصلی' }).last().click();
  await expect(page.getByRole('dialog', { name: 'گارد' })).toHaveCount(0);
  const workspaceFits = await page.locator('[data-dashboard-main] .sds-landing-fill').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  });
  expect(workspaceFits).toBe(true);
});

test('Product Selection restores into the shared interface without changing persisted meaning', async ({ page }) => {
  await login(page);
  await seedContractNavigation(page, await page.evaluate(() => {
    return {
      currentStep: 4,
      wizardData: {
        contractKind: 'standard',
        contractDate: '1405/05/05',
        contractNumber: '',
        creatorSequenceNumber: null,
        customerId: '',
        customer: null,
        projectId: '',
        project: null,
        selectedProductTypeForAddition: null,
        products: [
          {
            rowId: 'source-row',
            productId: 'catalog-source',
            product: {},
            productType: 'longitudinal',
            stoneCode: 'S-01',
            stoneName: 'سنگ مادر',
            diameterOrWidth: 40,
            length: 2,
            width: 40,
            quantity: 1,
            squareMeters: 0.8,
            pricePerSquareMeter: 100000,
            totalPrice: 80000,
            description: '',
            currency: 'تومان',
            lengthUnit: 'm',
            widthUnit: 'cm',
            isMandatory: false,
            mandatoryPercentage: 25,
            originalTotalPrice: 80000,
            isCut: false,
            cutType: null,
            originalWidth: 40,
            originalLength: 2,
            cuttingCost: 0,
            cuttingCostPerMeter: 0,
            cutDescription: '',
            remainingStones: [],
            cutDetails: [],
            usedRemainingStones: [],
            totalUsedRemainingWidth: 0,
            totalUsedRemainingLength: 0,
            appliedSubServices: [],
            totalSubServiceCost: 0,
            usedLengthForSubServices: 0,
            usedSquareMetersForSubServices: 0
          },
          {
            rowId: 'legacy-source-row',
            productId: 'catalog-stair-source',
            product: {},
            productType: 'stair',
            stoneCode: 'ST-01',
            stoneName: 'سنگ پله مادر',
            diameterOrWidth: 40,
            length: 1,
            width: 40,
            quantity: 1,
            squareMeters: 0.4,
            pricePerSquareMeter: 100000,
            totalPrice: 40000,
            description: '',
            currency: 'تومان',
            lengthUnit: 'm',
            widthUnit: 'cm',
            isMandatory: false,
            mandatoryPercentage: 25,
            originalTotalPrice: 40000,
            isCut: false,
            cutType: null,
            originalWidth: 40,
            originalLength: 1,
            cuttingCost: 0,
            cuttingCostPerMeter: 0,
            cutDescription: '',
            remainingStoneSourceInventory: [{
              id: 'legacy-source-stock',
              width: 20,
              length: 1,
              squareMeters: 0.2,
              isAvailable: true,
              sourceCutId: 'legacy-source-cut',
              position: { startWidth: 0, startLength: 0 },
              quantity: 1
            }],
            remainingStones: [{
              id: 'legacy-source-stock',
              width: 20,
              length: 1,
              squareMeters: 0.2,
              isAvailable: true,
              sourceCutId: 'legacy-source-cut',
              position: { startWidth: 0, startLength: 0 },
              quantity: 1
            }],
            cutDetails: [],
            usedRemainingStones: [],
            totalUsedRemainingWidth: 0,
            totalUsedRemainingLength: 0,
            appliedSubServices: [],
            totalSubServiceCost: 0,
            usedLengthForSubServices: 0,
            usedSquareMetersForSubServices: 0
          },
          {
            rowId: 'child-row',
            parentProductRowId: 'legacy-source-row',
            productId: 'catalog-child',
            product: {},
            productType: 'stair',
            stoneCode: 'S-01-R',
            stoneName: 'باقی‌مانده سنگ مادر',
            diameterOrWidth: 20,
            length: 1,
            width: 20,
            quantity: 1,
            squareMeters: 0.2,
            pricePerSquareMeter: 0,
            totalPrice: 70000,
            description: '',
            currency: 'تومان',
            lengthUnit: 'm',
            widthUnit: 'cm',
            isMandatory: false,
            mandatoryPercentage: 25,
            originalTotalPrice: 0,
            isCut: false,
            cutType: null,
            originalWidth: 20,
            originalLength: 1,
            cuttingCost: 20000,
            cuttingCostPerMeter: 20000,
            cutDescription: '',
            remainingStones: [],
            cutDetails: [],
            usedRemainingStones: [],
            totalUsedRemainingWidth: 0,
            totalUsedRemainingLength: 0,
            appliedSubServices: [],
            totalSubServiceCost: 50000,
            usedLengthForSubServices: 0,
            usedSquareMetersForSubServices: 0,
            remainingStoneAllocationOrder: 0,
            meta: {
              remainingSource: {
                sourceProductRowId: 'legacy-source-row',
                sourceProductIndex: 1,
                sourceRemainingStoneId: 'legacy-source-stock',
                sourceRemainingStone: {
                  id: 'legacy-source-stock',
                  width: 20,
                  length: 1,
                  squareMeters: 0.2,
                  isAvailable: true,
                  sourceCutId: 'legacy-source-cut',
                  position: { startWidth: 0, startLength: 0 },
                  quantity: 1
                },
                partitionId: 'legacy-child-partition',
                allocationId: 'legacy-child-allocation',
                allocationOrder: 0,
                allocatedQuantity: 1,
                generatedRemainingStoneIds: [],
                physicalPieces: [{
                  width: 20,
                  length: 1,
                  squareMeters: 0.2,
                  quantity: 1
                }]
              }
            },
            operationPolicyInput: {
              policyVersion: 'calculation-v1',
              pricingPolicyVersion: 'pricing-v1',
              roundingPolicyVersion: 'rounding-v1',
              productRowId: 'child-row',
              lengthMeters: '1',
              widthMeters: '0.2',
              quantity: 1,
              groups: [{ operationGroupId: 'child-tool-group', scope: '1' }],
              tools: [{
                toolSelectionId: 'child-tool',
                operationGroupId: 'child-tool-group',
                catalogItemId: 'tool-half-round',
                catalogSnapshotVersion: 'qa-v1',
                name: 'نیم لول',
                unit: 'meter',
                rateToman: '50000',
                edges: ['front']
              }],
              finishings: []
            }
          },
          {
            rowId: 'unsupported-slab-source-row',
            productId: 'catalog-second-stair-source',
            product: {},
            productType: 'stair',
            stoneCode: 'ST-02',
            stoneName: 'سنگ مادر مستقل دوم',
            diameterOrWidth: 40,
            length: 1,
            width: 40,
            quantity: 1,
            squareMeters: 0.4,
            pricePerSquareMeter: 100000,
            totalPrice: 40000,
            currency: 'تومان',
            lengthUnit: 'm',
            widthUnit: 'cm',
            isMandatory: false,
            mandatoryPercentage: 0,
            originalTotalPrice: 40000,
            originalWidth: 40,
            originalLength: 1,
            remainingStones: [],
            cutDetails: [],
            appliedSubServices: []
          },
          {
            rowId: 'unsupported-slab-child-row',
            parentProductRowId: 'unsupported-slab-source-row',
            productId: 'catalog-slab-child',
            product: {},
            productType: 'slab',
            stoneCode: 'SLAB-R',
            stoneName: 'باقی‌مانده اسلب مستقل',
            diameterOrWidth: 20,
            length: 1,
            width: 20,
            quantity: 1,
            squareMeters: 0.2,
            pricePerSquareMeter: 100000,
            totalPrice: 20000,
            currency: 'تومان',
            lengthUnit: 'm',
            widthUnit: 'cm',
            isMandatory: false,
            mandatoryPercentage: 0,
            originalTotalPrice: 20000,
            originalWidth: 20,
            originalLength: 1,
            remainingStones: [],
            cutDetails: [],
            appliedSubServices: []
          }
        ],
        serviceRows: [{
          id: 'service-row',
          sourceType: 'tool',
          sourceId: 'tool-1',
          title: 'خدمت مستقل',
          description: '',
          unit: 'meter',
          quantity: 2,
          unitPrice: 10000,
          totalPrice: 20000,
          currency: 'تومان',
          images: []
        }],
        deliveries: [],
        payment: {
          payments: [],
          currency: 'تومان',
          totalContractAmount: 0
        },
        discount: null,
        signature: null
      }
    };
  }));

  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=4');
  const resumeDraft = page.getByRole('button', { name: 'ادامه پیش‌نویس قبلی', exact: true });
  await expect(resumeDraft).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'کاتالوگ محصولات' })).toBeVisible();
  await expect(page.locator('section.sds-workspace[aria-labelledby]')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'کاتالوگ محصولات' }).locator('.sds-card')).toBeVisible();
  for (const name of ['محصولات قرارداد', 'خدمات مستقل']) {
    await expect(page.getByRole('region', { name, exact: true })).toHaveClass(/sds-workspace-surface/);
  }
  await expect(page.locator('[data-contract-row-id="source-row"]')).toBeVisible();
  await expect(page.locator('[data-contract-row-id="child-row"]')).toBeVisible();
  await expect(page.getByText('خدمت مستقل', { exact: true })).toBeVisible();
  expect(await page.locator('[data-contract-row-id]').evaluateAll((rows) =>
    rows.map((row) => row.getAttribute('data-contract-row-id'))
  )).toEqual([
    'source-row',
    'legacy-source-row',
    'child-row',
    'unsupported-slab-source-row',
    'unsupported-slab-child-row'
  ]);
  const unsupportedSlabChild = page.locator(
    '[data-contract-row-id="unsupported-slab-child-row"]'
  );
  await unsupportedSlabChild.getByRole('button', { name: 'ویرایش', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByText(
    'ویرایش این نوع فرزند باقی‌مانده هنوز سیاست معتبر «سنگ مادر پرداخت‌شده» ندارد؛ نوع محصول بدون تغییر حفظ شد.'
  )).toBeVisible();
  await expect(page.getByRole('button', { name: 'تکثیر', exact: true }).first()).toHaveClass(/sds-action/);

  const search = page.getByRole('searchbox', { name: 'جستجوی محصول' });
  await search.focus();
  const focusStyle = await search.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      outlineStyle: style.outlineStyle,
      outlineColor: style.outlineColor
    };
  });
  expect(focusStyle.outlineStyle).toBe('solid');
  expect(focusStyle.outlineColor).not.toBe('');

  const sourceRow = page.locator('[data-contract-row-id="source-row"]');
  await sourceRow.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const productDialog = page.getByRole('dialog');
  await expect(productDialog).toBeVisible();
  const dimensionFields = [
    productDialog.locator('#longitudinal-length'),
    productDialog.locator('#longitudinal-width'),
    productDialog.locator('#longitudinal-quantity'),
    productDialog.locator('#longitudinal-area')
  ];
  const dimensionBoxes = await Promise.all(dimensionFields.map((field) => field.boundingBox()));
  expect(dimensionBoxes.every(Boolean)).toBe(true);
  const dimensionTops = dimensionBoxes.map((box) => Math.round(box!.y));
  expect(Math.max(...dimensionTops) - Math.min(...dimensionTops)).toBeLessThanOrEqual(1);
  for (const unitLabel of ['واحد طول', 'واحد عرض']) {
    const unitControl = productDialog.getByRole('radiogroup', { name: unitLabel });
    const unitBox = await unitControl.boundingBox();
    expect(unitBox).not.toBeNull();
    expect(unitBox!.height).toBeGreaterThanOrEqual(44);
    expect(await unitControl.getByRole('radio').evaluateAll((radios) =>
      radios.every((radio) => Number.parseFloat(getComputedStyle(radio).minHeight) >= 44)
    )).toBe(true);
    expect(await unitControl.locator('button span').evaluateAll((labels) =>
      labels.every((label) => Number.parseFloat(getComputedStyle(label).height) <= 24)
    )).toBe(true);
  }
  for (const theme of ['light', 'dark']) {
    await page.evaluate((nextTheme) => document.documentElement.setAttribute('data-theme', nextTheme), theme);
    for (const switchLabel of ['حکمی', 'خوراک اره', 'برش کالیبر']) {
      const switchStyle = await productDialog.getByRole('switch', { name: switchLabel }).evaluate((element) => {
        const target = getComputedStyle(element);
        const track = getComputedStyle(element.querySelector<HTMLElement>('[data-switch-track]')!);
        const thumb = getComputedStyle(element.querySelector<HTMLElement>('[data-switch-thumb]')!);
        return {
          targetHeight: target.height,
          width: track.width,
          height: track.height,
          track: track.backgroundColor,
          border: track.borderColor,
          thumb: thumb.backgroundColor
        };
      });
      expect(Number.parseFloat(switchStyle.targetHeight)).toBeGreaterThanOrEqual(44);
      expect(switchStyle.width).toBe('51px');
      expect(switchStyle.height).toBe('31px');
      expect(switchStyle.track).not.toBe(switchStyle.thumb);
      expect(switchStyle.border).not.toBe('rgba(0, 0, 0, 0)');
    }
  }
  const behaviorSwitch = productDialog.getByRole('switch', { name: 'خوراک اره' });
  const initialSwitchState = await behaviorSwitch.getAttribute('aria-checked');
  const switchTrack = behaviorSwitch.locator('[data-switch-track]');
  const initialTrackColor = await switchTrack.evaluate((element) => getComputedStyle(element).backgroundColor);
  const initialThumbTransform = await behaviorSwitch.locator('[data-switch-thumb]').evaluate((element) =>
    getComputedStyle(element).transform
  );
  await behaviorSwitch.click();
  await expect(behaviorSwitch).toHaveAttribute('aria-checked', initialSwitchState === 'true' ? 'false' : 'true');
  const toggledThumbTransform = await behaviorSwitch.locator('[data-switch-thumb]').evaluate((element) =>
    getComputedStyle(element).transform
  );
  expect(toggledThumbTransform).not.toBe(initialThumbTransform);
  await expect(switchTrack).not.toHaveCSS('background-color', initialTrackColor);
  await behaviorSwitch.click();
  await expect(behaviorSwitch).toHaveAttribute('aria-checked', initialSwitchState ?? 'false');
  const addFinishing = productDialog.getByRole('button', { name: 'افزودن پرداخت', exact: true });
  const addFinishingStyle = await addFinishing.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      minHeight: Number.parseFloat(style.minHeight),
      paddingInlineStart: Number.parseFloat(style.paddingInlineStart),
      paddingInlineEnd: Number.parseFloat(style.paddingInlineEnd),
    };
  });
  expect(addFinishingStyle.minHeight).toBeGreaterThanOrEqual(44);
  expect(addFinishingStyle.paddingInlineStart).toBeGreaterThanOrEqual(16);
  expect(addFinishingStyle.paddingInlineEnd).toBeGreaterThanOrEqual(16);
  await addFinishing.click();
  const finishingSearch = productDialog.getByLabel('جستجوی پرداخت');
  await expect(finishingSearch).toBeFocused();
  const finishingResults = productDialog.locator('#contract-product-finishing-search + div button');
  if (await finishingResults.count()) {
    const finishingResultStyle = await finishingResults.first().evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        minHeight: Number.parseFloat(style.minHeight),
        paddingInlineStart: Number.parseFloat(style.paddingInlineStart),
        paddingInlineEnd: Number.parseFloat(style.paddingInlineEnd),
      };
    });
    expect(finishingResultStyle.minHeight).toBeGreaterThanOrEqual(44);
    expect(finishingResultStyle.paddingInlineStart).toBeGreaterThanOrEqual(12);
    expect(finishingResultStyle.paddingInlineEnd).toBeGreaterThanOrEqual(12);
  }
  expect(await productDialog.locator('h2, h3, h4, label, strong').evaluateAll((elements) =>
    elements.every((element) => {
      const color = getComputedStyle(element).color;
      return color !== 'rgb(0, 0, 0)' && color !== 'rgba(0, 0, 0, 1)';
    })
  )).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  const productStepFits = await page.locator('section.sds-workspace[aria-labelledby]').evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  });
  expect(productStepFits).toBe(true);

  const narrowDimensions = await Promise.all(dimensionFields.map(field => field.boundingBox()));
  expect(Math.abs(narrowDimensions[0]!.y - narrowDimensions[1]!.y)).toBeLessThanOrEqual(1);
  expect(narrowDimensions[2]!.y).toBeGreaterThan(narrowDimensions[0]!.y);
  const dialogBox = await productDialog.boundingBox();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(390);
  const modalFooterActions = productDialog.locator('footer button');
  expect(await modalFooterActions.count()).toBeGreaterThanOrEqual(2);
  expect(await modalFooterActions.evaluateAll((actions) => actions.every((action) => {
    const rect = action.getBoundingClientRect();
    const topmost = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return rect.top >= 0 &&
      rect.bottom <= window.innerHeight &&
      Boolean(topmost && action.contains(topmost));
  }))).toBe(true);

  const salesBottomNavigation = page.getByRole('navigation', { name: 'ناوبری فروش' });
  await expect(salesBottomNavigation).toBeVisible();
  expect(await salesBottomNavigation.evaluate((navigation) => {
    const rect = navigation.getBoundingClientRect();
    const topmost = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return Boolean(topmost && !navigation.contains(topmost));
  })).toBe(true);

  await page.setViewportSize({ width: 390, height: 422 });
  const zoomedFooterPresentation = await modalFooterActions.evaluateAll((actions) => actions.map((action) => {
    const rect = action.getBoundingClientRect();
    const topmost = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return {
      label: action.textContent?.trim(),
      top: rect.top,
      bottom: rect.bottom,
      viewportHeight: window.innerHeight,
      withinViewport: rect.top >= 0 && rect.bottom <= window.innerHeight,
      topmost: Boolean(topmost && action.contains(topmost)),
    };
  }));
  for (const action of zoomedFooterPresentation) {
    expect(action.withinViewport, JSON.stringify(action)).toBe(true);
    expect(action.topmost, JSON.stringify(action)).toBe(true);
  }
  expect(await salesBottomNavigation.evaluate((navigation) => {
    const rect = navigation.getBoundingClientRect();
    const topmost = document.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
    );
    return Boolean(topmost && !navigation.contains(topmost));
  })).toBe(true);

  await productDialog.getByRole('button', { name: 'انصراف', exact: true }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const childRow = page.locator('[data-contract-row-id="child-row"]');
  await childRow.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const childDialog = page.getByRole('dialog');
  await expect(childDialog.getByRole('heading', { name: 'ویرایش تنظیمات محصول' })).toBeVisible();
  await expect(childDialog.getByText('طولی', { exact: true }).first()).toBeVisible();
  await expect(childDialog.locator('#longitudinal-length')).toHaveValue('1');
  await expect(childDialog.locator('#longitudinal-width')).toHaveValue('20');
  await expect(childDialog.locator('#longitudinal-quantity')).toHaveValue('1');
  await expect(childDialog.getByText('نیم لول', { exact: true })).toBeVisible();
  await expect(childDialog.getByRole('status').filter({
    hasText: 'هزینه سنگ مادر قبلاً در محصول منبع محاسبه شده است'
  })).toBeVisible();
  await expect(childDialog.getByRole('textbox', {
    name: 'فی هر مترمربع (تومان)'
  })).toHaveCount(0);
  await expect(childDialog.getByRole('switch', { name: 'حکمی' })).toHaveCount(0);
  await expect(childDialog.getByRole('textbox', { name: 'درصد حکمی' })).toHaveCount(0);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(childDialog).toBeVisible();
  const preservedChildText = await childRow.textContent();
  await childDialog.getByRole('button', { name: 'ذخیره تغییرات', exact: true }).click();
  await expect(childDialog.getByRole('alert')).toHaveText(
    'اطلاعات منبع این محصول قابل ویرایش نیست؛ محصول را حذف کنید و دوباره از سنگ باقی‌مانده بسازید.'
  );
  await expect(childDialog).toBeVisible();
  await childDialog.getByRole('button', { name: 'انصراف', exact: true }).click();
  await expect(childDialog).toBeHidden();
  await expect(childRow).toHaveText(preservedChildText!);

  await page.setViewportSize({ width: 1440, height: 900 });
  await childRow.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const savedChildDialog = page.getByRole('dialog');
  await expect(savedChildDialog.getByText('طولی', { exact: true }).first()).toBeVisible();
  await expect(savedChildDialog.locator('#longitudinal-length')).toHaveValue('1');
  await expect(savedChildDialog.locator('#longitudinal-width')).toHaveValue('20');
  await expect(savedChildDialog.getByText('نیم لول', { exact: true })).toBeVisible();
});

test('Stair layer summary keeps its established values visible while recalculating', async ({ page }) => {
  test.setTimeout(180_000);
  await page.addInitScript(() => {
    const NativeWorker = window.Worker;
    if (!NativeWorker) return;
    window.Worker = class DelayedWorker extends NativeWorker {
      private delayedHandler: ((this: Worker, event: MessageEvent) => unknown) | null = null;

      override set onmessage(handler: ((this: Worker, event: MessageEvent) => unknown) | null) {
        this.delayedHandler = handler;
        super.onmessage = handler
          ? (event: MessageEvent) => window.setTimeout(() => handler.call(this, event), 350)
          : null;
      }

      override get onmessage() {
        return this.delayedHandler;
      }
    };
  });
  await login(page);
  await seedContractNavigation(page, await page.evaluate(() => {
    const product = {
      id: 'stair-stone',
      code: 'ST-01',
      name: 'Stair stone',
      namePersian: 'سنگ پله آزمایشی',
      basePrice: 100000,
      widthValue: 40,
      thicknessValue: 2,
      motherLengthValue: 1,
    };
    const common = {
      productId: product.id,
      product,
      productType: 'stair',
      stairSystemId: 'stair-system-e2e',
      stairPartType: 'tread',
      stoneCode: product.code,
      diameterOrWidth: 2,
      length: 1,
      lengthUnit: 'm',
      widthUnit: 'cm',
      pricePerSquareMeter: 100000,
      currency: 'تومان',
      isMandatory: false,
      mandatoryPercentage: 20,
      description: '',
      appliedSubServices: [],
      remainingStones: [],
      cuttingBreakdown: [],
      usedRemainingStones: [],
    };
    return {
      currentStep: 4,
      wizardData: {
        contractKind: 'standard',
        contractDate: '1405/05/05',
        contractNumber: '',
        creatorSequenceNumber: null,
        customerId: '',
        customer: null,
        projectId: '',
        project: null,
        selectedProductTypeForAddition: null,
        products: [
          {
            ...common,
            rowId: 'stair-parent-e2e',
            stoneName: 'سنگ پله آزمایشی',
            width: 30,
            quantity: 2,
            squareMeters: 0.6,
            totalPrice: 60000,
            numberOfSteps: 2,
            quantityType: 'steps',
            sawKerfEnabled: false,
            sawKerfCm: null,
            standardLengthValue: 1,
            standardLengthUnit: 'm',
            meta: {
              stair: {
                motherLengthMode: 'explicit',
                motherLengthMeters: 1,
                motherLengthDisplayUnit: 'm',
              },
            },
          },
          {
            ...common,
            rowId: 'stair-layer-e2e',
            parentProductRowId: 'stair-parent-e2e',
            stoneName: 'لایه پله آزمایشی',
            width: 5,
            quantity: 2,
            squareMeters: 0.1,
            totalPrice: 12000,
            layerTypeId: 'layer-type-e2e',
            layerTypeName: 'لبه آزمایشی',
            layerTypePrice: 1000,
            layerUseDifferentStone: true,
            layerStoneProductId: product.id,
            layerStoneName: product.namePersian,
            layerStoneBasePricePerSquareMeter: 100000,
            layerStonePricePerSquareMeter: 100000,
            meta: {
              isLayer: true,
              layerInfo: {
                parentPartType: 'tread',
                parentProductIndexInSession: 0,
                numberOfLayersPerStair: 1,
                layerConfigurationId: 'layer-configuration-e2e',
                sourceKind: 'newMaterial',
                calculationUnit: 'set',
              },
              layerType: {
                id: 'layer-type-e2e',
                name: 'لبه آزمایشی',
                pricePerLayer: 1000,
                calculationUnit: 'set',
              },
              layerAltStone: {
                id: product.id,
                name: product.namePersian,
                basePricePerSquareMeter: 100000,
                mandatoryPercentage: 0,
              },
              layerEdges: { front: true },
            },
          },
        ],
        serviceRows: [],
        deliveries: [],
        payment: { payments: [], currency: 'تومان', totalContractAmount: 0 },
        discount: null,
        signature: null,
      },
    };
  }));

  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=4', { waitUntil: 'domcontentloaded' });
  const parentRow = page.locator('[data-contract-row-id="stair-parent-e2e"]');
  await expect(parentRow).toBeVisible({ timeout: 60_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  await parentRow.getByRole('button', { name: 'ویرایش', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  const footer = dialog.locator('.stair-v2-footer');
  await expect(footer).toBeVisible();
  const visibleFooterButtons = footer.locator('button:visible');
  expect(await visibleFooterButtons.count()).toBeGreaterThanOrEqual(2);
  for (const button of await visibleFooterButtons.all()) {
    expect(await button.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return (
        rect.top >= 0
        && rect.bottom <= window.innerHeight
        && hit !== null
        && element.contains(hit)
      );
    })).toBe(true);
  }
  const summary = dialog.locator('#stair-layer-calculation-summary');
  await expect(summary).toBeVisible();
  await expect(summary).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
  await expect(summary.getByRole('status', { name: 'در حال بارگذاری' })).toHaveCount(0);
  const establishedValues = summary.locator(':scope > div strong');
  expect(await establishedValues.count()).toBeGreaterThan(0);
  const establishedValueCount = await establishedValues.count();
  const establishedValueTexts = await establishedValues.allInnerTexts();
  const firstEstablishedValue = await establishedValues.first().innerText();

  await dialog.getByRole('switch', { name: 'خوراک اره' }).click();
  await expect(summary).toHaveAttribute('aria-busy', 'true');
  await expect(summary).toContainText('خلاصه محاسبه لایه');
  await expect(summary.getByRole('status', { name: 'در حال بارگذاری' })).toHaveCount(0);
  await expect(establishedValues).toHaveCount(establishedValueCount);
  await expect(establishedValues.first()).toHaveText(firstEstablishedValue);
  await expect(summary).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
  await expect(summary.getByRole('status', { name: 'در حال بارگذاری' })).toHaveCount(0);

  const layerWidth = dialog.getByText('عرض لایه', { exact: true }).locator('..').locator('input');
  await layerWidth.fill('20');
  await expect(summary).toHaveAttribute('aria-busy', 'true');
  await expect(establishedValues).toHaveCount(establishedValueCount);
  await expect(summary.getByRole('status', { name: 'در حال بارگذاری' })).toHaveCount(0);
  await expect(summary).toHaveAttribute('aria-busy', 'false', { timeout: 60_000 });
  expect(await establishedValues.allInnerTexts()).not.toEqual(establishedValueTexts);
});

test('Contract Creation keeps early and consequential steps accessible and responsive', async ({ page }) => {
  await login(page);
  await page.evaluate(() => localStorage.removeItem('contractWizardState'));
  await page.goto('/dashboard/sales/contracts/create');

  const earlyWorkspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(earlyWorkspace).toBeVisible();
  await expect(earlyWorkspace.locator('nav[aria-label]')).toBeVisible();
  await expect(earlyWorkspace.locator('button[aria-current="step"]')).toHaveCount(1);
  expect(await earlyWorkspace.evaluate((element) =>
    Array.from(element.querySelectorAll('input:not([type="checkbox"]), select, textarea'))
      .every((field) => field.classList.contains('sds-field'))
  )).toBe(true);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await earlyWorkspace.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);

  await seedContractNavigation(page, await page.evaluate(() => {
    return {
      currentStep: 7,
      wizardData: {
        contractKind: 'standard',
        contractDate: '1405/05/05',
        contractNumber: '',
        creatorSequenceNumber: null,
        customerId: '',
        customer: null,
        projectId: '',
        project: null,
        selectedProductTypeForAddition: null,
        products: [],
        serviceRows: [],
        deliveries: [],
        payment: {
          payments: [],
          currency: 'تومان',
          totalContractAmount: 0
        },
        discount: null,
        signature: null
      }
    };
  }));
  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=7');

  const consequentialWorkspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(consequentialWorkspace.getByText('مبلغ تخفیف (تومان)')).toBeVisible();
  await expect(consequentialWorkspace.getByRole('button', { name: /افزودن پرداخت/ })).toBeDisabled();
  await expect(consequentialWorkspace.locator('button[aria-current="step"]')).toHaveCount(1);
  const consequentialFields = consequentialWorkspace.locator(
    'input:not([type="checkbox"]), select, textarea'
  );
  expect(await consequentialFields.count()).toBeGreaterThan(0);
  expect(await consequentialFields.evaluateAll((fields) =>
    fields.every((field) => field.classList.contains('sds-field'))
  )).toBe(true);
  expect(await consequentialWorkspace.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
});

test('Contract payment converts the active percentage range to a toman cap', async ({ page }) => {
  await login(page);
  await page.route('**/api/sales/discount-ranges**', async route => route.fulfill({ json: {
    success: true,
    data: [{ id: 'range-4-5', minAmount: 50_000_000, maxAmount: 100_000_000,
      maxDiscountPercent: 4.5, isActive: true }]
  } }));
  await seedContractNavigation(page, {
      currentStep: 7,
      wizardData: {
        contractKind: 'standard', contractDate: '1405/05/05', contractNumber: '',
        creatorSequenceNumber: null, customerId: '', customer: null, projectId: '', project: null,
        selectedProductTypeForAddition: null,
        products: [{ rowId: 'discount-stone', productId: 'discount-stone', product: {},
          productType: 'slab', stoneCode: 'TEST', stoneName: 'سنگ تخفیف آزمایشی',
          quantity: 1, squareMeters: 1, pricePerSquareMeter: 87_596_923,
          originalTotalPrice: 87_596_923, totalPrice: 101_956_923,
          currency: 'تومان', lengthUnit: 'm', widthUnit: 'cm',
          isMandatory: false, mandatoryPercentage: 0, meta: { isLayer: false },
          remainingStones: [], cutDetails: [], appliedSubServices: [] }],
        serviceRows: [], deliveries: [],
        payment: { payments: [], currency: 'تومان', totalContractAmount: 0 },
        discount: null, signature: null
      }
  });
  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=7');

  const workspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(workspace.getByText('مبلغ تخفیف (تومان)')).toBeVisible();
  await expect(workspace.getByText(/۳.۹۴۱.۸۶۱ تومان/)).toBeVisible();
  const amount = workspace.getByRole('textbox', { name: 'مبلغ تخفیف (تومان)' });
  await amount.fill('3000000');
  await expect(workspace.getByText(/تخفیف اعمال‌شده/)).toContainText(/۳.۰۰۰.۰۰۰ تومان/);
  await workspace.getByRole('button', { name: 'درصد', exact: true }).click();
  await expect(workspace.getByRole('textbox', { name: 'درصد تخفیف' })).toHaveValue('3.42');
  await expect(workspace.getByText(/تخفیف اعمال‌شده/)).toContainText(/۳.۰۰۰.۰۰۰ تومان/);
  const percent = workspace.getByRole('textbox', { name: 'درصد تخفیف' });
  await percent.fill('4.5');
  await expect(percent).not.toHaveAttribute('aria-invalid', 'true');
  await expect(workspace.getByText(/تخفیف اعمال‌شده/)).toContainText(/۳.۹۴۱.۸۶۱ تومان/);
  await percent.fill('4.6');
  await expect(percent).toHaveValue('4.6');
  await expect(percent).toHaveAttribute('aria-invalid', 'true');
  await expect(workspace.getByText(/تخفیف واردشده بیشتر از سقف مجاز است/)).toBeVisible();
  await workspace.getByRole('button', { name: 'تومان', exact: true }).click();
  await expect(amount).toHaveValue(/4,029,458|۴٬۰۲۹٬۴۵۸/);
  await amount.fill('3941861');
  await expect(workspace.getByText(/تخفیف اعمال‌شده/)).toContainText(/۳.۹۴۱.۸۶۱ تومان/);
  await expect(amount).not.toHaveAttribute('aria-invalid', 'true');
  await workspace.getByRole('button', { name: /^افزودن پرداخت/ }).click();
  const paymentDialog = page.getByRole('dialog', { name: 'افزودن پرداخت', exact: true });
  await expect(paymentDialog).toBeVisible();
  await expect(paymentDialog.getByRole('textbox', { name: 'کد ملی' })).toHaveCount(0);
  const method = paymentDialog.getByRole('combobox', { name: 'نوع پرداخت' });
  await method.click();
  const methods = page.getByRole('listbox', { name: 'نوع پرداخت' });
  const card = methods.getByRole('option', { name: 'نقدی (کارت‌خوان)', exact: true });
  await expect(card).toBeVisible();
  await card.click({ trial: true });
  await expect(methods.getByRole('option', { name: /مانده مشتری/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  const paymentAmount = paymentDialog.getByRole('textbox', { name: 'مبلغ (تومان)', exact: true });
  const dateControl = paymentDialog.locator('button[aria-haspopup="dialog"]');
  const boxes = await Promise.all([method.boundingBox(), paymentAmount.boundingBox(), dateControl.boundingBox()]);
  expect(boxes.every(box => box !== null)).toBe(true);
  expect(Math.max(...boxes.map(box => box!.y)) - Math.min(...boxes.map(box => box!.y))).toBeLessThanOrEqual(2);
  expect(Math.max(...boxes.map(box => box!.height)) - Math.min(...boxes.map(box => box!.height))).toBeLessThanOrEqual(2);
  await paymentAmount.fill('1000000');
  await paymentDialog.getByRole('button', { name: 'ذخیره', exact: true }).click();
  await expect(paymentDialog).toHaveCount(0);
  await expect(workspace.getByRole('button', { name: 'ویرایش پرداخت 1' })).toBeVisible();
  await workspace.getByRole('button', { name: 'ویرایش پرداخت 1' }).click();
  await expect(page.getByRole('dialog', { name: 'ویرایش پرداخت', exact: true })).toBeVisible();
  await page.getByRole('dialog', { name: 'ویرایش پرداخت', exact: true }).getByRole('button', { name: 'انصراف', exact: true }).click();

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(workspace.getByRole('button', { name: 'درصد', exact: true })).toBeVisible();
  await workspace.getByRole('button', { name: /^افزودن پرداخت/ }).click();
  await method.click();
  const bankTransfer = methods.getByRole('option', { name: 'نقدی (شبا)', exact: true });
  await bankTransfer.click();
  await expect(method).toContainText('نقدی (شبا)');
  await expect(methods).toHaveCount(0);
});

test('Contract submission preserves input across an invalid response, succeeds on retry, and exits without resubmitting', async ({ page }) => {
  test.setTimeout(180_000);
  let submissionAttempts = 0;
  await page.route('**/sales/contract-edit-sessions/**', async (route) => {
    const request = route.request();
    if (request.method() === 'POST' && request.url().endsWith('/acquire')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: {
            session: { leaseToken: 'e2e-submission-lease' },
            recovery: null,
          },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true }),
    });
  });
  await page.route('**/sales/contract-edit-sessions/creation-draft/discover', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: null })
    });
  });
  await page.route('**/sales/contracts', async (route) => {
    if (route.request().method() !== 'POST') {
      await route.continue();
      return;
    }
    submissionAttempts += 1;
    if (submissionAttempts === 1) {
      await route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'اطلاعات قرارداد معتبر نیست' })
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: {
          id: 'e2e-contract',
          contractNumber: 'E2E-1001',
          creatorSequenceNumber: 1001,
          status: 'DRAFT'
        }
      })
    });
  });

  await login(page);
  await seedContractNavigation(page, await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith('sabalan-contract-active-draft:') || key.startsWith('contract-recovery:')) {
        localStorage.removeItem(key);
      }
    }
    return {
      currentStep: 8,
      wizardData: {
        contractKind: 'standard',
        contractDate: '1405/05/05',
        contractNumber: 'E2E-DRAFT',
        creatorSequenceNumber: null,
        customerId: 'e2e-customer',
        customer: {
          id: 'e2e-customer',
          firstName: 'مشتری',
          lastName: 'آزمون',
          customerType: 'Individual',
          status: 'Active',
          projectAddresses: [{
            id: 'e2e-project',
            customerId: 'e2e-customer',
            address: 'آدرس آزمون',
            city: 'شیراز',
            isActive: true
          }],
          phoneNumbers: [],
          isBlacklisted: false,
          isLocked: false
        },
        projectId: 'e2e-project',
        project: {
          id: 'e2e-project',
          customerId: 'e2e-customer',
          address: 'آدرس آزمون',
          city: 'شیراز',
          isActive: true
        },
        selectedProductTypeForAddition: null,
        products: [],
        serviceRows: [],
        deliveries: [],
        payment: {
          payments: [],
          currency: 'تومان',
          totalContractAmount: 0
        },
        discount: null,
        signature: null
      }
    };
  }));
  await page.goto('/dashboard/sales/contracts/create?fresh=1&returnTo=contract&step=8', { waitUntil: 'domcontentloaded' });

  const submit = page.getByRole('button', { name: 'ثبت قرارداد', exact: true });
  await expect(submit).toBeEnabled({ timeout: 60_000 });
  await submit.click();
  await expect(page.getByText(/اطلاعات قرارداد معتبر نیست\. اطلاعات واردشده حفظ شده است\. اطلاعات مشخص‌شده را بررسی کنید و دوباره تلاش کنید/)).toBeVisible();
  await expect(submit).toBeEnabled();

  await Promise.all([
    page.waitForURL(
      /\/dashboard\/sales\/contracts\/e2e-contract\?created=1&contractNumber=E2E-1001$/,
      { timeout: 60_000 },
    ),
    submit.click(),
  ]);
  expect(submissionAttempts).toBe(2);
});

test('CRM registry and pipeline routes share focused responsive canonical surfaces', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const routes = [
    '/dashboard/crm',
    '/dashboard/crm/customers',
    '/dashboard/crm/customers/create',
    '/dashboard/crm/potential-projects',
    '/dashboard/crm/potential-projects/create',
    '/dashboard/crm/follow-ups',
    '/dashboard/crm/follow-ups/create'
  ];

  for (const route of routes) {
    await page.goto(route);
    const workspace = page.locator('section.sds-workspace[aria-labelledby]');
    await expect(workspace).toBeVisible();
    await expect(workspace.getByRole('button', { name: 'راهنما', exact: true })).toHaveCount(0);
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
          || field.getAttribute('type') === 'range'
          || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
        ))
    )).toBe(true);
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
  }
});

test('Sales management routes share focused responsive canonical surfaces', async ({ page }, info) => {
  test.setTimeout(120_000);
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const routes = [
    '/dashboard/sales',
    '/dashboard/sales/contracts',
    '/dashboard/sales/products',
    '/dashboard/sales/products/create',
    '/dashboard/sales/reports',
    '/dashboard/sales/commitments',
    '/dashboard/sales/duties',
    '/dashboard/sales/settings',
    '/dashboard/crm/customers?workspace=sales',
    '/dashboard/crm/customers/create?workspace=sales',
    '/dashboard/contract-templates',
    '/dashboard/contract-templates/create'
  ];

  for (const route of routes) {
    await page.goto(route);
    const workspace = page.locator(route === '/dashboard/sales' ? 'section.sds-landing' : 'section.sds-workspace[aria-labelledby]');
    await expect(workspace).toBeVisible();
    if (route !== '/dashboard/sales' && !route.startsWith('/dashboard/contract-templates')) {
      await expect(workspace).toHaveClass(/sds-glass-workflow/);
    }
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
          || field.getAttribute('type') === 'range'
          || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
        ))
    )).toBe(true);
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
    if (route === '/dashboard/sales/reports') {
      await expect(workspace.getByRole('heading', { name: 'خلاصه عملکرد فروش', exact: true })).toBeVisible();
      await waitForStableState(page);
      await page.screenshot({ path: info.outputPath('sales-report-mobile.png') });
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(workspace.getByRole('navigation', { name: 'بخش‌های گزارش' }).getByRole('button', { name: 'نمای کلی', exact: true })).toBeVisible();
      await waitForStableState(page);
      await page.screenshot({ path: info.outputPath('sales-report-desktop.png') });
      await page.setViewportSize({ width: 390, height: 844 });
    }
  }
});

test('Inventory and Logistics routes share focused responsive canonical surfaces', async ({ page }) => {
  test.setTimeout(150_000);
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const routes = [
    '/dashboard/inventory',
    '/dashboard/inventory/master-data',
    '/dashboard/inventory/services',
    '/dashboard/inventory/services/cutting-types/create',
    '/dashboard/inventory/services/services/create',
    '/dashboard/inventory/services/stone-finishings/create',
    '/dashboard/inventory/services/sub-services/create',
    '/dashboard/logistics',
    '/dashboard/logistics/loadings',
    '/dashboard/logistics/loadings/new'
  ];

  for (const route of routes) {
    await page.goto(route);
    const workspace = route.endsWith('/create')
      ? page.getByRole('dialog')
      : page.locator('[data-dashboard-main] > .sds-workspace');
    await expect(workspace).toBeVisible();
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
          || field.getAttribute('type') === 'range'
          || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
        ))
    )).toBe(true);
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
  }
});

test('Accounting routes share focused responsive canonical surfaces', async ({ page }) => {
  test.setTimeout(150_000);
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const routes = [
    '/dashboard/accounting',
    '/dashboard/accounting/dispatch',
    '/dashboard/accounting/contracts',
    '/dashboard/accounting/invoice-candidates',
    '/dashboard/accounting/receivables',
    '/dashboard/accounting/payments',
    '/dashboard/accounting/tax',
    '/dashboard/accounting/correction-requests',
    '/dashboard/accounting/audit',
    '/dashboard/accounting/performance',
    '/dashboard/accounting/settings'
  ];

  for (const route of routes) {
    await page.goto(route);
    const workspace = page.locator(route === '/dashboard/accounting'
      ? '[data-dashboard-main] section.sds-landing'
      : '[data-dashboard-main] section.sds-workspace[aria-labelledby]');
    await expect(workspace, route).toBeVisible({ timeout: 60_000 });
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
          || field.getAttribute('type') === 'range'
          || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
        ))
    )).toBe(true);
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
  }
});

test('People and administration routes share focused responsive canonical surfaces', async ({ page }) => {
  test.setTimeout(210_000);
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });

  const routes = [
    '/dashboard/hr',
    '/dashboard/hr/hiring',
    '/dashboard/hr/hiring/authorities',
    '/dashboard/hr/hiring/collateral-templates',
    '/dashboard/hr/migration',
    '/dashboard/hr/personnel',
    '/dashboard/hr/structure',
    '/dashboard/users',
    '/dashboard/users/create',
    '/dashboard/departments',
    '/dashboard/departments/create',
    '/dashboard/admin/permissions',
    '/dashboard/admin/discount-settings',
    '/dashboard/admin/reports',
    '/dashboard/admin/sabalan-calendar',
    '/dashboard/admin/security',
    '/dashboard/admin/settings',
    '/apply'
  ];

  for (const route of routes) {
    await page.goto(route);
    const workspace = page.locator('section.sds-workspace[aria-labelledby]');
    await expect(workspace).toBeVisible();
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
          || field.getAttribute('type') === 'range'
          || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
        ))
    )).toBe(true);
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
  }
});

test('Guard attendance and vehicle operations use canonical fields and responsive surfaces', async ({ page }) => {
  await login(page);

  await page.goto('/dashboard/security/attendance');
  const attendance = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: 'حضور و غیاب', exact: true })).toBeVisible();
  const attendanceSearch = attendance.getByRole('textbox', { name: 'جستجو در حضور و غیاب' });
  await expect(attendanceSearch).toBeVisible();
  const attendanceFields = await attendance.evaluate((element) => {
    const fields = Array.from(element.querySelectorAll('input:not([type="checkbox"]), select, textarea'));
    return {
      count: fields.length,
      canonical: fields.every((field) => (
        field.classList.contains('sds-field')
        || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
      ))
    };
  });
  expect(attendanceFields.count).toBeGreaterThan(0);
  expect(attendanceFields.canonical).toBe(true);
  await attendanceSearch.focus();
  await expect(attendanceSearch).toBeFocused();
  expect(await attendance.evaluate((element) => getComputedStyle(element).direction)).toBe('rtl');

  await page.setViewportSize({ width: 390, height: 844 });
  const attendanceFits = await attendance.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  });
  expect(attendanceFits).toBe(true);

  await page.route('**/api/security/canonical-driver-queue**', route => {
    if (new URL(route.request().url()).pathname.endsWith('/admission-options')) return route.fallback();
    return route.fulfill({ json: { success: true, data: [{
      id: 'surface-fixture-turn', status: 'WAITING_AT_GATE', driverSource: 'INTERNAL',
      admittedAt: '2026-09-30T08:00:00Z',
      admissionSnapshot: { driver: { firstName: 'راننده', lastName: 'آزمون' }, vehicle: { vehicleType: 'کامیون' }, plate: { plate: '11ب111ایران11' } },
    }] } });
  });
  await page.goto('/dashboard/security/vehicles');
  const vehicles = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: 'تردد خودروها', exact: true })).toBeVisible();
  await expect(vehicles.getByRole('heading', { name: 'رانندگان حاضر', exact: true })).toBeVisible();
  const operations = vehicles.getByRole('group', { name: 'گزینه‌ها', exact: true }).filter({
    has: page.getByRole('button', { name: 'خروج مجاز', exact: true }),
  });
  const operationLabelsFit = () => operations.evaluate((group) => {
    const track = group.getBoundingClientRect();
    return Array.from(group.querySelectorAll('button')).every((button) => {
      const bounds = button.getBoundingClientRect();
      const label = button.querySelector('span')?.getBoundingClientRect();
      return label && bounds.left >= track.left && bounds.right <= track.right
        && label.left >= bounds.left - 1 && label.right <= bounds.right + 1;
    });
  });
  expect(await operationLabelsFit()).toBe(true);
  await setViewportAndZoom(page, { width: 1440, height: 1000 }, 2);
  expect(await operationLabelsFit()).toBe(true);
  await setViewportAndZoom(page, { width: 390, height: 844 });
  await vehicles.getByRole('button', { name: 'پذیرش راننده', exact: true }).last().click();
  const admission = page.getByRole('dialog', { name: 'پذیرش راننده و خودرو', exact: true });
  const vehicleFields = await admission.evaluate((element) => {
    const fields = Array.from(element.querySelectorAll('input:not([type="checkbox"]), select, textarea, [role="combobox"]'));
    return {
      count: fields.length,
      canonical: fields.every((field) => (
        field.classList.contains('sds-field')
        || (field.getAttribute('type') === 'file' && field.classList.contains('sds-file-input'))
      ))
    };
  });
  expect(vehicleFields.count).toBeGreaterThan(0);
  expect(vehicleFields.canonical).toBe(true);
  await expect(admission.getByRole('combobox', { name: 'راننده و خودروی آماده', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(admission).toBeHidden();
  await vehicles.getByRole('button', { name: 'خروج بدون بارگیری', exact: true }).click();
  const closeWithoutLoading = page.getByRole('dialog', { name: 'خروج بدون بارگیری', exact: true });
  const reason = closeWithoutLoading.getByRole('textbox', { name: 'دلیل', exact: true });
  await expect(reason).toBeVisible();
  await expect(reason).toHaveClass(/sds-field/);
  await expect(closeWithoutLoading.getByRole('button', { name: 'تأیید و ثبت', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');

  const vehiclesFit = await vehicles.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  });
  expect(vehiclesFit).toBe(true);
});

test('remaining Guard management routes share one responsive semantic frame', async ({ page }) => {
  test.setTimeout(120_000);
  await login(page);

  const routes = [
    ['/dashboard/security/exceptions', 'استثناها و مأموریت‌ها'],
    ['/dashboard/security/personnel', 'کارکنان گارد'],
    ['/dashboard/security/reports', 'گزارش‌ها'],
    ['/dashboard/security/reports/personnel-attendance', 'گزارش کارکرد پرسنل'],
    ['/dashboard/security/settings', 'تنظیمات گارد'],
    ['/dashboard/security/settings/attendance-roster', 'فهرست حضور و غیاب'],
    ['/dashboard/security/settings/report-structure', 'ساختار گزارش شیفت'],
    ['/dashboard/security/shifts', 'شیفت‌ها'],
    ['/dashboard/security/supervisor-reports', 'گزارش شیفت']
  ] as const;

  await page.setViewportSize({ width: 390, height: 844 });
  for (const [route, title] of routes) {
    await page.goto(route);
    const workspace = page.locator('section.sds-workspace[aria-labelledby]');
    await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: title, exact: true })).toBeVisible();
    expect(await workspace.evaluate((element) => getComputedStyle(element).direction)).toBe('rtl');
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input:not([type="checkbox"]), select, textarea'))
        .every((field) => field.classList.contains('sds-field'))
    )).toBe(true);
  }
});

test('Guard personnel worktime report previews the selected scope and daily rest setting', async ({ page }) => {
  const unauthenticated = await page.request.post('/api/security/reports/personnel-attendance-preview', { data: {
    startDate: '2026-07-23', endDate: '2026-07-28', restMinutes: 120,
    personnelIds: [], includeNoMovement: true, mergeMatchingNames: true,
  } });
  expect(unauthenticated.status()).toBe(401);
  await login(page);
  const realPreview = await page.request.post('/api/security/reports/personnel-attendance-preview', { data: {
    startDate: '2026-07-23', endDate: '2026-07-28', restMinutes: 120,
    personnelIds: [], includeNoMovement: true, mergeMatchingNames: true,
  } });
  expect(realPreview.status()).toBe(200);
  const realReport = await realPreview.json();
  expect(realReport.success).toBe(true);
  if (process.env.PERSONNEL_ATTENDANCE_REAL_PDF_QA) {
    expect(realReport.data.people.length).toBeGreaterThan(0);
    const realPdf = await page.request.post('/api/security/reports/personnel-attendance.pdf', { data: {
      startDate: '2026-07-23', endDate: '2026-07-28', restMinutes: 120,
      personnelIds: [], includeNoMovement: true, mergeMatchingNames: true,
    } });
    expect(realPdf.status()).toBe(200);
    expect((await realPdf.body()).subarray(0, 5).toString()).toBe('%PDF-');
  }
  const rejectedRest = await page.request.post('/api/security/reports/personnel-attendance-preview', { data: {
    startDate: '2026-07-23', endDate: '2026-07-28', restMinutes: 241,
    personnelIds: [], includeNoMovement: true, mergeMatchingNames: true,
  } });
  expect(rejectedRest.status()).toBe(400);
  const previewBodies: any[] = [];
  await page.route('**/api/security/reports/personnel-attendance-preview', async (route) => {
    const body = route.request().postDataJSON();
    previewBodies.push(body);
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: {
      hasLegacyPolicy: true, hasWindowPolicy: false,
      availablePeople: [{ id: 'person-1', name: 'آریا متانت' }, { id: 'person-2', name: 'احمد عزیزی' }],
      people: [{ key: 'آریا متانت', name: 'آریا متانت', grossMinutes: 540, netMinutes: 420, daysWithMovement: 1, days: [{
        date: '2026-08-23', grossMinutes: 540, netMinutes: 420,
        intervals: [{ enteredAt: '2026-08-23T05:00:00.000Z', exitedAt: '2026-08-23T14:00:00.000Z' }],
      }] }],
      records: 1, validIntervals: 1, openIntervals: 0, hasLegacyPolicy: true, hasWindowPolicy: false,
    } }) });
  });
  await page.route('**/api/security/reports/personnel-attendance.pdf', async (route) => {
    await route.fulfill({ status: 200, contentType: 'application/pdf', body: Buffer.from('%PDF-1.4\n%%EOF\n') });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard/security/reports/personnel-attendance');
  const workspace = page.locator('section.sds-workspace[aria-labelledby]');
  await expect(page.locator('[data-dashboard-topbar]').getByRole('heading', { name: 'گزارش کارکرد پرسنل' })).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'ماه جاری تا امروز' })).toHaveAttribute('aria-pressed', 'true');
  await workspace.getByRole('button', { name: 'ماه گذشته', exact: true }).click();
  await expect(workspace.getByText(/^کارکرد عادی \/ خالص:/)).toBeVisible();
  await expect.poll(() => previewBodies.at(-1)?.restMinutes).toBeUndefined();
  await workspace.getByRole('spinbutton', { name: 'استراحت روش قدیم (دقیقه)' }).fill('90');
  await expect.poll(() => previewBodies.at(-1)?.restMinutes).toBe(90);
  await workspace.getByRole('button', { name: 'آریا متانت', exact: true }).click();
  await expect.poll(() => previewBodies.at(-1)?.personnelIds).toEqual(['person-1']);
  await workspace.getByRole('button', { name: 'جزئیات روزها' }).click();
  const dayDetails = page.getByRole('dialog', { name: 'روزهای آریا متانت' });
  await expect(dayDetails).toBeVisible();
  await expect(dayDetails.getByText('حضور فیزیکی ۹:۰۰ · کارکرد عادی / خالص ۷:۰۰')).toBeVisible();
  await dayDetails.getByRole('button', { name: 'بستن' }).last().click();
  if (process.env.PERSONNEL_ATTENDANCE_QA_SCREENSHOT) {
    await page.screenshot({ path: process.env.PERSONNEL_ATTENDANCE_QA_SCREENSHOT, fullPage: true });
  }
  expect(await workspace.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
  await page.setViewportSize({ width: 780, height: 844 });
  await page.evaluate(() => { document.documentElement.style.zoom = '2'; });
  expect(await workspace.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
  })).toBe(true);
  await page.evaluate(() => { document.documentElement.style.zoom = ''; });
  if (process.env.PERSONNEL_ATTENDANCE_QA_DESKTOP_SCREENSHOT) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.screenshot({ path: process.env.PERSONNEL_ATTENDANCE_QA_DESKTOP_SCREENSHOT, fullPage: true });
  }
  const download = page.waitForEvent('download');
  const exportButton = workspace.getByRole('button', { name: 'دریافت PDF ۱ نفر' }).first();
  await expect(exportButton).toBeEnabled();
  await exportButton.click();
  const downloadedReport = await download;
  expect(downloadedReport.suggestedFilename()).toMatch(/^personnel-attendance-.*\.pdf$/);
  expect(await downloadedReport.path()).not.toBeNull();
});

test('Guard exception dialog uses canonical dropdown and calendar interactions', async ({ page }) => {
  await login(page);
  await page.goto('/dashboard/security/exceptions');
  await page.setViewportSize({ width: 390, height: 844 });

  const workspace = page.locator('section.sds-workspace[aria-labelledby]');
  await workspace.getByRole('button', { name: 'ثبت مورد', exact: true }).click();
  const picker = page.getByRole('dialog');
  await expect(picker.getByRole('heading', { name: 'نوع مورد جدید', exact: true })).toBeVisible();
  await picker.getByRole('button', { name: 'استثنای حضور و غیاب', exact: true }).click();

  const editor = page.getByRole('dialog');
  await expect(editor.getByRole('heading', { name: 'ثبت استثنا', exact: true })).toBeVisible();
  const comboboxes = editor.getByRole('combobox');
  expect(await comboboxes.count()).toBeGreaterThanOrEqual(2);
  await expect(comboboxes.nth(1)).toHaveClass(/sds-field/);
  await comboboxes.nth(1).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('option', { name: 'مرخصی ساعتی', exact: true }).click();

  const dateTriggers = editor.locator('button[aria-haspopup="dialog"]');
  expect(await dateTriggers.count()).toBeGreaterThanOrEqual(2);
  await dateTriggers.first().click();
  const calendar = page.getByRole('dialog', { name: 'انتخاب تاریخ شمسی' });
  await expect(calendar).toBeVisible();
  await expect(calendar.getByRole('gridcell').first()).toHaveClass(/sds-action/);
  await page.keyboard.press('Escape');
  await expect(calendar).toBeHidden();
  await expect(page.getByRole('dialog', { name: 'ثبت استثنا', exact: true })).toBeVisible();
});

test('public, identity, and confirmation routes share the responsive semantic foundation', async ({ page }) => {
  const routes = [
    '/',
    '/about',
    '/contact',
    '/login',
    '/register',
    '/change-password',
    '/contracts/confirm'
  ];

  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of routes) {
    await page.goto(route, { waitUntil: 'commit' });
    const workspace = page.locator('section.sds-workspace[aria-labelledby]');
    await expect(workspace).toBeVisible();
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
        ))
    )).toBe(true);
  }
});

test('public verification workflows stay outside ERP authentication', async ({ page }) => {
  let authChecks = 0;
  await page.route('**/api/auth/me', async (route) => {
    authChecks += 1;
    await route.fulfill({
      status: 401,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Authentication required' }),
    });
  });
  await page.route('**/api/public/contracts/confirm/e2e-token', async (route) => {
    await route.fulfill({
      status: 404,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Invalid confirmation link' }),
    });
  });

  for (const route of ['/apply', '/contracts/confirm', '/contracts/confirm/e2e-token']) {
    const previousAuthChecks = authChecks;
    await page.goto(route);
    await expect.poll(() => authChecks).toBeGreaterThan(previousAuthChecks);
    await expect(page).toHaveURL(new RegExp(`${route.replaceAll('/', '\\/')}$`));
    await expect(page).not.toHaveURL(/\/login$/);
  }
});

test('dashboard overview, BI, and personal workflows use one responsive semantic frame', async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });

  for (const route of ['/dashboard', '/dashboard/bi', '/dashboard/personal']) {
    await page.goto(route);
    const workspace = page.locator('section.sds-workspace[aria-labelledby]');
    await expect(workspace).toBeVisible();
    expect(await workspace.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= document.documentElement.clientWidth + 1;
    })).toBe(true);
    expect(await workspace.evaluate((element) =>
      Array.from(element.querySelectorAll('input, select, textarea'))
        .every((field) => (
          field.getAttribute('type') === 'hidden'
          || field.classList.contains('sds-field')
          || field.getAttribute('type') === 'checkbox'
          || field.getAttribute('type') === 'radio'
          || field.getAttribute('type') === 'range'
        ))
    )).toBe(true);
  }
});
