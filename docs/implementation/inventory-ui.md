# Inventory workspace presentation

## Sales-aligned inventory workspace

Inventory uses the Sales material through the dashboard presentation provider, including body-mounted menus, sheets and dropdowns. The main header owns the page title. Products opens the shared Sales route. Services and master data keep the dashboard availability checks. Unavailable shortcuts show their reason or «به‌زودی». Duties remain in workspace navigation.

| Inventory surface | Sales reference and shared interface | Behavior covered |
| --- | --- | --- |
| Landing and navigation | Sales landing, shared drawer and account controls, `ErpWorkspaceLandingHeader` and `ErpShortcutGroup` | Product handoff, category links, restricted shortcuts and future destinations |
| Seven master-data categories | Contracts list and detail toolbar, compact `ErpListPage`, `ErpSegmentedControl`, `ErpSheet` | Direct section links, responsive records, code and name search, authorized editing, deactivation, loading errors and draft retention |
| Six service catalogs | Contracts list and Sales product forms, anchored row menu and adaptive choices | Independent tab searches, totals, rates in toman, units and status |
| Service, tool type, tool and stone finishing | Sales focused forms, shared `InventoryMasterDataForm` in a wide form sheet | Existing create/edit URLs, validation, upload state and pending submission |
| Stair length and layer type | Sales focused forms, `ErpField`, `ErpAdaptiveSelect` and `ErpSheet` | Meter/centimeter values, layer pricing and calculation units |
| Operation minimum | Sales focused forms and permission feedback | The independent minimum permission, blank/zero and existing API representation |
| Shared products | Sales product list, detail, edit and seven-stage workflow | Rial base prices, effective edit permission, stage prerequisites and contract return |
| Excel and duties | Shared Excel overlays and destination duty queue/detail | Existing exchange formats, preview and apply, authorized decisions and evidence |

The service and master-data list tests use intercepted catalog mutations. The contract-return scenario follows the product link from the restored product-selection stage and submits a fixture product. Mobile interaction cases use Playwright's iPhone 13 and Pixel 7 profiles. The acceptance history below belongs to the prior design.

The existing product wizard progress bar, shared Excel modal and destination duty components serve the corresponding inventory journeys. The shared shortcut now supports an unavailable item with an explanation. The shared button’s optional dialog trigger behavior records focus before opening so closing the form returns focus even after a WebKit touch. Standalone inventory forms share a route-backed sheet built from the existing form and sheet components.

## Local verification, 2026-12-10

The frontend production build and design-system checks passed. The foundation suite passed 25 tests, the adoption suite passed 14, and seven focused behavior tests passed. Browser acceptance covered 31 distinct cases across the inventory workspace, mobile interaction, Sales convergence, and the shared Excel overlay. All 31 passed together in the final run with retries disabled, including the four families’ edit payloads, the layer price payload, and both Excel import scenarios. Excel tests downloaded the actual templates and intercepted preview and apply requests to exercise error recovery and single submission.

Mobile touch checks used Playwright WebKit with the iPhone 13 profile and Chromium with the Pixel 7 profile. Both exercised the drawer, service tabs, form input, overlaid unit selector and return of focus in light and dark themes. Desktop and responsive checks included 320, 390, 768, 914, 1280 and 1440 pixel viewports. Browser emulation was the extent of device coverage. Physical phones, a production database round-trip for every mutation and the entire unrelated end-to-end suite were outside this verification.

The evidence pairs show Sales on the left and Inventory on the right, with light mode above dark mode. [390-pixel dashboard comparison](../../reports/qa/inventory-sales-design/comparison-390.png) · [1280-pixel dashboard comparison](../../reports/qa/inventory-sales-design/comparison-1280.png) · [390-pixel list comparison](../../reports/qa/inventory-sales-design/lists-390.png) · [1280-pixel list comparison](../../reports/qa/inventory-sales-design/lists-1280.png)

The complete Docker rebuild and verification command was interrupted during concurrent builds after local frontend memory exhaustion. The existing Compose services subsequently passed browser preflight, and the focused frontend rebuild succeeded. Scoped TypeScript checking passed. The separate repository-wide check encountered an accounting test compilation error and concurrently changing Next-generated types.

## Follow-up verification, 2026-12-13

The existing `sabalanerp-local` stack passed `npm run docker:verify -- --running` before and after the frontend-only rebuild. Backend/database, the frontend API proxy and page, and the Inquiry page responded successfully. Seventeen authenticated read requests also returned HTTP 200 across the seven master-data categories, six service catalogs, shared products and the two permission endpoints. The product and service exports both returned a valid XLSX signature.

The visual review covered 390 × 844 and 1280 × 844 in light and dark. It compared the actual Sales landing, contract list and detail, contract product stage, shared product catalog and their overlays with the corresponding inventory surfaces. Test records were provided through browser fixtures for reproducible screenshots and controlled catalog updates.

| Inventory coverage | Sales reference and representative evidence |
| --- | --- |
| Dashboard, full-screen drawer, laptop sidebar and account menu | Shared dashboard navigation and account menu. [Mobile](../../reports/qa/inventory-sales-design/recheck-2026-12-13/navigation-390.webp) · [Laptop](../../reports/qa/inventory-sales-design/recheck-2026-12-13/navigation-1280.webp) |
| Seven master-data and six service lists, with desktop rows and mobile cards | Contract list and shared compact list controls. [Mobile](../../reports/qa/inventory-sales-design/recheck-2026-12-13/lists-390.webp) · [Laptop](../../reports/qa/inventory-sales-design/recheck-2026-12-13/lists-1280.webp) |
| Duty list and detail, including the permitted reassignment confirmation | Contract detail and shared summary panels. [Mobile](../../reports/qa/inventory-sales-design/recheck-2026-12-13/details-390.webp) · [Laptop](../../reports/qa/inventory-sales-design/recheck-2026-12-13/details-1280.webp) |
| Four standalone create/edit families, stair length and layer-type sheets, minimum quantity and all seven product creation stages | Sales authoring and the contract product-selection stage. [Mobile](../../reports/qa/inventory-sales-design/recheck-2026-12-13/forms-390.webp) · [Laptop](../../reports/qa/inventory-sales-design/recheck-2026-12-13/forms-1280.webp) |
| Row actions, master-data deactivation, service and finishing deletion, shared product deletion and status feedback | Glass action menus and shared confirmation sheets. [Mobile](../../reports/qa/inventory-sales-design/recheck-2026-12-13/actions-390.webp) · [Laptop](../../reports/qa/inventory-sales-design/recheck-2026-12-13/actions-1280.webp) |
| Product and service Excel dialogs, preview failure, apply and export | Shared catalog Excel modal. [Mobile](../../reports/qa/inventory-sales-design/recheck-2026-12-13/excel-390.webp) · [Laptop](../../reports/qa/inventory-sales-design/recheck-2026-12-13/excel-1280.webp) |

Comparisons place the Sales reference on the left and Inventory on the right, with light above dark. The master-data quantity column, unit choices and Sales product wizard now display the Persian names for millimeters, centimeters and meters. Catalog identifiers use local bidirectional isolation and retain their original RTL alignment. The TypeScript check uses the repository's ES5 target and the accounting test now consumes the match iterator with `Array.from`.

The production frontend build, standalone frontend TypeScript check, design-system check, 25 foundation tests, 14 adoption tests, five browser infrastructure tests, and 10 focused behavior tests passed. Three backend minimum-permission tests and the local PostgreSQL integration test passed. The integration test created records within a transaction and verified approval thresholds and unrestricted values before rolling back its fixtures. Mobile emulation repeated the same touch checks three times on each of Playwright WebKit / iPhone 13 and Chromium / Pixel 7. The test switches the theme through the application's control and allows subpixel settling in bounding-box comparisons. Physical phones and production database writes were outside local verification.

The four browser specs originally requested ran without filtering out the CRM convergence, Sales template or Accounting overlay cases. All 42 case results passed in the full replay. Playwright reported a worker shutdown timeout after the cases finished, so that command returned a nonzero exit status. The iPhone and Pixel follow-up completed with all six repeated cases passing and a zero exit status. The earlier failed reference screenshot used an incomplete fixture; the follow-up fixture includes the same department and responsible-seller fields as the detail response. After rebuilding with decimal formatting, live database rows in both measured categories displayed Persian digits and units. The final targeted runs passed the seven-stage wizard, the full catalog visual matrix including the unit selector, and the protected edit with the decimal-string payload returned by the real API.

## Earlier inventory design

The user approved the static Inventory gallery and its follow-up Sales-style wizard revision before authorizing implementation on 2026-09-29. The approved reference is `output/inventory-ui-proposal/index.html`; its sample data is illustrative.

## Implemented scope

- Equal dashboard entry points for products, services, and master data; category shortcuts select the existing master-data page instead of nonexistent routes.
- Master-data and six service catalog lists use canonical responsive lists, focused edit/create sheets, and secondary row-action menus. Tables become records on small screens. Existing soft-delete consequences are stated in canonical confirmation dialogs.
- The four standalone catalog creation/editing families use responsive canonical fields and protected submit/cancel actions.
- Shared Sales product list/detail/edit/delete presentation follows the same controls. Product creation reuses Sales `WizardProgressBar` with its existing seven product-specific stages.
- Services are discoverable in workspace navigation. Inventory movements and reports retain their unavailable state. Existing shared duty and Excel interfaces are reused.
- `ErpListPage` gains optional section navigation and menu-style row actions; existing consumers retain the default icon actions.

The 2026-09-30 visual revision removes the duty block from the Inventory landing page, uses the HR workspace's canonical neumorphic cards for its primary and master-data links, and applies the Logistics workspace presentation scope to Inventory list action menus. The duty route remains available through workspace navigation; the catalog routes and action consequences are unchanged.

Revision verification: the frontend production build, design-system check, 25 foundation tests, 14 adoption tests, and five targeted browser cases passed. The browser cases check the removed dashboard block, HR-style card class, 320px light/dark layout, Logistics-style menu scope at 914px, menu Escape behavior, and unchanged master-data and service actions.

## Preserved behavior

No backend, database, calculations, permissions, catalog identities, API mutation payloads, units, import/export behavior, duty evidence, product prerequisites, or contract return flow were changed. Service rates retain toman and product base prices retain rial. Permission counts are no longer presented as dashboard metrics. Pending sheets protect dismissal; inline validation retains the entered draft.

## Acceptance

Executed against the existing `sabalanerp-local` Compose project:

- `npm run design-system:check`
- `npm run test:design-system-foundation` (25 tests)
- `npm run test:design-system-adoption` (14 tests)
- Focused Inventory master-data/Sales authoring behavioral tests (4 tests)
- `npm run build:frontend`
- `npm run docker:verify` (backend/database, frontend proxy/page and inquiry health)
- `inventory-workspace.spec.ts`: nine browser cases covering 320px light/dark lists, all four create/edit families, master-data section navigation and protected pending save, catalog menu/validation, all seven wizard stages and shared product detail/editing. Additional list checks cover 768px and 1440px.
- Nine relevant Inventory/Sales convergence and Catalog Excel overlay browser cases passed, covering protected creation/save/submission, status actions, loading errors, zoom and Excel actions. The final rerun of the adjusted list/error assertions and Excel overlay passed all three cases without retries. An earlier interrupted-runtime response during the shared Accounting portion of the Excel test passed on rerun.

Browser fixtures intercept mutations to avoid adding operational data. Accessibility scans assert no serious/critical violations on the tested forms and overlays. This is targeted browser verification, not an exhaustive test of every possible operational record or permission combination. Standalone repository-wide TypeScript checking still reports existing unrelated accounting/partner/sales test-fixture errors; the frontend production build passes.

The implementation is local; no remote push or production deployment was performed.
