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
integer st_dev of the read-only mapped QA checkpoint view. End validity
within both the physical observation and freeze windows.

Run the staged held_ui_refreeze.py using python3 -IB in the same private
Engine namespaces with only the independently reviewed new pin. Preserve
the output and both reviews. This command grants no initialization,
production change, replay, recovery or release authority. The coordinator
must approve the exact replacement launch independently under the same lock.
