# ERP frontend cutover

Begin with a completed ERP-only protected release. Keep its exact backend and PostgreSQL running. A frontend-only candidate must descend from that serving source, with changes limited to the approved frontend paths. Keep the candidate Git commit available on the host without changing the serving checkout. Prepare the qualified application bundle through the external builder.

## Native qualification

Run the business-data witness against the existing local project. The runner creates and removes an isolated database, invokes the actual cancellation service, and verifies that the Green contract and one SMS effect survive code rollback. Keep its TAP report and SHA-256 through the existing private handoff. This witness uses test frontend sockets and does not qualify the native candidate by itself.

```sh
node tests/deployment-storage/run-local-cutover-witness.mjs > witness.tap
sha256sum witness.tap
```

On an authorized native Linux ERP-only rehearsal with loopback-only ingress, install the exact Blue baseline, then privately stage the immutable Green image under its existing Compose project. The rehearsal must already use the protected project authority and have a healthy backend and PostgreSQL. Use the qualified artifact manifest from the external builder.

```sh
node deploy/scripts/erp-blue-green-preview.mjs prepare "$rehearsal" "$env_file" "$manifest" "$manifest_sha256"
node deploy/scripts/erp-edge-native-qualification.mjs record \
  "$rehearsal" "$env_file" "$manifest" "$manifest_sha256" "$production_repository" \
  "$private_output_directory" "$witness_tap" "$witness_sha256" \
  "$private_edge_ip" "$private_nginx_ip" "$private_ingress_subnet"
```

The recorder measures both running producers and the shared backend, checks the business-data witness, and runs the native routing-store restart and interruption tests. Keep each generated qualification together with its `.sha256`, `.preview`, `.witness.tap` and `.durability.tap` companions. Transfer those original files through the protected deployment handoff as root-owned, mode-0400 files. The production operator uses the separately handed-off SHA-256 pin. A renderer preview or a manually written receipt does not establish native qualification.

## Initial ingress adoption

Adoption runs inside an ordinary protected maintenance release, after the ERP-only predecessor is already established. It requires the complete protected image plan for the exact Blue baseline and the generated `bootstrap.json` qualification. Pick a private subnet that does not overlap another host network. The Compose overlay gives the edge a private address and gives Nginx the only address permitted to access it. It keeps existing ACME, ERP upload limits, TLS, retired Inquiry responses and the dynamic maintenance marker.

```sh
sh deploy/scripts/deploy.sh --adopt-erp-edge "$bootstrap_qualification" "$bootstrap_sha256" \
  --maintenance-images "$env_file" "$protected_blue_plan" "$protected_blue_plan_sha256"
```

The normal controller proves public maintenance, the live lease, independently verified checkpoint and final protected gates before adopting the ingress. It checks the public maintenance responses again, publishes the first durable routing record and reads it back through the edge before opening maintenance. Failed adoption restores direct ingress under maintenance and enters normal protected rollback. Match the first durable publication to the immutable running frontend and its original backend before enrolling a candidate.

## Compatible update and rollback

Enroll the generated `<candidate-commit>.json` and its four companions in `.deploy-state/erp-blue-green/qualifications/` on the protected host. Then use the usual update command.

```sh
npm run deploy:update -- "$bundle" "$manifest_sha256" "$ssh_host" "$repository" "$env_file"
```

The receiver decides the lane from the immutable Git comparison, enrolled evidence and the actual durable head. It checks both hosts before sending data and transfers only the qualified frontend archive for the compatible lane. It preserves the original backend and worker and stages each candidate without a host port. Before publishing, the owner rereads the live Docker state, capacity, database advisory owner, recovery bytes, readiness and public ingress. An exact completed promotion can be retried without transferring archives again. The retry verifies the durable head against the running edge and public browser identity.

For code rollback, use the current frontend's qualification and the observed publication SHA-256. The native owner appends a publication selecting the previous serving build, reads back both route paths and keeps each promised browser build available on the same backend.

```sh
sh deploy/scripts/deploy.sh --erp-frontend rollback "$env_file" \
  "$green_qualification" "$green_qualification_sha256" "$current_publication_sha256"
```

An interrupted prepared intent keeps its original evidence and leaves the previous durable head readable. Use the protected owner to inspect that intent before proceeding. After a durable rename, reread the actual head and use the exact qualification to reconcile a lost command result. Never replay an operation based solely on a client error.

Unqualified changes and compatible updates without an eligible slot or enough capacity use the ordinary protected image-selection path. Once the common edge has been adopted, a fallback waits for any retired-build support promises to end and verifies the edge journals after the backend drain. Direct ingress can resume after the full protected release passes its own gates. A protected rollback restores the retained common ingress and reads its original durable head before reopening.

## Re-enrollment after protected fallback

Start qualification again from the exact backend and Blue frontend of the completed protected fallback. On the rehearsal host, `prepare` verifies that the original fallback journal reached terminal success, the corresponding Nginx instance serves directly, and the previous edge journals have no unresolved operations. Under the deployment lock it removes the proven private carriers and archives the entire old routing directory in `.deploy-state/erp-edge-history/<terminal-journal-sha256>` before staging the next candidate. If the protected host has retained the detached epoch, the same verification and archive run when the operator starts qualified adoption.

Use the existing adoption command with the new `bootstrap.json` and the protected image plan for the new baseline. Adoption publishes a new generation 1 under the ordinary maintenance gates. Enroll the new candidate's qualification only after that adoption completes. The next eligible frontend can then publish online. Storage preflight keeps the previous epoch's browser image dependencies for 24 hours after authenticated fallback completion and continues to apply ordinary checkpoint, rollback, incident and container-reference holds. Neither re-enrollment nor private carrier retirement removes image tags or recovery points.

## Slot rotation

The edge uses a third private frontend slot when the qualified candidate needs it. The current build and its rollback predecessor retain their runtimes through candidate startup. Other retired builds keep their original support deadlines. If all three slots still have protected owners, the next frontend-only update waits. The same qualification and update commands apply when a slot is available.

The protected owner can free a dormant slot after its browser deadline. The live edge fences the exact retired build and checks its UI, API and socket journals. The owner appends a retirement to routing history before stopping the matching container. Interrupted cleanup uses the same durable publication and original carrier identity. Uninstrumented tabs continue to identify the original build and receive manual-save guidance after it retires. Image cleanup remains with the canonical storage preflight, which still checks running and foreign containers, rollback and recovery references, and incident holds.

To free the next eligible slot separately, including before staging on the rehearsal host, use the serving frontend's qualification and the observed publication SHA-256. The command refuses while the selected build has live or uncertain work.

```sh
sh deploy/scripts/deploy.sh --erp-frontend retire-slot "$env_file" \
  "$serving_qualification" "$serving_qualification_sha256" "$current_publication_sha256"
```
