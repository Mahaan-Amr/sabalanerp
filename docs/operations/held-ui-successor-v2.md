# 64cb successor V2 after the Windows identity refusal

This is an offline operator handoff. No command, issuance, deletion,
startup or retry is authorized by this document. Keep [the original
procedure](held-ui-successor.md), its scripts and every original receipt
unchanged. Retain all of its gates, role separation, reservations,
absolute paths, storage preflights and independent reviews. Use only
the new V2 entries below for this incident. Never rerun V1.

The Windows V1 comparison used the WSL inode as an NTFS index. The
coordinator observed refusal before hashing, intent or change. Independent
observations found the exact original path and size, a matching sample
and no original intent or result. Both holders, the 26 records and
the vault chain must remain intact. Independently validate the prior
failure. The precursor observation with pin
`691e2defa6f1df965906a0fc5a0941284c702b63df17f5c7cd5369a077a987fe`
cannot serve as a fresh live challenge or authorization.

## Inputs and pins

S, IN and CLAIM retain their original definitions. Keep V1 permit.json
in both IN and CLAIM. Keep the original Windows authorization bytes at
IN/windows-v1.json. Stage both new Python files directly under S as
LF root 0400 single-link files on the original QA root. Preserve the
V1 helper and transfer bytes. Use clean PowerShell 7.4+ with exact LF
copies of both V2 PowerShell files and the pinned original physical
and allocator scripts. Independently validate all operator pins first.

| Item | SHA-256 |
|---|---|
| [held_ui_successor_v2.py](../../deploy/scripts/held_ui_successor_v2.py) | 4c01274898529dc205b9e7e02116ba7bf6fda3ee9cd27cb8a6f031c513e8ac88 |
| [held_ui_correlation.py](../../deploy/scripts/held_ui_correlation.py), probe | b70cf24c007b23a5c92f8cd8296689aa3036bc0e83fd5a5cf00e5750e0e1edfb |
| [held-ui-reclaim-v2.ps1](../../deploy/scripts/held-ui-reclaim-v2.ps1), windows | 435f1f84d11c20a130ac7adc556443ac637ddec9fd03cc5885e65e701ee727b9 |
| [held-ui-reserve-v2.ps1](../../deploy/scripts/held-ui-reserve-v2.ps1) | c3a1c62a35bd86bce236030c2b9604b5b1e8fdde9e7f644bc113cbd7b272b9d2 |
| legacyPermit | f46324c0fea05c2e815c17057c36db5f6044d95da35e26ecaa318c3a40c12953 |
| legacyWindows | 7e0ec6f8439495440542db49357f32dc1663cbae8c652a1805e33aad33ac9399 |

Use exactly this identity object. Identifiers are decimal strings.
Each OS identity is observed separately. No offset or inferred ID is
accepted. The first 65536 bytes are a sample. Both full-file hashes are
required as well.

```json
{
  "ntfsVolume": "158262914271363137",
  "ntfsParent": "5910974510957159",
  "ntfsFile": "4503599627403880",
  "wslDevice": "158",
  "wslParent": "5910974510957161",
  "wslFile": "4503599627403882",
  "rawBytes": 11811160064,
  "sample": "c7385a9476a947cba8b7483b72ff6845aef1aebfa51c97b3b19f3b32ad45dbe2",
  "rawSha256": "23d9dd9970c9e947eec8fb981b5ca457e72ee1f6f9bdafd77baf723018a71e2b"
}
```

## New reviews

Use fresh independent pins for each of the following inputs. The V1
common grant fields remain mandatory, including the original accepted
custody and reservation, correct operatorSha256 for each entry, fresh
nonce, deadlines, negative release flags and reference-aware capacity.
For **both Linux grants and the Windows reclaim grant** add legacyPermit,
legacyWindows, identity, probe, recoveryReviewSha256 and four booleans
set true named priorRefusedBeforeIntent, jointIdentityRequired,
offsiteReverified and noPriorResult. The last flag concerns V1.

1. Independently rehash the remote ciphertext, verify recoverability,
   DPAPI and the protected durable key, and validate the original complete
   authenticated decrypted readback against its matching vault chain.
   Preserve IN/recovery-v2.json with format held-ui-recovery-review/v2,
   observedAt (new verification time in Unix ms), custody, rawSha256,
   archiveSha256, readback and keyPin as previously pinned. Include
   independentReview, remoteDigestVerified, dpapiVerified,
   durableKeyVerified and authenticatedReadbackVerified true and
   releaseAdmission false. Include independent evidence references for
   audit. Its exact pin is recoveryReviewSha256. The underlying readback
   time stays unchanged. Complete the last Windows challenge within
   900000 ms of observedAt. Do not refresh dates on older evidence.
2. IN/permit-v2.json uses format held-ui-successor/v2 and action
   REVIEW_64CB_V2_JOINT_ONLY. Set readbackVerifiedAt to observedAt above.
   Keep the source-only and no-engine boundaries. On separate approval,
   run the new Linux entry in the original default namespaces with cwd S,
   Python -IB, permit and that input pin. The guard checks the original
   Windows refusal chain, absence of both versions' claims, live owners,
   volume, identity and full raw SHA-256. Preserve CLAIM/permit-v2.json
   and independently verify its new output pin. It cannot change the disk.
3. The separate Windows authorization uses held-ui-windows-reclaim/v2,
   action RECLAIM_64CB_V2_JOINT_ONLY and the new permit output pin.
   Use the original private Windows parameters with -LegacyAuthorization
   pointing to the untouched failed Windows grant and -Action
   reclaim-64cb-v2-joint-proof. No input path can select the backing.
   The owner must independently authorize the disposition. No other step
   here can perform it. A failure at any point requires incident review.

## Live proof before intent

The Windows entry holds the exact parent handle and checks
[volume and FILE_ID_INFO](https://learn.microsoft.com/en-us/windows/win32/api/winbase/ns-winbase-file_id_info)
plus the NTFS file index, link count, size and private permissions. A
fresh 32-byte challenge binds five WSL answers to the new permit pin.
The helper is verified before every invocation. It checks custody, locks,
original history, fresh evidence, absence of claims and loop mappings,
and no running Engine. Each denial must be errno 13 at the exact
unbuffered read-only open. Other errors and unexpected access fail closed.

| Phase | Windows state | Required WSL observation |
|---|---|---|
| before | Parent held | Original fstat identity and sample |
| denied | Read-only handle with exclusive sharing | EACCES |
| after | First handle closed | Identical fstat identity and sample |
| final | Exclusive final handle before hashing | EACCES |
| sealed | Same handle after whole-file SHA-256 | EACCES |

Only after the last answer may the new intent be sealed. Disposal uses
only that exact final handle. Keep reclaim-64cb-v2-intent.json and
reclaim-64cb-v2-result.json. The joint pin is SHA-256 over the five
ASCII phase|challenge|permit|answer rows in table order separated by LF
without final LF. The answer is either the sample hash or 13. The full
readback, fresh review and NTFS checks remain independent requirements.

## Subsequent separate boundaries

The Windows reservation now uses held-ui-reservation/v2 and action
ALLOCATE_ONE_EMPTY_UI_V2. Add joint from the independently reviewed
result. It checks the V2 intent and result and refuses prior V1 claims.
Keep ui-reservation-v2-intent.json and ui-reservation-v2-result.json.
Copy both V2 intent files under their own lowercase hash plus .json to
IN. Keep exact V2 grants and results as in the original procedure.

IN/start-v2.json uses held-ui-successor/v2 and START_ONE_EMPTY_UI_V2.
Add joint and the V2 common fields, reference only the new decisions
and results and supply the new permit output pin. The V2 start entry
recomputes the joint proof, checks the original and new chains and
passes the inherited generation descriptor to the exact previously
pinned boot routine. It never invokes the V1 permit or start entry.
Keep the original single CLAIM/start.json interlock. Independent
post-provisioning freeze, FD9, migration and later API gates still apply.
