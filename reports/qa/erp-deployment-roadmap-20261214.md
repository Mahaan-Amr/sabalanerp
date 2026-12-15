# ERP deployment rehearsal, December 14, 2026

The native Linux QA host ran the protected deployment controller against synthetic ERP data. Checkpoints and retired Inquiry archives went to its dedicated directory on the independent backup host. Release commits and artifact manifests were published to private QA origins. Production rollout remains a separate operator action.

## Protected ERP-only release

The ordinary external build produced a 628,940,800-byte backend archive and a 272,240,640-byte frontend archive from commit `44c338130117ecc62cb4a28c01e104037a605592`. The two-host storage check passed before the build. The qualified manifest SHA-256 was `d333f3713fd80b6f6a66a6d8bd19c5e6baccb76df34ff3c74d42e89421574b2c`. Both release attempts used these same bytes.

| Native operation | Observed result |
| --- | --- |
| `deploy-20261214T133327Z-dabb34e271dc090b-release` | With the deliberate QA health fault configured, the candidate backend started, became unhealthy, and triggered automatic rollback after migration. All 16 rollback gates passed. Both original HTTPS origins returned 200. |
| `deploy-20261214T174019Z-9b7938a2a5a5a97f-release` | The ordinary SSH update rechecked both hosts, transferred the archives, applied 13 migrations to the restored database and passed all 19 release gates. The journal reached `COMPLETED` with zero active deployments. ERP returned 200 and standalone Inquiry returned 410. |

Contract 100001 was created through the ERP before either attempt. After rollback and again after the successful update, authenticated reads through the ERP returned the original amount of 23,071,875 toman and the same complete product graph. The graph's canonical JSON SHA-256 was `57c30afd40161f88cc05d58a2ab745919d2bc8d2e18bb80d67059de5ef03efd2`.

The fault probe expected exit 51. The observer filtered on the OCI config digest while the QA Engine selected the OCI index. The raw exit code is unconfirmed. The protected controller independently recorded the actual unhealthy backend, the automatic rollback, and the reopening.

### Independent recovery evidence

| SHA-256 | Fault and rollback | Successful update |
| --- | --- | --- |
| Encrypted checkpoint | `807f5b0c75ed4d4bd2c1e6a46635d561dacc5ef11509903f7328587c4d999696` | `c3dd7e6bebabb2840138b2ce323d2f1a595c68778a7f0e6726314069b7196d64` |
| Encrypted standalone Inquiry archive | `be3f48bca92168ac8094c0cb3dabdc3619b135247dc031dad47203615fee08a4` | `ac5270d82a27820903bef3c774acf43d84cc8907140f19ab94d9c30512d6328e` |
| Terminal verification report | `d57e30e276d2c55075955993484d6edf6f81d7df68d27a5e0356c1bbe610aefb` | `14b0d201d542804335acdc139c0b01776e162c5335ff246740400f84d3b0e2dd` |

The independent SFTP account supplied checkpoint and Inquiry archive evidence. The successful update's terminal journal SHA-256 is `8ef63dd3ad41f5f1dd2ff291affe2a62fa7ff257d9899e4f8d771c3df10ac231`. The gate report SHA-256 is `d93a91f0012c654759261fcfb8dcf81fc3b8b1e6772567a8e93b09d80424a135`.

## Reconciliation with current upstream

After that run, both remote `main` and `ferpheri` pointed at `0861cf2f73ace4f061bec0647ada3e8c8a40c971`. Seven commits had arrived, including the historical buyer confirmation migration. The local ERP-only candidate `de376718d91ae5c6931d99bc621569aaa8cf39a8` incorporates them. It preserves the first 105 protected migration identities and verifies the new schema and its restricted read permission. Checkpoint recovery also preserves the two existing column-level UPDATE grants on `sales_team_goals`. The bulk historical confirmation operation remains opt-in.

The reconciled source passed 16 focused tests, three PostgreSQL recovery integration cases, backend and frontend typechecks, and the repository architecture and design-system checks. On the existing local PostgreSQL service, isolated databases verified legacy NULL values, both check constraints, foreign-key actions, runtime read access, denied writes, and data and privilege readback after restore. The test-owned databases and roles were removed. The 19-gate native ERP-only release above identifies its original SHA so operators can distinguish the evidence for each revision.

## Native deployment with the reconciled source

The combined Blue candidate `fa20504ad5f8f41475118cf56ab475471ce67433` used manifest `b2eb0314ed07db4a8acc9b141bbda05293515b26f207b0ca65f9bcf1404fe6cd`. The ordinary protected update `deploy-20261214T193641Z-ebcf57375127ec8d-release` applied both new migrations and passed all 19 gates. The independent checkpoint digest was `5008adf3e6612106b6a2239dae45cbb7d58d775723a863d9cf6d20db0a7352b8`. The ERP and the retired Inquiry origin returned 200 and 410 respectively, and the original contract and product graph survived.

| Blue operation | Native QA observation |
| --- | --- |
| Initial edge adoption, `deploy-20261214T195138Z-ec11b2b961ea9e91-release` | Both origins served maintenance responses during the protected change. All 19 gates passed, and the edge served Blue from generation 1. An earlier invocation had timed out before maintenance. The successful SSH invocation closed stdin and used no terminal. |
| Protected fallback, `deploy-20261214T200249Z-4200a5864db3157c-release` | After maintenance, the ordinary Nginx route served the ERP directly. The controller recorded the edge detach. |
| Edge re-adoption, `deploy-20261214T200840Z-fb7abcae9d092a2c-release` | The controller archived the detached epoch, created a fresh generation 1 and passed all 19 gates. The contract and product graph matched their original values. The combined fallback and re-adoption receipt SHA-256 was `09cfec1f63517e36fb57dc81efc89579837a5d77bcb6c2d88c0ea4f65b884c76`. |

The external builder then produced frontend-only change `dfb714c86c2770b2dddc4c1a9f6e52b8a8faa8f8` with qualified manifest `ae595b59d793156c80e29ee7bca6721685e6eac0d150a22d6435c8e6fe36a81c`. The preview controller imported the Green frontend but rejected a stopped, retained legacy Inquiry container during its project census. It stopped before candidate startup and traffic publication. Blue continued to serve. These operations establish protected fallback and edge re-adoption. Online Green promotion and rollback require separate evidence.

The correction in `647c3d2651a7111e0d834b3458f22e5a60cac338` passed a read-only replay on the native project with the five running services, the original exited Inquiry container, the real bridge membership and the rendered Nginx ingress. All 14 Linux routing-store and retained-container cases passed. The first run exceeded the inventory test's 120-second limit on the local VHD. The full rerun on tmpfs used the same test and limit and finished in 26 seconds (receipt `0f5f14c4130a8560502d4a1b23376334bf1f3e6e54cd02296868fcd449884a25`). A second Linux suite passed 37 capacity, cleanup, artifact and cutover checks. It skipped the opt-in PostgreSQL witness.

The corrected external build produced manifest `03409e99658c2a4e393726cfcbe1a8f4b1ab9924e2035c9b45d1d71fca9fbacb` in 472 seconds for the backend and 403 seconds for the frontend, including archive verification. The two archives totalled 901,304,320 bytes. The protected SSH update `deploy-20261214T204939Z-302d91fc40da9542-release` passed 19 gates, restored direct ingress, kept the original Inquiry container stopped and independently verified checkpoint `1491315499931b77373992d9948b430f7a388336b408c8e37be1dbfcb04357f9`. During this update the QA VHD grew by 1,442,840,576 bytes on the Windows host. Its allocation and application data are specific to this fixture.

The loopback observer first saw both origins return 503 at 20:51:19 UTC and saw the ERP return 200 and Inquiry return 410 again at 20:55:47 UTC. The interval was 4 minutes 28 seconds. Before maintenance, 45 ERP probes produced curl status `000` while Inquiry returned 410. One paired sample produced `000` on both origins during maintenance. The observer used a three-second deadline and discarded stderr. These samples lack an HTTP response code and do not identify the cause. The fixture's timing cannot establish a production outage duration.

Blue re-adoption `deploy-20261214T205822Z-4afbf42bde88aaaf-release` passed 19 gates. The independent checkpoint digest was `e9c26582881d6e0cae1677743f94d727eb96bb32c47d11d2bc6a9303e69b9e92`. The stock operator archived the detached epoch, and the new generation-one publication digest was `a28841c9932ade46c7b5005770c4ffcd7b47db2ebbe6edd163b79c2685ff5d17`. The earlier contract and product graph were verified again through TLS.

The next actual candidate, `e5da2793144ba903d9ac8d57a18258da3999dc88`, was a single-file frontend child of Blue. Its qualified manifest was `f353aaff0f440c03504a8694ea1c27ec86e21e1921cb3e011e6f1c522fed9f6b`. Native preview imported the exact frontend, passed the retained-Inquiry check, and started a healthy private Green with a 768 MiB memory limit. Its final comparison rejected the running backend before publication. Sixteen inspections showed ten orders of the same mount set and one stable backend incarnation. A subsequent read-only diagnostic using the corrected comparator from `d2625edc91fbf71a55000558c3842e274de3940b` passed against that fixture. Blue's durable head and six running process identities remained the same. The diagnostic used mixed revisions and supplies no release qualification.

## Unpublished private frontends

The failed preview left a healthy private frontend that had never served traffic. The operator recorded its identity, verified it was absent from the active publication and both archived epochs, and removed only that test container after a graceful stop. Its image and archive remained available. Authenticated readback confirmed the same contract, the same product graph, no additional notice or delivery attempt and the original Blue head.

Commit `022d17533411c1941102df1bb19d73612a8d9e8f` records ownership before creating a preview carrier so the controller can recover an interrupted attempt on retry or protected fallback. The prior fixture's manual teardown predates this protocol. In the new frozen source, 128 Linux tests passed across the deployment-storage and preview suites. The opt-in database witness was skipped in that invocation. All ten Python archive and dispatch tests passed. The two Linux suite receipts have SHA-256 `1f7e5a64f96b6ffb3646a5f1868226766f2db3745a3b4c22d144d31cab1db430` and `c058c03538345414c7e6b51271091efd1f33eec2cdd440672814649a30a739d9`. Separate tests exercised both copied backup-host packs through their forecast and plan entry points under a real Linux lock with an empty Docker census.

### Corrected Blue build and QA host capacity

The external build of `022d17533411c1941102df1bb19d73612a8d9e8f` completed after moving the build worker to a native C-backed WSL VHD. The first worker had a corrupt compressed PostgreSQL layer. The replacement verified all 11 pinned PostgreSQL layers and exercised the recovery binary before building. The release manifest SHA-256 is `801d1e8e09a17e1c0e4accf84ad86ee86a7573254c9bea0e6948ebccaae6c202`. Independent Linux readback verified all 61 compressed layers and their uncompressed identities. Windows readback verified the lengths and SHA-256 of both archives.

| Archive | Bytes | SHA-256 |
| --- | ---: | --- |
| Backend | 628,981,760 | `5ffbb2ba8c9f15bc9c1f3d7928303eb4116b1e0d0b95586d12994621edc90631` |
| Frontend | 272,302,080 | `cd820201048d9b8e123bd268d1c00d5d7bbe3a66543c2a3a8748f0b5462be76d` |

The two archives occupy 901,283,840 bytes on C. The native QA Engine had five of the backend's 48 layers and four of the frontend's 13 layers with their exact committed parents. Installing the pair on D was estimated to add 772,936,699 bytes of compressed data and 2,350,978,560 bytes of unpacked layers. Including a filesystem allocation allowance and temporary ingest space raised the model to 3,720,987,739 bytes before checkpoint or VHD overhead. Windows reported 2,578,698,240 bytes free on D, leaving 431,214,592 bytes above the 2 GiB floor. The operator held the QA transfer before it wrote either archive. These figures describe the Windows-hosted rehearsal. Production requires its own live two-host measurement.

The Linux and Windows readback receipt digests are `e4fb6c4009f2b2c6d0b1ee6d26ccd8f52b986dc36861d7cd95d0237a6c5027d1` and `6e0e370d6802c76c47d975a3b2664cadbbe032b4b1970c5feece0bbbb9b06c3a`. The two-role physical capacity model digest is `86df3224a97ad48e4b65051129963cc6f8db19e21e72f4aaf98ffb494d3a1bd9`.

The serving QA database and recovery trees put the separate checkpoint rollback peak at 2,121,408,308 bytes, including the stock 1 GiB reserve. Allowing 1,047,666,484 bytes of rollback work after image installation and maintaining 2 GiB free on the underlying Windows drive brings the estimated D requirement to 6,916,137,871 bytes (6.44 GiB), before additional VHD overhead. The resulting shortfall was 4.04 GiB. The checkpoint capacity receipt digest is `4b30c408ef97ad7aec221fac945040ebfa90ac47fe4afcb05ad6d70a3bd4f360`.

## Earlier probe incident

During an earlier QA probe, argument splitting across Windows and Linux caused unintended external DNS lookups and credential-free GET requests. The observed responses were redirects. The requests carried no cookies, credentials or body. The recorded evidence does not establish ownership of every destination. The sessions were stopped and subsequent business probes used fixed Linux arguments and loopback TLS. The redacted incident receipt SHA-256 is `c254ac40d4bab9abd2e0f50d1d993f0cd87880731a771ce652b46970880a9bbe`.
