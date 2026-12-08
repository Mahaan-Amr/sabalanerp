import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readInteractiveSources,
  validateSemanticTokenContract
} from '../../scripts/design-system-token-contract.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const tokenSource = read('frontend/src/styles/design-system-tokens.css');
const sharedModuleSource = read('frontend/src/components/erp/index.tsx');
const enhancedDropdownSource = read('frontend/src/components/EnhancedDropdown.tsx');
const persianCalendarSource = read('frontend/src/components/PersianCalendar.tsx');
const hrRetentionDialogSources = [
  read('frontend/src/features/hr/RetentionActionSheet.tsx'),
  read('frontend/src/features/hr/PermanentDeletionDialog.tsx')
];
const guardSource = read('frontend/src/app/dashboard/security/page.tsx');
const productSelectionSource = read(
  'frontend/src/features/contract-creation/components/steps/Step5ProductSelection.tsx'
);
const focusedProductSources = [
  'CanonicalStairLayerSummary.tsx',
  'ContractRemaindersSection.tsx',
  'LongitudinalProductSection.tsx',
  'OperationCollectionsSection.tsx',
  'PreparedProductSection.tsx',
  'SlabProductSection.tsx',
  'StairLayersSection.tsx',
  'StairProductSection.tsx',
  'productModalPrimitives.tsx'
].map((path) => [
  path,
  read(`frontend/src/features/contract-creation/components/product-modal-system/${path}`)
]);
const focusedProductOverlaySources = [
  'CompactProductConfigurationModal.tsx',
  'RemainingStoneModal.tsx'
].map((path) => [
  path,
  read(`frontend/src/features/contract-creation/components/modals/${path}`)
]);
const contractWizardSources = [
  ['CreateContractWizardClient.tsx', read('frontend/src/features/contract-creation/CreateContractWizardClient.tsx')],
  ['PaymentEntryModal.tsx', read('frontend/src/features/contract-creation/components/modals/PaymentEntryModal.tsx')],
  ['ContractWizardFrame.tsx', read('frontend/src/features/contract-creation/components/shared/ContractWizardFrame.tsx')],
  ['ContractWizardStepViews.tsx', read('frontend/src/features/contract-creation/components/shared/ContractWizardStepViews.tsx')],
  ['WizardNavigation.tsx', read('frontend/src/features/contract-creation/components/shared/WizardNavigation.tsx')],
  ['WizardProgressBar.tsx', read('frontend/src/features/contract-creation/components/shared/WizardProgressBar.tsx')],
  ...[
    'Step1ContractDate.tsx',
    'Step2CustomerSelection.tsx',
    'Step3ProjectManagement.tsx',
    'Step5ProductSelection.tsx',
    'Step6DeliverySchedule.tsx',
    'Step7PaymentMethod.tsx',
    'Step8DigitalSignature.tsx'
  ].map((path) => [
    path,
    read(`frontend/src/features/contract-creation/components/steps/${path}`)
  ])
];
const layoutSource = read('frontend/src/app/layout.tsx');
const dashboardShellSources = [
  ['dashboard/layout.tsx', read('frontend/src/app/dashboard/layout.tsx')],
  ['WorkspaceNavigation.tsx', read('frontend/src/components/WorkspaceNavigation.tsx')],
  ['WorkspaceSwitcher.tsx', read('frontend/src/components/WorkspaceSwitcher.tsx')],
  ['ThemeToggle.tsx', read('frontend/src/components/ThemeToggle.tsx')]
];
const sharedFieldSources = [
  ['FormattedNumberInput.tsx', read('frontend/src/components/FormattedNumberInput.tsx')]
];
const crmSources = [
  'page.tsx',
  'customers/page.tsx',
  'customers/create/page.tsx',
  'customers/[id]/page.tsx',
  'customers/[id]/edit/page.tsx',
  'follow-ups/page.tsx',
  'follow-ups/create/page.tsx',
  'potential-projects/page.tsx',
  'potential-projects/create/page.tsx',
  'potential-projects/[id]/page.tsx'
].map((path) => [path, read(`frontend/src/app/dashboard/crm/${path}`)]);
const salesSources = [
  ['sales/page.tsx', read('frontend/src/app/dashboard/sales/page.tsx')],
  ['sales/contracts/page.tsx', read('frontend/src/app/dashboard/sales/contracts/page.tsx')],
  ['sales/contracts/[id]/page.tsx', read('frontend/src/app/dashboard/sales/contracts/[id]/page.tsx')],
  ['sales/products/page.tsx', read('frontend/src/app/dashboard/sales/products/page.tsx')],
  ['sales/products/create/page.tsx', read('frontend/src/app/dashboard/sales/products/create/page.tsx')],
  ['sales/products/[id]/page.tsx', read('frontend/src/app/dashboard/sales/products/[id]/page.tsx')],
  ['sales/reports/page.tsx', read('frontend/src/app/dashboard/sales/reports/page.tsx')],
  ['contract-templates/page.tsx', read('frontend/src/app/dashboard/contract-templates/page.tsx')],
  ['contract-templates/create/page.tsx', read('frontend/src/app/dashboard/contract-templates/create/page.tsx')],
  ['ProductImportExportModal.tsx', read('frontend/src/components/ProductImportExportModal.tsx')],
  ['SalesReportingDashboard.tsx', read('frontend/src/components/reporting/SalesReportingDashboard.tsx')]
];
const inventoryLogisticsSources = [
  ...[
    'page.tsx',
    'master-data/page.tsx',
    'services/page.tsx',
    'services/cutting-types/create/page.tsx',
    'services/cutting-types/edit/[id]/page.tsx',
    'services/services/create/page.tsx',
    'services/services/edit/[id]/page.tsx',
    'services/stone-finishings/create/page.tsx',
    'services/stone-finishings/edit/[id]/page.tsx',
    'services/sub-services/create/page.tsx',
    'services/sub-services/edit/[id]/page.tsx'
  ].map((path) => [path, read(`frontend/src/app/dashboard/inventory/${path}`)]),
  ...[
    'page.tsx',
    'loadings/page.tsx',
    'loadings/new/page.tsx',
    'loadings/[id]/page.tsx',
    'logistics-ui.tsx'
  ].map((path) => [path, read(`frontend/src/app/dashboard/logistics/${path}`)]),
  ['CatalogImagePicker.tsx', read('frontend/src/components/CatalogImagePicker.tsx')]
];
const accountingSources = [
  ...[
    'page.tsx',
    'audit/page.tsx',
    'contracts/page.tsx',
    'contracts/[contractId]/page.tsx',
    'correction-requests/page.tsx',
    'invoice-candidates/page.tsx',
    'payments/page.tsx',
    'performance/page.tsx',
    'receivables/page.tsx',
    'settings/page.tsx',
    'tax/page.tsx'
  ].map((path) => [path, read(`frontend/src/app/dashboard/accounting/${path}`)]),
  ['AccountingActionModal.tsx', read('frontend/src/features/accounting/AccountingActionModal.tsx')],
  ['accountingUi.tsx', read('frontend/src/features/accounting/accountingUi.tsx')]
];
const peopleAdministrationSources = [
  ...[
    'page.tsx',
    'hiring/page.tsx',
    'hiring/[id]/page.tsx',
    'hiring/authorities/page.tsx',
    'hiring/collateral-templates/page.tsx',
    'migration/page.tsx',
    'personnel/page.tsx',
    'structure/page.tsx'
  ].map((path) => [path, read(`frontend/src/app/dashboard/hr/${path}`)]),
  ...[
    'page.tsx',
    'create/page.tsx',
    '[id]/page.tsx',
    '[id]/edit/page.tsx',
    '[id]/permissions/page.tsx'
  ].map((path) => [path, read(`frontend/src/app/dashboard/users/${path}`)]),
  ...['page.tsx', 'create/page.tsx'].map((path) => [
    path,
    read(`frontend/src/app/dashboard/departments/${path}`)
  ]),
  ...[
    'discount-settings/page.tsx',
    'permissions/page.tsx',
    'reports/page.tsx',
    'sabalan-calendar/page.tsx',
    'security/page.tsx',
    'settings/page.tsx'
  ].map((path) => [path, read(`frontend/src/app/dashboard/admin/${path}`)]),
  ['apply/page.tsx', read('frontend/src/app/apply/page.tsx')],
  ['apply/[token]/page.tsx', read('frontend/src/app/apply/[token]/page.tsx')],
  ['HiringLifecycle.tsx', read('frontend/src/features/hr-hiring/HiringLifecycle.tsx')]
];
const guardAttendanceSource = read('frontend/src/app/dashboard/security/attendance/page.tsx');
const guardVehiclesSource = read('frontend/src/app/dashboard/security/vehicles/page.tsx');
const guardPageSources = [
  'page.tsx',
  'attendance/page.tsx',
  'exceptions/page.tsx',
  'personnel/page.tsx',
  'reports/page.tsx',
  'reports/[personnelId]/page.tsx',
  'reports/shifts/[slotId]/page.tsx',
  'settings/page.tsx',
  'settings/attendance-roster/page.tsx',
  'settings/report-structure/page.tsx',
  'shifts/page.tsx',
  'shifts/[slotId]/page.tsx',
  'supervisor-reports/page.tsx',
  'vehicles/page.tsx'
].map((path) => [
  path,
  read(`frontend/src/app/dashboard/security/${path}`)
]);
const guardSupportingSources = [
  'EnhancedDropdown.tsx',
  'ExceptionRequestForm.tsx',
  'MissionAssignmentForm.tsx',
  'PersianCalendar.tsx',
  'PersianTimePicker.tsx',
  'SecurityNoticeHost.tsx'
].map((path) => [
  path,
  read(`frontend/src/components/${path}`)
]);
const finalSurfaceSources = [
  ['home/page.tsx', read('frontend/src/app/page.tsx')],
  ['about/page.tsx', read('frontend/src/app/about/page.tsx')],
  ['contact/page.tsx', read('frontend/src/app/contact/page.tsx')],
  ['login/page.tsx', read('frontend/src/app/login/page.tsx')],
  ['register/page.tsx', read('frontend/src/app/register/page.tsx')],
  ['change-password/page.tsx', read('frontend/src/app/change-password/page.tsx')],
  ['contracts/confirm/page.tsx', read('frontend/src/app/contracts/confirm/page.tsx')],
  ['contracts/confirm/[token]/page.tsx', read('frontend/src/app/contracts/confirm/[token]/page.tsx')],
  ['ConfirmationContractView.tsx', read('frontend/src/app/contracts/confirm/ConfirmationContractView.tsx')],
  ['dashboard/page.tsx', read('frontend/src/app/dashboard/page.tsx')],
  ['dashboard/bi/page.tsx', read('frontend/src/app/dashboard/bi/page.tsx')],
  ['dashboard/personal/page.tsx', read('frontend/src/app/dashboard/personal/page.tsx')],
  ['PublicHeader.tsx', read('frontend/src/components/public/PublicHeader.tsx')],
  ['PublicFooter.tsx', read('frontend/src/components/public/PublicFooter.tsx')],
  ['PublicMotion.tsx', read('frontend/src/components/public/PublicMotion.tsx')]
];
const globalStylesSource = read('frontend/src/app/globals.css');
const departmentCreationSource = read('frontend/src/app/dashboard/departments/create/page.tsx');
const sharedOverlaySources = [
  ['SuccessModal.tsx', read('frontend/src/components/SuccessModal.tsx')],
  ['ErrorModal.tsx', read('frontend/src/components/ErrorModal.tsx')],
  ['CatalogExcelSyncModal.tsx', read('frontend/src/components/CatalogExcelSyncModal.tsx')],
  ['AccountingActionModal.tsx', read('frontend/src/features/accounting/AccountingActionModal.tsx')]
];

const variablesIn = (source) =>
  new Set(Array.from(source.matchAll(/--(sds-[\w-]+)\s*:/g), (match) => match[1]));

const valuesIn = (source) =>
  new Map(
    Array.from(
      source.matchAll(/--(sds-[\w-]+)\s*:\s*(#[\da-fA-F]{6})\s*;/g),
      (match) => [match[1], match[2]]
    )
  );

const luminance = (hex) => {
  const channels = hex
    .slice(1)
    .match(/.{2}/g)
    .map((channel) => Number.parseInt(channel, 16) / 255)
    .map((channel) =>
      channel <= 0.04045
        ? channel / 12.92
        : ((channel + 0.055) / 1.055) ** 2.4
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
};

const contrast = (first, second) => {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
};

const lightAdapter = tokenSource.match(/:root,\s*\[data-theme="light"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';
const darkAdapter = tokenSource.match(/\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/)?.[1] ?? '';

test('every interactive semantic token reference resolves through a valid light and dark contract', () => {
  const diagnostics = validateSemanticTokenContract({
    tokenSource,
    sources: readInteractiveSources(repositoryRoot)
  });

  assert.deepEqual(diagnostics, []);
});

test('semantic token validation rejects undefined references, missing theme counterparts, and invalid aliases', () => {
  const fixture = [
    ':root,',
    '[data-theme="light"] {',
    '  --sds-text-primary: #111111;',
    '  --sds-accent: var(--sds-accent-missing);',
    '}',
    '[data-theme="dark"] {',
    '  --sds-text-primary: #eeeeee;',
    '}',
    ''
  ].join('\n');
  const diagnostics = validateSemanticTokenContract({
    tokenSource: fixture,
    sources: [['frontend/src/example.tsx', 'const style = "var(--sds-unknown)";']]
  });

  assert.deepEqual(
    diagnostics.map(({ kind, token }) => [kind, token]),
    [
      ['undefined-reference', 'sds-unknown'],
      ['invalid-alias', 'sds-accent'],
      ['missing-theme-counterpart', 'sds-accent']
    ]
  );
});

test('light and dark adapters expose the same required semantic color meanings', () => {
  const requiredThemeTokens = [
    'sds-surface-canvas',
    'sds-surface-panel',
    'sds-surface-subtle',
    'sds-surface-raised',
    'sds-surface-overlay',
    'sds-text-primary',
    'sds-text-secondary',
    'sds-text-muted',
    'sds-text-inverse',
    'sds-border-subtle',
    'sds-border-default',
    'sds-border-strong',
    'sds-accent',
    'sds-accent-hover',
    'sds-accent-soft',
    'sds-focus-ring',
    'sds-success',
    'sds-warning',
    'sds-danger',
    'sds-info'
  ];
  const lightVariables = variablesIn(lightAdapter);
  const darkVariables = variablesIn(darkAdapter);

  for (const token of requiredThemeTokens) {
    assert.ok(lightVariables.has(token), `light adapter is missing --${token}`);
    assert.ok(darkVariables.has(token), `dark adapter is missing --${token}`);
  }
});

test('the semantic interface includes layout, shape, elevation, focus, and motion meanings', () => {
  const variables = variablesIn(lightAdapter);
  for (const token of [
    'sds-space-1',
    'sds-space-8',
    'sds-radius-control',
    'sds-radius-card',
    'sds-radius-dialog',
    'sds-shadow-card',
    'sds-shadow-raised',
    'sds-shadow-focus',
    'sds-motion-fast',
    'sds-motion-standard',
    'sds-motion-slow',
    'sds-control-height'
  ]) {
    assert.ok(variables.has(token), `semantic interface is missing --${token}`);
  }
  assert.match(tokenSource, /prefers-reduced-motion:\s*reduce/);
  assert.match(tokenSource, /:focus-visible/);
});

test('primary, secondary, accent, and status text meanings retain readable contrast', () => {
  for (const [adapterName, adapter] of [
    ['light', lightAdapter],
    ['dark', darkAdapter]
  ]) {
    const values = valuesIn(adapter);
    const panel = values.get('sds-surface-panel');
    assert.ok(panel, `${adapterName} panel must use a directly testable color`);
    for (const token of [
      'sds-text-primary',
      'sds-text-secondary',
      'sds-accent',
      'sds-success',
      'sds-warning',
      'sds-danger',
      'sds-info'
    ]) {
      const foreground = values.get(token);
      assert.ok(foreground, `${adapterName} --${token} must use a directly testable color`);
      assert.ok(
        contrast(foreground, panel) >= 4.5,
        `${adapterName} --${token} must meet 4.5:1 against the panel`
      );
    }
    for (const [foreground, surface] of [
      ['sds-complement-error-ink', 'sds-complement-error-surface'],
      ['sds-glass-action-ink', 'sds-glass-action-fill'],
    ]) {
      assert.ok(values.has(foreground) && values.has(surface), `${adapterName} must define --${foreground} and --${surface}`);
      assert.ok(contrast(values.get(foreground), values.get(surface)) >= 4.5, `${adapterName} --${foreground} must meet 4.5:1 against --${surface}`);
    }
  }
});

test('the canonical module hides semantic styling behind its shared interface', () => {
  assert.match(sharedModuleSource, /className=\{cx\('sds-workspace/);
  assert.match(sharedModuleSource, /sds-action-solid/);
  assert.match(sharedModuleSource, /sds-tone-surface/);
  assert.match(sharedModuleSource, /motion-reduce:animate-none/);
});

test('Department Creation composes the canonical page, section, field, feedback, and action interfaces', () => {
  assert.match(departmentCreationSource, /<ErpPage/);
  assert.match(departmentCreationSource, /<ErpSection/);
  assert.match(departmentCreationSource, /<ErpField/);
  assert.match(departmentCreationSource, /<ErpCheckbox/);
  assert.match(departmentCreationSource, /<ErpInlineState/);
  assert.match(departmentCreationSource, /<ErpButton/);
  assert.doesNotMatch(departmentCreationSource, /\balert\(/);
  assert.doesNotMatch(departmentCreationSource, /\bsds-(?:workspace|workspace-surface|action|field)\b/);
  assert.match(sharedModuleSource, /export function ErpField\(/);
  assert.match(sharedModuleSource, /aria-describedby/);
  assert.match(sharedModuleSource, /aria-invalid/);
});

test('shared feedback, catalog sync, and Accounting actions compose the canonical pending-safe overlay', () => {
  for (const [file, source] of sharedOverlaySources) {
    assert.match(source, /<ErpSheet/, `${file} must use the canonical overlay`);
    assert.doesNotMatch(source, /\brole="dialog"/, `${file} must not implement a local dialog`);
    assert.doesNotMatch(source, /fixed inset-0/, `${file} must not implement a local backdrop`);
  }
  const catalog = sharedOverlaySources.find(([file]) => file === 'CatalogExcelSyncModal.tsx')[1];
  const accounting = sharedOverlaySources.find(([file]) => file === 'AccountingActionModal.tsx')[1];
  assert.match(catalog, /pending=\{loading\}/);
  assert.match(catalog, /<ErpSegmentedControl/);
  assert.match(catalog, /<ErpInlineState/);
  assert.match(accounting, /pending=\{busy\}/);
  assert.match(accounting, /<ErpField/);
  assert.match(sharedModuleSource, /pending = false/);
  assert.match(sharedModuleSource, /aria-busy=\{pending \|\| undefined\}/);
  assert.match(sharedModuleSource, /event\.key === 'Escape'/);
  assert.match(sharedModuleSource, /dismissibleRef\.current/);
  assert.match(sharedModuleSource, /querySelectorAll<HTMLElement>\('\[data-erp-sheet-root\]'\)/);
  assert.match(sharedModuleSource, /\}, \[open\]\);/);
  assert.match(sharedModuleSource, /data-erp-overlay-root/);
  assert.match(sharedModuleSource, /overlayRoots\.item\(overlayRoots\.length - 1\)/);
  assert.match(enhancedDropdownSource, /aria-describedby=\{ariaDescribedBy\}/);
  assert.match(enhancedDropdownSource, /overlayPortalContainer\?\.current \|\| document\.body/);
  assert.match(enhancedDropdownSource, /onKeyDown=\{handleKeyDown\}/);
  assert.match(enhancedDropdownSource, /case 'Escape':[\s\S]*?stopPropagation\(\)/);
  assert.match(enhancedDropdownSource, /requestAnimationFrame\(\(\) => dropdownRef\.current\?\.focus\(\)\)/);
  assert.match(persianCalendarSource, /aria-describedby=\{ariaDescribedBy\}/);
  assert.match(persianCalendarSource, /overlayPortalContainer\?\.current \|\| document\.body/);
});

test('Guard and Product Selection both cross the shared interface seam', () => {
  assert.match(guardSource, /from '@\/components\/erp'/);
  assert.match(guardSource, /<ErpWorkspacePage/);
  assert.match(productSelectionSource, /from '@\/components\/erp'/);
  assert.match(productSelectionSource, /className="sds-workspace /);
  assert.match(productSelectionSource, /<ErpInlineState kind="error"/);
  assert.match(productSelectionSource, /<ErpButton/);
  assert.match(layoutSource, /design-system-tokens\.css/);
});

test('Product Selection catalog and cart consume canonical presentation modules', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|gray|green|indigo|neutral|orange|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  assert.doesNotMatch(productSelectionSource, hardcodedPalette);
  assert.doesNotMatch(productSelectionSource, rawControl);
  assert.doesNotMatch(productSelectionSource, /جزئیات شناسه‌های فیزیکی/);
  assert.match(productSelectionSource, /data-contract-row-id=\{rowId\}/);
  assert.match(productSelectionSource, /controller\.cart\.(?:editItem|duplicateItem|removeItem)\(rowId\)/);
});

test('focused Product Selection workflows use one semantic dialog and control interface', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|gray|green|indigo|neutral|orange|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of [...focusedProductSources, ...focusedProductOverlaySources]) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
  }
  for (const [path, source] of focusedProductOverlaySources) {
    assert.match(source, /<CentralProductModalShell/, `${path} must share the canonical dialog`);
  }
  const shell = focusedProductSources.find(([path]) => path === 'productModalPrimitives.tsx')[1];
  assert.match(shell, /event\.key === 'Escape' && !event\.defaultPrevented && !pending/);
  assert.match(shell, /event\.key === 'Tab'/);
  assert.match(shell, /previouslyFocused\?\.focus\(\)/);
  assert.match(shell, /useReducedMotion\(\)/);
});

test('Sales contract visual regressions keep compact alignment, contrast, spacing, and finishing focus', () => {
  const stepViews = contractWizardSources.find(([path]) => path === 'ContractWizardStepViews.tsx')[1];
  const workflow = read('frontend/src/components/erp/index.tsx');
  const primitives = focusedProductSources.find(([path]) => path === 'productModalPrimitives.tsx')[1];
  const longitudinal = focusedProductSources.find(([path]) => path === 'LongitudinalProductSection.tsx')[1];
  const operations = focusedProductSources.find(([path]) => path === 'OperationCollectionsSection.tsx')[1];

  assert.match(stepViews, /<ErpButton[\s\S]{0,180}label="ایجاد مشتری"/);
  assert.match(stepViews, /<ErpButton[\s\S]{0,180}label="ایجاد پروژه"/);
  assert.doesNotMatch(stepViews, /dark:text-\[var\(--sds-text-inverse\)\]/);
  assert.match(workflow, /<nav aria-label=\{ariaLabel\} className="mb-/);
  assert.match(primitives, /export \{ CompactSwitch \} from '@\/components\/erp'/);
  const sharedSwitch = workflow.slice(workflow.indexOf('export function CompactSwitch'), workflow.indexOf('export function ErpSegmentedControl'));
  assert.match(sharedSwitch, /h-11[^\n]+!min-h-11[^\n]+w-\[51px\]/);
  assert.match(sharedSwitch, /data-switch-track[\s\S]{0,180}h-\[31px\][^\n]+w-\[51px\]/);
  assert.match(sharedSwitch, /checked[\s\S]{0,80}\? 'translate-x-5 bg-\[var\(--sds-text-inverse\)\]'[\s\S]{0,80}: 'translate-x-0 bg-\[var\(--sds-text-secondary\)\]'/);
  assert.match(sharedSwitch, /border-\[var\(--sds-border-strong\)\][^\n]+bg-\[var\(--sds-surface-subtle\)\]/);
  assert.match(workflow, /top-\[1\.375rem\] z-0/);
  assert.match(workflow, /relative z-20 h-11 w-11/);
  assert.match(longitudinal, /<ProductMeasurements>/);
  assert.match(primitives, /className="sds-product-measurement-grid"/);
  assert.match(operations, /kind="finishing"[\s\S]{0,180}focusOnMount/);
  assert.match(operations, /min-h-11 w-full[^\n]+px-3 py-2/);
  assert.match(
    operations,
    /tone=\{selectedEdges\.has\(edge\) \? 'primary' : 'neutral'\}[\s\S]{0,120}variant=\{selectedEdges\.has\(edge\) \? 'solid' : 'outline'\}/,
    'selected front, back, left, and right tool edges must use the semantic accent state'
  );
  assert.match(
    operations,
    /aria-pressed=\{hasBothLongitudinalEdges\}[\s\S]{0,180}variant=\{hasBothLongitudinalEdges \? 'solid' : 'outline'\}/,
    'the two-length tool shortcut must expose and display its selected state'
  );
  assert.match(
    operations,
    /aria-pressed=\{hasFullPerimeter\}[\s\S]{0,180}variant=\{hasFullPerimeter \? 'solid' : 'outline'\}/,
    'the full-perimeter tool shortcut must expose and display its selected state'
  );
});

test('the complete Contract Creation wizard uses the shared semantic and accessible interface', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;
  const inaccessibleClickTarget = /<(?:div|span|li)\b[^>]*\bonClick\s*=/;

  for (const [path, source] of contractWizardSources) {
    assert.match(source, /from '@\/components\/erp'|\.\.\/shared\/ContractWizardStepViews/, `${path} must cross the canonical seam`);
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, inaccessibleClickTarget, `${path} must use semantic controls`);
    assert.doesNotMatch(source, /glass-liquid/, `${path} must not expose the legacy glass layer`);
  }

  const wizard = contractWizardSources.find(([path]) => path === 'CreateContractWizardClient.tsx')[1];
  const frame = contractWizardSources.find(([path]) => path === 'ContractWizardFrame.tsx')[1];
  const paymentDialog = contractWizardSources.find(([path]) => path === 'PaymentEntryModal.tsx')[1];
  const editRecoveryBoundary = read('frontend/src/features/contract-creation/utils/contractEditRecoveryBoundary.ts');
  const progress = contractWizardSources.find(([path]) => path === 'WizardProgressBar.tsx')[1];
  const navigation = contractWizardSources.find(([path]) => path === 'WizardNavigation.tsx')[1];
  const erpPrimitives = read('frontend/src/components/erp/index.tsx');
  const neumorphicPrimitives = read('frontend/src/components/erp/NeumorphicPrimitives.tsx');

  assert.match(wizard, /<ContractWizardStage/);
  assert.match(frame, /<ErpNeumorphicWorkflowLayout/);
  assert.match(wizard, /contractSubmission\.isSubmitting/);
  assert.match(wizard, /editRecovery\.blocked/);
  assert.match(wizard, /contractEditRecoveryBoundaryProps/);
  assert.match(editRecoveryBoundary, /inert: true/);
  assert.doesNotMatch(editRecoveryBoundary, /inert: ''/);
  assert.match(wizard, /<ErpNeumorphicDialog/);
  assert.match(neumorphicPrimitives, /role="dialog"/);
  assert.match(neumorphicPrimitives, /aria-modal="true"/);
  assert.match(neumorphicPrimitives, /createPortal\(open \? dialog : null, document\.body\)/);
  assert.match(neumorphicPrimitives, /max-h-\[calc\(100dvh-1\.5rem\)\]/);
  assert.match(neumorphicPrimitives, /event\.key === "Escape"/);
  assert.match(neumorphicPrimitives, /event\.key === "Tab"/);
  assert.match(neumorphicPrimitives, /previouslyFocused\?\.focus\(\)/);
  assert.doesNotMatch(wizard, /مراحل ایجاد قرارداد را تکمیل کنید/u);
  assert.match(paymentDialog, /<CentralProductModalShell/);
  assert.match(paymentDialog, /closeVariant="outline"/);
  assert.match(progress, /<ErpNeumorphicWorkflowProgress/);
  assert.match(navigation, /<ErpNeumorphicWorkflowNavigation/);
  assert.match(erpPrimitives, /aria-current=\{isActive \? 'step' : undefined\}/);
  assert.match(erpPrimitives, /aria-busy=\{pending\}/);
});

test('the application shell preserves shared behavior through canonical accessible surfaces', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|gray|green|indigo|neutral|orange|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;
  const inaccessibleClickTarget = /<(?:div|span|li)\b[^>]*\bonClick\s*=/;

  for (const [path, source] of dashboardShellSources) {
    assert.match(source, /from '@\/components\/erp'/, `${path} must cross the canonical seam`);
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, inaccessibleClickTarget, `${path} must use semantic controls`);
    assert.doesNotMatch(source, /glass-liquid-/, `${path} must not expose the legacy glass layer`);
  }
  const shell = dashboardShellSources[0][1];
  assert.match(shell, /mustChangePassword/);
  assert.match(shell, /authAPI\.logout/);
  assert.match(shell, /aria-label="بازکردن منوی اصلی"/);
  assert.match(shell, /event\.key === 'Escape'/);
});

test('HR retention dialogs use the centered responsive overlay presentation', () => {
  assert.match(sharedModuleSource, /presentation\?: 'sheet' \| 'modal'/);
  assert.match(sharedModuleSource, /!m-0 flex items-center justify-center p-3 sm:p-4/);
  // The fixed overlay already owns viewport bounds and padding. Its child must
  // fit that available height even when document zoom changes CSS viewport units.
  assert.match(sharedModuleSource, /max-h-full/);
  assert.match(sharedModuleSource, /bg-\[var\(--sds-surface-overlay\)\] backdrop-blur-sm/);
  for (const source of hrRetentionDialogSources) {
    assert.match(source, /<ErpSheet/);
    assert.match(source, /presentation="modal"/);
  }
});

test('shared formatted numeric entry consumes the canonical field primitive', () => {
  for (const [path, source] of sharedFieldSources) {
    assert.match(source, /from '@\/components\/erp'/, `${path} must cross the canonical seam`);
    assert.match(source, /<ErpInput/);
    assert.doesNotMatch(source, /<input\b/);
  }
});

test('public, identity, confirmation, dashboard, BI, and personal surfaces finish the semantic migration', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;
  const inaccessibleClickTarget = /<(?:div|span|li)\b[^>]*\bonClick\s*=/;

  for (const [path, source] of finalSurfaceSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, inaccessibleClickTarget, `${path} must use accessible controls`);
    assert.doesNotMatch(source, /glass-liquid-/, `${path} must not expose the retired glass layer`);
  }

  for (const path of ['page.tsx', 'about/page.tsx', 'contact/page.tsx']) {
    const source = finalSurfaceSources.find(([candidate]) => candidate === (path === 'page.tsx' ? 'home/page.tsx' : path))[1];
    assert.match(source, /<main className="sds-workspace"/, `${path} must expose a semantic workspace root`);
  }
  assert.doesNotMatch(globalStylesSource, /glass-liquid-|--erp-|--theme-/);
});

test('CRM registry and pipeline routes use canonical controls without tutorial clutter', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;
  const inaccessibleClickTarget = /<(?:div|span|li)\b[^>]*\bonClick\s*=/;

  for (const [path, source] of crmSources) {
    assert.match(source, /from '@\/components\/erp'/, `${path} must cross the canonical seam`);
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, inaccessibleClickTarget, `${path} must use semantic controls`);
    assert.doesNotMatch(source, /glass-liquid|CrmGuide|data-crm-guide/, `${path} must omit legacy tutorials`);
  }
});

test('Sales management and interactive template surfaces use the shared semantic interface', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of salesSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, /<div\b[^>]*\bonClick=/, `${path} must not use inaccessible clickable containers`);
  }
});

test('Inventory catalogs and Logistics operations consume canonical semantic controls', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of inventoryLogisticsSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, /<div\b[^>]*\bonClick=/, `${path} must not use inaccessible clickable containers`);
  }
});

test('Accounting entry, review, and oversight surfaces use canonical semantic controls', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of accountingSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, /<div\b[^>]*\bonClick=/, `${path} must not use inaccessible clickable containers`);
  }
});

test('People, applicant, permission, and administration surfaces use canonical semantic controls', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|fuchsia|gray|green|indigo|lime|neutral|orange|pink|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of peopleAdministrationSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, /<div\b[^>]*\bonClick=/, `${path} must not use inaccessible clickable containers`);
  }
});

test('Guard daily operations do not reimplement palette or native-control presentation', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|gray|green|indigo|neutral|orange|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [name, source] of [
    ['Guard attendance', guardAttendanceSource],
    ['Guard vehicles', guardVehiclesSource]
  ]) {
    assert.doesNotMatch(source, hardcodedPalette, `${name} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${name} must consume canonical controls`);
    assert.match(source, /ErpWorkspacePage/);
    assert.match(source, /erpFieldLabelClassName/);
    assert.match(source, /ErpSkeleton/, `${name} must retain a loading state`);
    assert.match(source, /ErpInlineState/, `${name} must retain an error state`);
    assert.match(source, /ErpEmptyState/, `${name} must retain an empty state`);
  }
});

test('every Guard route consumes the shared semantic interface', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|gray|green|indigo|neutral|orange|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of guardPageSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.match(source, /ErpWorkspacePage/, `${path} must use the shared workspace frame`);
  }
});

test('Guard dialogs and shared field widgets do not expose the legacy visual layer', () => {
  const hardcodedPalette =
    /\b(?:bg|border|fill|from|outline|ring|shadow|stroke|text|to|via)-(?:amber|blue|cyan|emerald|gray|green|indigo|neutral|orange|purple|red|rose|sky|slate|stone|teal|violet|yellow|zinc|black|white)(?:-\d{2,3})?(?:\/\d+)?\b|#[\da-fA-F]{3,8}\b/;
  const rawControl = /<(?:button|input|select|textarea)\b/;

  for (const [path, source] of guardSupportingSources) {
    assert.doesNotMatch(source, hardcodedPalette, `${path} must use semantic meanings`);
    assert.doesNotMatch(source, rawControl, `${path} must consume canonical controls`);
    assert.doesNotMatch(source, /glass-liquid/, `${path} must not expose the old glass layer`);
    assert.match(source, /from '@\/components\/erp'/, `${path} must cross the canonical module seam`);
  }
});
