# Direct development across checkouts

Use the same workflow on the primary workstation, Mahaan and Ferpheri. See [ADR-0157](../adr/0157-make-direct-development-and-release-the-default.md).

1. Inspect the working tree and fetch the intended remote heads. Keep unrelated work separate. Read only the affected rules and consumers.
2. Implement and review the diff. Check affected interfaces and static constraints. For UI use the [catalog](../design-system/catalog.md), for database code use [connection ownership](../architecture/database-connections.md). Documentation edits need link and consistency checks only.
3. Commit reviewed paths. The shared hook selects checks by staged paths. Product QA is opt-in throughout implementation, commit, push, merge and release preparation. Do not start a stack, rebuild the application, generate QA reports or request a QA choice by default. When asked, run only the agreed checks and report failures or omissions accurately.
4. For a release, follow [handoff](../operations/developer-release-handoff.md). Build the frozen candidate externally and reuse its verified bytes on retry. Actual build failures, incompatible migrations, safety checks, recovery requirements and independent feature activation decisions still apply.

## Receiving the policy on each machine

Git distributes tracked files. Git configuration is local to each clone. On a clean branch fetch with `git fetch origin`, inspect `git status -sb` and compare `git log --oneline --left-right HEAD...origin/main`. Fast-forward with `git merge --ff-only origin/main` when appropriate. For divergent or dirty checkouts use the handoff above, preserving all work. Never reset a colleague's branch.

Root install runs `prepare`. Existing clones should check `git config --get core.hooksPath`. If unset, run `npm run setup:git-hooks`. Reconcile a custom hook path before replacing it. Verify the effective value is `.githooks` and `git rev-parse HEAD` matches the agreed commit (or verify ancestry for an integrated branch). A remote branch update proves availability only. Record each device's own result before reporting it synchronized.
