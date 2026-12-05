---
status: accepted
---

# Preserve source time when compensating attendance terminal clocks

The local comparison test found the terminal approximately 35 seconds behind the ERP clock, so source-to-receipt timestamp differences do not directly establish delivery latency. The user accepted that future operational attendance and duration calculations use an estimated corrected occurrence time only when a clock measurement is within two minutes of the scan and its uncertainty is at most ±15 seconds, while retaining the immutable device timestamp, applied compensation and measurement evidence; otherwise the punch requires Guard review. Already confirmed history must not be silently rewritten after recalibration. These validity limits do not relax the separate sub-five-second display target.

Implementation status, 2026-10-17: the subsequently authorized local implementation persists raw and corrected occurrence times with clock evidence, and uses a valid corrected time for attendance reconciliation. Invalid clock evidence requires review in operational mode. Local integration and browser tests exercise this behavior with isolated synthetic fixtures; the real terminal remains in comparison mode. Production deployment and operational activation are separately authorized actions. This decision does not authorize changing the terminal clock or rewriting confirmed history.

On 2026-12-05, the owner requested automatic reconciliation of punches buffered during an outage. When a valid receipt-time sample establishes that both the raw punch and its estimated time predate the two-minute measurement window, an active terminal's delayed punch can use its original device timestamp. The sample documents the delay and its offset is not applied retroactively. The stored evidence records this time basis. Existing identity, active-period, duplicate, manual reconciliation and movement-order checks still govern whether the punch can apply. A live punch still needs its contemporaneous measurement. Already reviewed or applied punches retain their history.
