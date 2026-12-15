# 0158 Allow authorized users to perform customer finance operations directly

Accepted 2026-12-15

## Context

A treasury user could post a receipt and then be unable to cancel it because the release lacked separate activation for cancellation. Grouped allocations also depended on activation at database commit.

## Decision

Use existing accounting and treasury permissions for customer receipts, corrections, cancellations, instrument resolution, cheques, refunds, allocations and opening attribution. Remove per-release admission from the workspace and command paths. Keep the existing checks for ownership, periods, evidence, confirmed amounts, transaction boundaries and duplicate commands.

The deferred grouped allocation trigger checks the committed intent, actor, plan hash, confirmation and child count. The companion trigger still validates the individual lines. An independent credit requires a confirmed plan even when it is the only source.

## Consequences

The application and migration must ship together. Legacy release records remain for historical and recovery checks. Their state no longer switches off customer operations. This decision changes no user grants, deployment procedures or existing financial entries. Correcting a posted receipt requires a separate authorized reversal.
