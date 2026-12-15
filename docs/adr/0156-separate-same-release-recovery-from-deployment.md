# Separate same-release recovery from deployment

An ordinary interruption can leave an unresolved ownership claim even after the host has stopped all work. Automatic recovery may resume the exact same release only with independent evidence that the prior processes and database work are gone, exclusive ownership is established, and no deployment, maintenance or restore is pending. Preserve the original claim and record interruption separately from graceful completion.

Hold uncertain external deliveries for reconciliation and alert the operator. Public traffic may resume only when those holds are effective and the complete serving release passes its checks. Missing evidence, failed isolation or an active protected operation keeps traffic closed and raises an alert.

This decision establishes the recovery requirements. It grants no runtime admission by itself. [ADR-0039](0039-require-verified-zero-data-loss-deployments.md) continues to govern deployment and rollback.
