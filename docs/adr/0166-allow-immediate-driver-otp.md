# Allow immediate driver OTP in Accounting dispatch

The authorized account that opened an active internal or external driver confirmation session can choose OTP before any fingerprint scan or after any unsuccessful attempt. This replaces the failure prerequisite in [ADR-0145](0145-issue-exit-authorization-on-accounting-driver-otp.md) and the management-only exception in [ADR-0161](0161-allow-company-management-driver-otp.md).

This lets operators choose SMS even when a scanner works. Keep the actor, applicable management authority and actual attempt evidence in the audit history. A direct choice records no biometric failure. Active enrollment, driver eligibility and waybill checks still apply. Only successful OTP verification issues the permit on this path. Guard records physical exit separately.
