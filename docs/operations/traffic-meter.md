# Host traffic meter

Use this read-only advisory for one Linux host and one operator-confirmed external interface. It makes no network calls, installs no services and changes no release gates. Host counters include other workloads. Provider accounting can differ. The provider remains authoritative.

1. Confirm which interface carries all metered traffic and confirm provider directions and units. RX means bytes received by this host and TX means bytes sent by it. Never guess how provider upload/download labels map to these fields. For shared pools, unclear directions, multiple links or an uncertain reset window, treat the estimate as unknown and defer optional heavy transfers.
2. On the host, capture a baseline in a private directory. Replace ens3 with the verified link. Use unique filenames for each observation.

   ```sh
   umask 077
   python3 deploy/scripts/traffic_meter.py snapshot --interface ens3 > before.json
   ```

3. Record the provider's actual effective reading time with a UTC offset and both remaining balances as nonnegative integer bytes in provider.json. Include the provider billing period start (inclusive) and end (exclusive) with explicit offsets. The entire interval from baseline through comparison must fall within that period. The reading must fall between the two snapshots in the same quota period. A dashboard refresh time alone is insufficient. Example data follows.

   ```json
   {"period_start":"2026-12-01T00:00:00Z","period_end":"2027-01-01T00:00:00Z","observed_at":"2026-12-19T10:00:00Z","rx_remaining_bytes":700000000,"tx_remaining_bytes":300000000}
   ```

4. Capture the current counters immediately before deciding. Compare offline with operator-selected limits. These illustrative values allow a five-minute window, warn at 200 MB and defer at 100 MB in either direction. Budget for planned bytes and a reserve when choosing limits.

   ```sh
   python3 deploy/scripts/traffic_meter.py snapshot --interface ens3 > after.json
   python3 deploy/scripts/traffic_meter.py compare --baseline before.json --current after.json \
     --provider provider.json --max-age-seconds 300 --warn-bytes 200000000 --defer-bytes 100000000
   ```

Each direction reports delta_bytes and estimated_remaining_bytes, subtracting the entire host delta from the provider reading with a floor of zero. This can double-count traffic before the provider reading. Keep the two baseline observations close together. The stricter direction determines overall status.

| Status | Exit | Action |
| --- | --- | --- |
| ok | 0 | Check planned transfer and all normal gates independently. |
| warn | 0 | Review headroom against the provider before proceeding. |
| defer | 1 | Defer optional heavy traffic. |
| unknown or command failure | 2 or other failure | Defer and collect fresh, verified evidence. |

The oldest snapshot must still be within the positive maximum age at comparison. Future, unordered or stale evidence, changed boot ID, interface name or index, and decreasing counters invalidate the estimate. A reset followed by enough traffic to hide the drop can escape detection. Rebaseline after any known interruption. Require a successful capture for each snapshot and check status as well as exit code.

Keep raw evidence private and short-lived. Share only necessary status and rounded deltas. Omit boot IDs, interface names, host addresses, provider credentials and dashboard screenshots from reports.

## Estimate the effect of a proposed transfer

Run the offline plan command with the same evidence and thresholds. Supply upper bounds in bytes for both directions at this host, including retries, verification reads, protocol overhead and concurrent traffic during the planned work. Defer when either bound is unknown. A single archive size alone cannot bound the operation. The following numbers are illustrative.

```sh
python3 deploy/scripts/traffic_meter.py plan --baseline before.json --current after.json \
  --provider provider.json --max-age-seconds 300 --warn-bytes 200000000 --defer-bytes 100000000 \
  --rx-bytes 600000000 --tx-bytes 40000000
```

For each direction, estimated_remaining_bytes is the current estimate and after_plan_bytes is the projected balance floored at zero. Plan evaluates the projected balances. Both warn and defer return 1 for plan. Missing or unreliable evidence returns a failure. Only ok returns 0. No result authorizes a transfer, changes timers, enables unattended retirement or replaces a deployment gate. Repeat with fresh evidence before a separate operation to avoid counting the same allowance twice.

## Check whether the allowance will last until reset

Use pace with a representative interval and a confirmed provider reset time. Keep the provider reading between samples. A short burst during backup verification can overstate sustained demand and an idle sample can understate it. Review multiple intervals and repeat after any unusual workload. Do not extrapolate a single maintenance operation to an entire billing period as normal traffic.

```sh
python3 deploy/scripts/traffic_meter.py pace --baseline before.json --current after.json \
  --provider provider.json --max-age-seconds 300 --warn-bytes 200000000 --defer-bytes 100000000
```

For each direction projected_usage_bytes estimates additional bytes from the last snapshot to period end at the observed mean rate, rounded up. Reaching the warning reserve by reset raises warn even with ample current balance. A current defer remains defer. Both alerts exit 1. Unknown evidence exits 2. Check both the JSON status and the exit code. This offline calculation sends no notification and grants no transfer authority.

## Five-minute host usage collector

The optional Linux units in deploy/systemd/sabalanerp-traffic.service and sabalanerp-traffic.timer run sample every five minutes. They have no dependency on the storage timers and never contact the provider or touch backup storage. A separate operator-approved installation is required. Review a pinned copy of traffic_meter.py at /usr/local/lib/sabalanerp-traffic.py and the two units. Use root-owned files with mode 0644. The service runs under a dynamic user. Keep the host network namespace visible for counters. The only configured socket family is AF_UNIX.

Prepare a root-owned 0600 /etc/sabalanerp-traffic.conf with INTERFACE, RX_ALERT_BYTES and TX_ALERT_BYTES as individual KEY=value lines. Select the verified external interface and positive integer byte thresholds per observed interval for this host. Do not copy billing-period allowances into interval thresholds. There are no defaults. No passwords or provider tokens belong here. Verify the units with systemd-analyze verify and inspect the first two runs and file permissions after approved activation. Never start storage management to test collection.

The private history.json in the service state directory contains the last counter snapshot and at most 288 intervals (about one day at normal cadence). Protect raw state as host evidence. A missed run lengthens the next interval. Read the actual times before attributing a burst. The collector serializes writers and replaces the file atomically. It keeps existing evidence on read failure and refuses to follow a history symlink. After a counter reset or interface or boot change, the new snapshot becomes the baseline and the discontinuity is recorded as a gap.

* baseline and measured return 0. No allowance decision follows from these statuses.
* warn returns 1 when either interval threshold is reached. The unit reports failure so local service monitoring can surface it. The next scheduled sample can run independently.
* gap and unknown return 2. Check collector health, interface identity and missing intervals before relying on usage data.

Check the service journal and monitor stale results as well as failures. No external notifications or transfer blocking are installed. These interval alerts can work without provider data. Use fresh provider evidence for billing-period calculations. Disable only the traffic timer to stop scheduled collection and preserve the private history.

### Optional allowance checks during collection

For the five-minute collector, set SABALAN_TRAFFIC_QUOTA to an absolute, private JSON file path in the environment file, or supply --quota to sample. With neither setting the collector records intervals only. For a service deployment, grant read access only to the collector, for example via a dedicated read-only supplementary group and a root-owned 0640 regular file under a protected directory. Do not place editable policy in the collector's own state directory. Keep the file under 16 KiB and publish replacements atomically.

The object contains these five required fields.

| Field | Source |
| --- | --- |
| baseline | Full snapshot object captured before or at the verified provider observation, on the same host and interface |
| provider | The provider object described above, with both directional balances and the current period |
| max_age_seconds | Positive integer maximum age of the baseline, allowing for sample cadence and jitter |
| warn_bytes | Positive integer warning reserve |
| defer_bytes | Nonnegative integer below warn_bytes |

At each sample the collector evaluates pace from the fixed baseline through the latest counters. It subtracts cumulative usage once from the original provider balances. Never carry the previous estimate forward as a new provider reading. Replace both pieces of evidence together on expiry, after an interruption or when the billing period changes. A detected counter discontinuity invalidates any baseline at or before the gap even after the interval rolls out of history.

The top-level status describes the interval. The nested quota.status describes allowance risk. A quota warning or deferral also returns 1, including on the first sample. Missing, malformed or stale configured evidence returns 2 with quota.status unknown and preserves interval collection. Inspect both fields because an interval spike can coincide with unknown quota. Monitor failures and stale runs separately. The collector does not retrieve provider readings, send messages or authorize a job.

### Linux service qualification

Keep WorkingDirectory set to the service state directory and pass the current directory (.) to sample. On the tested systemd host DynamicUser creates a link under /var/lib to a private directory. Passing the link directly as --state-dir fails the collector's symlink check. Entering it through WorkingDirectory lets the collector verify ownership and mode of the actual directory and retain O_NOFOLLOW. Syntax verification alone misses this failure.

For a local rehearsal on a dedicated Linux QA host, use a unique temporary unit name, state directory and paths for script and configuration. Preserve the service sandbox. Verify two separate starts produce baseline and measured with mode 0600 history. For a synthetic provider fixture, use a private root-owned regular file and a test-only LoadCredential entry. Point SABALAN_TRAFFIC_QUOTA at the credential inside the service. Start once with a remaining balance below the defer threshold and expect exit 1. Replace the fixture with malformed input and expect exit 2 with interval collection intact. Remove the optional quota setting and confirm the next measured interval is recorded. Clear only the temporary unit's state and remove its fixtures. Do not mount production evidence or start any production timers in this test.

## Native ERP release budget

Keep the existing interval timer and low-cost storage watch. Keep automatic
retirement disabled. A new pin needs its own review. Never launch an Engine
diagnostic, retirement or another discretionary payload read on unknown,
warning or deferred quota. No budget result authorizes deletion.

Run from the protected host operator as a detached system service with a
unique operation ID, private durable journal, no SSH pipe, the normal FD9
lock and database lease. The service owns the entire operation through
recovery rearming. On lost acknowledgement inspect that same unit, lease,
journal, head and armed identity before deciding how to resume. Never
launch another switch on transport failure.

Before building, transferring and entering maintenance, capture successful
storage-preflight.sh stdout under that same lock. Keep all three lines
private. Use native-build with a positive measured workspace and installed
reserve on the Docker filesystem, private-erp-transfer with the exact
DEPLOYMENT_STORAGE_TRANSFER_PLAN, then native-backup after installation.
All three use plan mode without reclamation. Installed rollback and
supported carriers already occupy measured space. Check references and
retain them, with no credit for possible deletions. Repeat after any
cleanup. Forecast receipts cannot satisfy this check.

Feed each fresh result directly to this additional check. Check the
producer exit status first and keep the original checkpoint, remote
readback, retention and recovery gates intact.

```sh
printf '%s\n' "$receipts" | python3 -IB "$operations/deploy/scripts/erp_release_budget.py" \
  --readbacks "$new_archive_passes" --retained-read-bytes "$other_inbound_bytes"
```

Charge at least one full readback per new archive, including all planned
verification passes. The checkpoint estimate includes the independent
reserve. Each full read charges production RX and backup TX. Upload charges
production TX and backup RX. Include every retained archive read times its
pass count, plus other inbound payloads, in other_inbound_bytes. Candidate
archive bytes are added automatically during transfer. Reserve additional
headroom for overhead, interval lag, staff and incident traffic. Replan
before each retry. These are payload estimates, never provider billing.

Supply --history with the collector history.json and --quota with the
private policy whenever provider evidence is configured. Use the same
baseline, thresholds, period and time fields as above. In this policy
replace rx_remaining_bytes and tx_remaining_bytes inside provider with
download_remaining_bytes and upload_remaining_bytes. Add a top-level
directions object mapping download and upload to distinct rx and tx values
as confirmed for the production interface by the provider. The updated
collector also accepts this format. Do not assign a direction by guesswork
or apply independent limits to a shared pool.

Exit 2 defers work on missing capacity, invalid configured evidence, a
counter gap since baseline, a sample over six minutes old or exhausted
reserves. Exit 0 still requires inspecting quota.status for warnings. With
no configured policy, mandatory work reports unknown and no balance.
Always pass --optional for discretionary work. It requires quota status ok.
