# Allow company management to start driver OTP directly

This amends the biometric prerequisite in [ADR-0145](0145-issue-exit-authorization-on-accounting-driver-otp.md). In an Accounting biometric session for an internal or external driver, the opening account may start fallback immediately if it is an active ADMIN or holds effective COMPANY_MANAGER authority. A generic MANAGER role or workspace administration alone does not qualify. Other operators still need a qualifying sensor error or two consecutive valid non-matches.

The server checks authority during the transition and records it in FALLBACK_STARTED without creating biometric failure evidence. Existing dispatch access, active enrollment, OTP verification, alerts, waybill checks and physical exit controls remain in force. Starting fallback alone issues no exit authorization.
