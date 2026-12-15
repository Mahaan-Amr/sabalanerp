---
status: accepted
---

# Confirm the exact debts reopened by a customer receipt cancellation

Under ADR-0128, an authorized accountant confirms the receipt, its effective amount and every active allocation line before cancellation. An unchanged amount can conceal a new distribution across debts, so any mismatch requires fresh review. Reopen the original items and post one linked offset atomically, keeping both vouchers discoverable from the customer account.

A cash refund blocks cancellation until resolved. A pending allocation reservation also blocks a new cancellation. Grouped allocation authority grants no cancellation rights. Practice uses isolated synthetic data with no operational writes or external notifications. This decision grants no release admission.
