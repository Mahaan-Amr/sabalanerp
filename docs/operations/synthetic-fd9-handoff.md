# One-shot isolated Maintenance handoff

The pins below describe the original f5d8405e launch. Preserve them in its
existing evidence. For the interrupted UI generation follow the
[separate pre-lease procedure](synthetic-prelease-recovery.md). Never repeat
the original launch on that generation.

This host-only derivative consumes an empty, authorized synthetic generation.
Keep the application on frozen Blue f0957f6366df809c5e1ef52571d3385f98a383c9.
The private control image was built from ff3f768a0d8649584eba98e3a086e6a3eb6f1474.
Do not build the operator as an image. Keep the private operator checkout
separate, root-owned, clean and independently verified, with the original Git
blob bytes on Linux and Windows. No production, switching or publication authority.

## Pinned inputs

| Object | SHA-256 |
| --- | --- |
| Seven initializer files from ae800605 | 68128f04a74b2acc12a9678bd515084b25d1bf6b7f552727a1e687afa48a5d65 |
| Eleven Maintenance files | 8df20183247be6f92ba4aef136dca5b243cb8aaf3e4a7b3581bfe176539ae060 |
| synthetic-handoff.mjs | 870842f127a225beae41aec512ce7b7e6d00713fc7565d6b6a02b0a185ad9f15 |
| synthetic-physical.ps1 | c385138b79bb61ef66a524a8775db2b56ce0f116cbbd7b5c29ab02bc902e21d2 |
| erp-edge-qa-physical.ps1 | 473eef52899b358b5c5cc7b873c768eea5a9e2ced4d9ab205466de326b66f79a |

Use the original QA plan and its selector variables from the
[private controller contract](frozen-blue-synthetic-lineage.md). The protected
parent owns the existing deployment.lock on FD9 throughout preparation,
initialization, all waits, stages, handoff and any failure investigation.
Inherit its open file description. Never reopen the lock between calls.
Keep a private bidirectional channel open for the entire invocation.
Use the isolated namespace, a fixed native PATH and no injected Node or Python
options. Verify all pins out of band before starting. Use the same LF bytes
on Windows, including both PowerShell files. Keep each run's files private.

Use ae800605 inputs and prepare on the empty generation, with a fresh Windows
observation, the real paired Green manifest and the seven-file initializer pin.
Use the emitted reviewFile and reviewSha256 below. Only the operator's prepare
is needed here. The launcher owns initialize and all subsequent stage reviews.
Keep every input under /srv/sabalanerp-qa/ as a root-owned 0400 single-link
file. Supply the original last COPY layer blob, gzip or raw tar, and SHA-256
of those exact bytes. Its uncompressed SHA-256 must equal the last installed
RootFS diffID. Do not repack the tar. Missing original bytes block initialization.

Prepare a private launch JSON with the live paths and digests substituted.

```json
{
  "format":"sabalan-synthetic-handoff/v1",
  "target":"ff3f768a0d8649584eba98e3a086e6a3eb6f1474",
  "image":"sha256:969583fe9b44fa9fa92fad6ac9ea7fff965b207bf85884f1b92011110f1655c7",
  "controlInput":{"file":"<original build stdout>","sha256":"47b9c040fca95d2d347149083b12037be9edf71ae3611fad8f38d440168ef0e9"},
  "layer":{"file":"<original COPY layer>","sha256":"<layer file hash>"},
  "initialReviewFile":"<reviewFile>",
  "initialPin":"<reviewSha256>",
  "operatorSha256":"8df20183247be6f92ba4aef136dca5b243cb8aaf3e4a7b3581bfe176539ae060",
  "launcherSha256":"870842f127a225beae41aec512ce7b7e6d00713fc7565d6b6a02b0a185ad9f15",
  "windowsSha256":"c385138b79bb61ef66a524a8775db2b56ce0f116cbbd7b5c29ab02bc902e21d2"
}
```

## Protocol

From /opt/sabalanerp under the existing FD9 owner, invoke once.

```sh
node "$OPERATOR/deploy/scripts/synthetic-handoff.mjs" "$LAUNCH_FILE" "$LAUNCH_SHA256"
```

The launcher checks the empty generation, control image and all ten installed
files, network, socket, mounted inputs, Python imports, rendered services,
backup compatibility, two retained pairs and both storage gates before the
one-shot claim. Initialize rechecks its own prerequisites before the first
migration. The five packages cover four captures and the independent Inquiry
archive. The C and D reserves are 4 and 3 GiB respectively, plus the measured
host peak on D. The 316928-byte raw layer is reserved separately. The ten
files total 305695 bytes. Engine Size may describe compressed storage.

Read stdout as JSON lines. Each input wait is limited to 15 minutes. Keep
the clocks synchronized. Do not queue or precompute responses.

1. For each physical request, pass the complete line as a string to the
   independent Windows operator. Run the pinned helper on that machine.
   Supply BackingFile only for the already mounted private loop device.

   ```powershell
   & "$Scripts\synthetic-physical.ps1" -Challenge $Line -BackingFile $BackingFile
   ```

   Relay its sole response line unchanged on stdin. The channel must provide
   authenticated custody. The nonce binds a response to the request and does
   not authenticate Windows. Preserve all original bytes and independent hashes.
2. On each review event inspect the sealed reviewFile, capacity evidence,
   operation, identity and reviewPin independently. Return a single JSON line
   with exactly stage and reviewPin matching the reviewed file. No other input
   is accepted. A stale physical observation stops execution.
3. Expect current 548, accounting 555, then reader 556. Each seal requires
   readback of the ledger and completed operations. The last step also reads
   the frozen Blue plan with zero pending migrations. Retain the complete
   handoff path and digest, verify exit zero and confirm the parent still
   owns FD9 before formally transferring custody. All results retain
   releaseAdmission=false.

On any failure or lost channel, stop. Retain the claim, reports, lock owner,
leases, checkpoints and generation for protected investigation. Never replay
a stage or remove a claim. This tool performs no recovery or routing action.
