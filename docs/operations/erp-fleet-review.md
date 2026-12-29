# Offline review of an ERP release

Use the repository root and full 40-character commit IDs from the reviewed
publication inventory. Include the current browser, its API, the original
standalone worker, every other retained API and the proposed candidate.
An empty retainedApis list means the operator has accounted for every
retained build and found no other API source. This tool cannot discover
omissions, verify installed bytes or inspect a database.

The following PowerShell example checks the historical notification-only
candidate against the original standalone source. It reads local Git objects.

~~~powershell
$blue = git rev-parse f0957f63
$green = git rev-parse e18dd457
$inventory = @{browser=$blue; api=$blue; worker=$blue; candidate=$green; retainedApis=@()} | ConvertTo-Json -Compress
node deploy/scripts/erp-fleet-review.mjs . $inventory
~~~

Use the top-level route and blockers. The source property is a narrower
comparison and cannot override a fleet mismatch. A successful process exit
means the report was generated. A missing or failed report blocks review.
The only positive result is private-qualification-only. It grants no
production admission. In particular, changing the schema still requires
protected Maintenance even when [schema review](erp-schema-compatibility.md)
recognizes one nullable addition. Split API and worker versions with different
backend trees require a separate compatibility review. A rollback restores
the preceding API and browser while retaining the worker and current writes,
files and external effects. Never replay an ambiguous command.

## Return evidence

Before publishing an ERP promotion or retiring an unrelated build, the
routing store reserves one publication and enough history bytes for the
immediate return. The bound covers journal limits only. Independent capacity,
checkpoint and recovery checks on both hosts remain mandatory.

New enrollment requires the final Blue publication digest after the worker
observation interval. Paired API observations must also match the worker
claim throughout. Earlier incomplete records remain historical evidence.
Never fill missing fields from a different run. Follow the
[native operator procedure](native-erp-operator.md) for all live prerequisites.

Run the offline JavaScript checks from the root with Node and Git available.

~~~sh
node --test tests/deployment-storage/erp-fleet-review.test.mjs tests/deployment-storage/erp-schema-compatibility.test.mjs tests/deployment-storage/erp-data-qualification.test.mjs tests/deployment-storage/erp-rollback-reserve.test.mjs tests/deployment-storage/erp-edge-native-qualification.test.mjs
~~~
