# Retire standalone Inquiry and prepare ERP releases off-host

Accepted for the two-release implementation on December 14, 2026.

Production has a fixed 64 GiB disk. A successful cleanup of build cache recovered roughly 19 GiB during the December 13 update. Repeated builds, checkpoint work and recovery of missing local archives later exhausted the same attempt's reserve. Availability for the next update depends on the peak of overlapping allocations on each actual filesystem.

## First release

The independent Inquiry application leaves the serving graph. ERP Purchasing and Partner Sales retain their inquiry workflows. A rollback to a predecessor which served standalone Inquiry still requires its original application images, database, files and ingress. Capture its final SQLite data under the protected release checkpoint, verify the independently held archive and preserve its recovery receipt. Later ERP-only updates use their own package format. Preserve the reader for older complete packages. The scanner-free graph remains the ordinary graph. Older scanner state follows the dependency and incident retention rules.

Publish a qualified backend and frontend from a trusted external builder. Bind their exact bytes, source, ERP browser identity and recovery runtime to the release. Size the transfer before writing either archive and measure the remaining checkpoint and restore reserve again before entering maintenance. Apply reference-aware cleanup under the existing lock. Each disk must accommodate every simultaneous allocation in its most demanding phase, including the first transition's final Inquiry archive. A shortage for the release in hand stops transfer or admission. A forecast shortage after success produces an operator warning and preserves that success.

Keep the serving application and the immediately preceding healthy immutable release for ordinary rollback. Browser support, a recovery point, in-progress operations and incident holds can retain additional objects. Keep the two newest healthy verified data recovery points and validate replacements before retiring an older one. The independent backup host keeps its existing authority and key separation.

Protected checkpoints capture the original column positions bound by legacy v1 migration receipts and the approved database grants, including grants to dormant roles. After a logical restore compacts dropped-column positions, the protected rollback owner verifies the restored catalog against the unchanged receipt and records the verified database identity. An older archive without the original proof cannot supply it retroactively. A database created by an uploaded application recovery requires separate protected admission before future migrations can rely on its restored history.

## Initial online scope pending qualification

The later [ADR-0157 roadmap](0157-make-direct-development-and-release-the-default.md) includes compatible APIs and schema evolution. It grants no expansion of this scope. Follow the [storage policy](../operations/release-storage.md) independently of the one-time Inquiry transition.

The first online scope is a frontend update with the same verified backend, database and single worker owner. An immutable source comparison identifies candidates for private qualification. Switching requires actual capacity for overlap, qualified images, observed slot health, current-data rollback and durable ownership of routing. Existing supported browsers keep their immutable asset and request bindings across both promotion and rollback. Changes to the backend, shared inputs, migration catalog or other unqualified runtime behavior travel through protected maintenance.

Implement and exercise this as a second release after the ERP-only protected baseline is serving. Qualification must cover a write observed after promotion and after code rollback, worker effects and interrupted publication. Preserve the original protected deployment and independent recovery gates. The implementation and evidence for a new runtime determine online admission. [Protected deployment contract](0039-require-verified-zero-data-loss-deployments.md) · [Release admission](0144-make-product-qa-and-periodic-drills-independent-of-release.md)
