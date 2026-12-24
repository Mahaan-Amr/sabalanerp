# Renew the preclaim freeze for UI 9a9b

This one generation needs a new review after the read-only SSHFS view
and lock ownership changed before initialization. Keep the original
freeze, launch and review intact. Use the same private host and prerequisites
as [the successor procedure](held-ui-successor-v2.md).

Only after confirming no handoff claim, no prefix, unchanged empty database,
approved mount identity, continuous FD9 and fresh physical and storage
observations, prepare a separate freeze-2.json beside the original. Use
the same format, updated issuedAt, deadline, operatorSha256, launchFile
and launchSha256. Bind previousFreeze to the first freeze digest. Include
lockPid 155881, lockBirth as the string 2872890 and remoteDevice as the
integer st_dev of the dedicated QA checkpoint transport. Add remoteMountId
from the actual shared mount table. Keep the two mapped read-only views
and original mount parked unchanged. The restricted checkpoint account
needs its own writable QA-only SSHFS view for actual protected checkpoints.
The separate stat probe must still use its read-only container bind.
Require the same pinned SSH host key, matching complete contents, the
original remote role, SFTP readback and all protected host storage gates.
Stage the current verifier as held_ui_refreeze_final.py without
overwriting the earlier unexecuted read-only verifier. End validity
within both the physical observation and freeze windows.

Run the staged held_ui_refreeze.py using python3 -IB in the same private
Engine namespaces with only the independently reviewed new pin. Preserve
the output and both reviews. This command grants no initialization,
production change, replay, recovery or release authority. The coordinator
must approve the exact replacement launch independently under the same lock.

Require two distinct private synthetic business login files, each matching its own review. The original initializer separately verifies separation from both database credentials.
