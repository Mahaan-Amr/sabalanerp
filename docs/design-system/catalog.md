# Sabalan Design System catalog

This is the required discovery page for interactive Sabalan ERP work by humans and coding agents. The system is platform-owned. Guard and Contract Product Selection demonstrate it; shared modules must not contain Guard, contract, security, or other workspace-specific concepts.

## Choose the deepest existing interface

Import from `@/components/erp`. Prefer a workflow-sized composition over rebuilding it from smaller pieces:

| Need | Canonical interface |
| --- | --- |
| Workspace frame and hierarchy | `ErpWorkspacePage`, `ErpPage`, `ErpSection`, `ErpTwoColumn`, `ErpDisclosure` for mounted supplementary sections |
| Workspace landing | `ErpWorkspaceLanding`, `ErpWorkspaceLandingHeader`, `ErpWorkspaceLandingGroups`, `ErpShortcutGroup`, and `ErpShortcutLink` |
| Workspace presentation through shared views and body portals | `ErpPresentationProvider scope="workspace"`; default consumers retain their existing presentation, and `ErpSheet` can explicitly override its scope |
| Actions | `ErpButton`, `ErpPressable`, `ErpIconButton`, `ErpActionMenu`, `ErpActionGrid` |
| Mobile workspace navigation | `ErpMobileBottomNavigation`, including `variant="compact"` for up to five icon-only destinations |
| Guided workflows | `ErpGlassWorkflowProgress` and `ErpNeumorphicWorkflowLayout appearance="glass"` for a connected desktop rail and a mobile stage picker |
| Fields | `ErpField`, `ErpInput`, `ErpSelect`, `ErpSearchableSelect` for searchable option lists, `ErpTextarea`, `ErpCheckbox`, `ErpCheckboxControl` |
| Time | `ErpTimePicker` for direct 24-hour entry and scroll wheels, with `precision="second"` when needed. Use `ErpPersianDateField` with `valueFormat="local-datetime"` for combined local dates and times. |
| Choice | `ErpSegmentedControl`; focused product compositions may use `CompactSegmentedControl`, `CompactSwitch`, and `CompactUnitSwitch` |
| Selectable records | `ErpSelectionCard` for customer, project, product, or other record choices with a clear border and an explicit selected state |
| Data and summaries | `ErpListPage`, `ErpCard`, `ErpMetricGrid`, `ErpSummaryGrid`, `ErpFieldView`, `ErpStatusSummary` |
| Feedback | `ErpInlineState`, `ErpEmptyState`, `ErpLoading`, `ErpSkeleton`, `ErpStatus`, `ErpBadge` |
| Focused work | `ErpSheet` with `presentation="modal"` for dialogs and `pending` for protected actions; product configuration uses `CentralProductModalShell` |

`ErpListPage` supports `sectionNavigation` before filters and `rowActionMode="menu"` for a labeled primary row action with secondary actions in the canonical portal menu. Its default icon presentation remains available. Use `filterLayout="wide-search"` for a three-column desktop filter group with a wider first search field, and `showFilterLabels` for persistent labels. Both are opt-in; narrow screens retain a single column. `ErpFilters` exposes the same options as `layout` and `showLabels`. Use `filterLayout="compact"` and `density="compact"` for a workspace record list with two mobile filters below search, high-contrast table headings, and compact cards. A column can use `mobilePlacement="header"` to show identity or status at the top of each card.

`ErpPage secondaryActions` groups supplementary actions in a portal menu. Use `ErpPage headerDetails` for a compact record overview within the header and `ErpSegmentedControl appearance="toolbar"` for its adjacent section navigation. Use `ErpFieldView appearance="row"` for read-only metadata in a shared section, and `ErpDisclosure density="compact"` for a small group of optional controls.

`ErpDisclosure hoverEffect="shadow"` uses the shared card hover shadow while preserving the header colors. The default disclosure presentation remains unchanged. `ErpNeumorphicWorkflowLayout context` adds optional workflow context beneath the title through the canonical workspace header.

`ErpDisclosure focusOnOpen` moves focus to the details panel on activation and scrolls its title into view. It respects the reduced-motion preference. For a single-open accordion, keep one active ID in the parent and pass each disclosure its controlled `open` and `onOpenChange`. Use `indicator="chevron"` for a compact trigger. The existing `expanded` prop opens an uncontrolled panel initially or on a later request.

`ErpSegmentedControl` options accept `countSuffix` to qualify a positive count, for example when it represents only new records.

`ErpSearchableSelect` exposes optional `onSearchChange` and `loading` for server-backed option discovery. The feature owns authorization, debouncing, stale-response protection, and retaining the selected identity; the shared control retains its existing keyboard, focus and portal behavior.

`ErpActionMenu portal` escapes scrolling containers on desktop and uses the canonical focused sheet on mobile. Within `ErpGlassDropdowns`, the action menu stays anchored at every width and uses the same refractive material as selection menus. Use `ErpActionMenu anchor` for labeled, controlled triggers. Share one active ID and pass the triggers' common boundary so the action list can open above or below the entire group, including when it wraps on mobile.

`ErpNeumorphicWorkflowProgress` steps may specify `disabled` and `disabledReason` to preserve workflow prerequisites. `ErpSummaryGrid` supports two, three or four columns.

If a canonical interface owns behavior, do not reproduce that behavior locally. Add a generic capability to the canonical module when it benefits multiple domains. Keep domain compositions close to their feature.

## Semantic presentation

Use `sds-*` classes or `var(--sds-*)` only for composition that no canonical module already owns.

- Surfaces: canvas, panel, subtle, raised, overlay.
- Text: primary, secondary, muted, inverse.
- Borders: subtle, default, strong.
- Actions: accent, accent-hover, accent-soft, accent-on-soft, focus-ring.
- Status: success, warning, danger, info, and purple, with matching surface and border meanings.
- Structure: shared spacing, control height, radii, shadows, motion durations, and easing.

Light and dark themes expose the same meanings. A feature must never choose a Tailwind palette color to communicate status or hierarchy.

## Variants and responsive behavior

Use action `variant` (`solid`, `soft`, `outline`, `ghost`, `glass`) for emphasis and `tone` (`neutral`, `primary`, `success`, `warning`, `danger`, `info`, `purple`) for meaning. Destructive actions use the danger tone and explicit confirmation when consequences are not easily reversible.

Use the glass variant for one principal action in a workspace landing header. The shared renderer samples that header's tokenized background and displaces it at the action rim. Text and icons stay above the lens and keep their contrast. Unsupported rendering and reduced transparency use the opaque action surface. Keep light and press feedback inside the action radius and suppress movement for reduced-motion preferences. Landing pages enter directly without staged entrance motion. Use matte panels for shortcut content.

The compact mobile navigation centers a 250 × 50 CSS pixel surface with named, icon-only links and at least 44 CSS pixels per touch target. Preserve accessible destination names and `aria-current="page"`. The active indicator may move between destinations after route changes. Reduced motion moves it immediately.

Use `ErpWorkspaceLanding fill` inside a flex-column workspace shell when the landing should occupy the full content area. Keep the shell header and sidebar available. The gradient spans the landing header and fades into the landing canvas. Center the shortcut groups below it in a frame up to 72rem. The mobile layout reserves clearance for the bottom navigation.

The glass workflow layout uses the same full-width header gradient and canvas as the workspace landing. Keep the steps and form in the centered content frame below it.

Keep the Sabalan accent for actions and active navigation. The Sales workspace and its contract handoffs use the complementary burgundy warning palette, including portaled forms. Keep warning semantics and descriptive text. Use `ErpInlineState appearance="complement"` for a restrained draft notice with the standard foreground and the Sabalan accent for the resume action.

Use `ErpPresentationProvider glassMaterial` and `data-erp-material="glass"` for a workspace that opts into translucent cards, fields, and actions. Shared dialogs keep the material across their portal boundary. Fields and buttons retain their semantic tone, visible focus, and disabled state. Use `ErpSelectionTrack` for a group of shared buttons that owns an existing pressed, selected, or checked state. In the glass workspace it animates the selected capsule and refracts the narrow edges during movement while the DOM labels remain above the capsule. It accepts a pointer drag from the selected option and respects reduced motion and reduced transparency.

Use `ErpGlassDropdowns` around new or redesigned workflows so shared selection and calendar overlays use translucent Liquid Glass. Render these overlays in the existing portal so opening them preserves field and form geometry. Keep option text above the optical effect, match the clipped rim to the overlay radius, use an opaque surface for reduced transparency, and preserve the existing focus and selection behavior. The workflow controller owns the prerequisites for jumping between stages.

Start with a single narrow-screen column. Add columns only at the breakpoint where the content needs them. Keep primary actions reachable, allow toolbars and segmented controls to wrap or scroll, avoid viewport-wide fixed dimensions, and verify RTL order rather than mirroring by assumption.

Record headers must allow titles, status badges, and actions to wrap within the card. Bound each flex child to the available width; customer restriction actions use canonical buttons in a wrapping action group. Searchable selections clear through a field-specific empty choice in the list, without a separate cross button. Optional fields retain their meaningful empty choice; required and disabled choices retain their validation. The arrow aligns to the control rather than its label.

Workspace back controls use a tracked browser entry only when its previous route belongs to the same workspace. Direct entry, login history, and cross-workspace history return to the workspace dashboard; a workspace landing page may declare the main dashboard as its parent. Summary cards that navigate use semantic links and open the same authorized population represented by their value. Summary cards that apply filters use semantic buttons; customer restriction counts cover all permitted matching results before pagination, preserve other filters, and open page one. Total-results and current-page counts remain informational.

## Accessibility contract

- Use semantic controls; never put `onClick` on `div`, `span`, or `li`.
- Every control has an accessible name and at least a 44px target.
- Preserve logical tab order, visible focus, Escape behavior, focus containment and restoration for overlays, and pending-action protection.
- Associate errors and hints with their fields and do not communicate status by color alone.
- Respect reduced motion and keep the workflow usable at 390px width and 200% zoom.

## Content and workflow rules

Lead with the decision or state. Use short Persian labels and direct action verbs. Remove headings, helper paragraphs, and guides that merely restate visible UI. Guidance is justified only when it prevents a likely mistake, explains an unusual state, communicates permission or audit consequences, or enables recovery.

UX may combine redundant steps, improve defaults, and focus a workflow. It must not change business rules, permissions, calculations, row or graph identity, persisted meaning, recovery, or audit history without a separate domain decision.

## Domain composition examples

- Guard composes generic workspace, status, list, field, and sheet interfaces around attendance and security domain behavior.
- Product Selection composes catalog, cart, product-row, service-row, and focused configuration modules while stable row identity and pricing remain in its controller and domain package.
- A future logistics workflow should compose the same generic interfaces around loading-specific state; it must not add logistics concepts to `@/components/erp`.

Generated PDFs, Excel exports, emails, and print templates are outside this interactive system and require a separate document-design effort.

## Actionable notices

Use `ErpInlineState` with a concrete reason in `title` and a short corrective step in `guidance`. Use `destination={{ id, label }}` for a visible local section. Use an existing authorized `action` to open a tab, record or dialog. Keep record identity and permission checks at the call site. A review button must never silently submit, clear a draft or retry a write. Use `guidance={false}` for informational notices that already explain themselves.

Without an explicit destination, a form error can focus its first visible invalid control. If no target is known, the user can read follow-up steps locally. Never construct navigation from message text or send error details automatically.

## Routine changes

Use only shared controls and semantic tokens. Avoid raw semantic palette classes, legacy glass styles, native feature controls, clickable non-interactive elements and local copies of canonical components. Preserve permissions, calculations, persisted meaning, recovery and audit history. Remove guidance only when it does not prevent a likely mistake.

Review the affected interaction and run `npm run design-system:check`. Keep the [narrow exception process](README.md) and never regenerate a baseline to silence violations. A routine edit does not certify a full migration.

## Requested QA

When requested, select the relevant behavioral checks, `npm run test:design-system-foundation`, `npm run test:design-system-adoption` or `npm run test:design-system:e2e`. For browser work follow the [local environment rules](../development/local.md) and verify the existing project. Do not start a parallel stack. The frontend build belongs to packaging or a specific build request. Record acceptance evidence only for checks actually run.
