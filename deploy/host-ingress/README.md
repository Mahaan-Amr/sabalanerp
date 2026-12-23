# Native ingress preparation on Ubuntu Noble

These are offline inputs for the protected operator. Nothing here installs software, transfers public sockets, grants admission, or clears a fence. Keep the existing deployment and online switching blocks. Follow ADR-0039 and the protected maintenance runbook including independent recovery proof before host changes.

## Ownership

* Reserve a dedicated IPv4 listener on ports 80 and 443 for the two fixed names. Reconcile all DNS records, IPv6 listeners, firewall paths and alternate origins first. Require no parallel edge. Check the complete Noble configuration for inherited real-IP trust, other sites, global logging of sensitive URLs, caches and TLS policy. Include edge.conf once in http scope. The native process needs its own startup independent of the Docker daemon.
* Retain existing Certbot volume ownership and mount targets in Compose. Separately expose the verified full certificate tree (including archive links) read-only at host /etc/letsencrypt and the webroot at /var/www/certbot from persistent storage available even with Docker stopped. Verify both SANs, key permissions, expiration, host trust and private TLS chain. Coordinate renewal and reload of both listeners under protected ownership. The maintenance policy rejects ACME too. Never use the bootstrap script on this topology.
* Use root-owned /etc/sabalan-ingress/policy.inc. Start with the output of host_ingress.render_fence for the leased operation, atomically written and synced with its parent. Retain the same bytes across restarts. A missing include prevents startup. Store admission separately in host-only /run/sabalan-policy (root:www-data 0750, empty at boot). No container or web worker may write policy or admission. A missing admitted file closes normal mode. There is deliberately no command to grant admission.
* Prepare /run/sabalan-ingress as root:www-data 0750 before container startup on every boot, for example via systemd-tmpfiles. Verify host worker traversal and socket connect permissions. Only the single private Nginx master may create or replace upstream.sock. Ensure an exclusive stopped predecessor before recreation. The startup command removes a stale socket only at this reserved path. Never overlap replica masters.
* Use docker-compose.host-ingress.yml as the final overlay on the production ERP-only model in every protected consumer. Require support for !reset and verify rendered and actual zero published ports, exact mount sources, image identity, socket ownership, loopback container health, and no other application exposure. The existing base alone still publishes ports. Do not apply until all consumers, including rollback, use the same verified overlay.

## Qualification still required

Before maintenance, revoke ephemeral admission durably under the lease, install the persistent fenced policy, syntax check, reload, and prove all older workers and in-flight writes including WebSockets drained. Stop on any failure. NativeBinding uses the same constructor as engine_fence.EdgeBinding and checks both names over HTTP and verified HTTPS. Its instance denotes the rendered policy generation. It cannot prove worker identity, exclusivity or drain. Keep the Python listener's exact wire check unchanged. Require independent external probes and local ownership evidence throughout daemon loss and recovery. No probe itself authorizes reopening. Only the protected controller after full release or rollback checks may reconcile normal.inc and admission.

Run from repository root with Python 3.12, PyYAML, OpenSSL, sh and Ubuntu Nginx 1.24.0. Set NGINX_BIN to the extracted executable if needed.

    python3 -B -m unittest discover -s deploy/scripts -p test_host_ingress.py

The isolated fixture uses ephemeral loopback ports and a temporary certificate. It adapts the private template for Noble by removing the newer http2 directive and replacing container dependencies. It covers private TLS, health, retirement, missing socket, missing admission and operation-bound maintenance. Real Compose recreation, container image syntax, WebSocket upgrade traffic, client identity at the backend, boot ordering, renewal, protected controller wiring and full outage rehearsal remain unqualified.

## Certbot source preflight (before first mount only)

The protected root operator may run `/usr/bin/python3 -IBS deploy/scripts/native_certificates.py` with the original exclusive deployment flock inherited on fd 9. There are no path or lock overrides. Keep renewal quiescent for the check. Both host destinations must still be absent, including dangling links. Failure stops preparation. The check validates the pinned source paths, archive generation, key permissions, current leaf validity and both DNS SANs. OpenSSL compares only public keys. Chain trust, remaining renewal margin and actual Docker volume identity require separate verification.

The two .mount files describe read-only views of existing local volumes under /var/lib/docker. Keep the units root-owned mode 0644. The nginx.service requirement depends on the units' RequiredBy links. Before any separately authorized activation recheck the complete paths and volume identities. Verify actual mount sources, ro/nodev/nosuid/noexec flags, absence of nested mounts, boot ordering and worker access before relying on them. Neither the preflight nor these offline inputs install or start units. Certbot in Compose retains exclusive renewal and challenge custody.

Run the fixture tests as Linux root with OpenSSL using `python3 -B -m unittest discover -s deploy/scripts -p test_native_certificates.py`. They use a temporary tree and perform no mounts.

## Offline nginx staging

The protected provisioner can call `native_ingress_stage.stage(destination, operation)` as Linux root with the leased operation and an absolute Path under a root-owned 0700 scratch directory. Keep every ancestor root-controlled and free of symbolic links. Use a fresh name outside the live configuration tree. The helper pins LF bytes for nginx.conf, edge.conf and normal.inc, then writes only the first two files and a new fenced policy.inc. It returns SHA-256 digests by filename after file sync, readback and directory sync. On failure quarantine any partial directory. Never consume a stage without a successful return and independent verification.

The intended final paths are /etc/nginx/nginx.conf and /etc/sabalan-ingress/{edge.conf,policy.inc}. This complete main file replaces the distribution configuration in the proposed topology. The stock systemd master reads root-only inputs and writes /run/nginx.pid. Workers run as www-data and need separate traversal rights for admission, challenges and the upstream socket. The dedicated main file excludes other sites and real-IP rules, disables access logging, restricts error logging to emergencies and streams proxied requests and responses. Treat diagnostics and configuration dumps as private. File digests from staging cannot substitute for enrolled live nginx -T evidence. Installation, ownership transfer, syntax checks at final paths, startup, enrollment and admission remain separate protected steps.

As Linux root, set NGINX_BIN to the Ubuntu Noble 1.24 executable and run
`python3 -B -m unittest discover -s deploy/scripts -p test_native_ingress_stage.py`.
The optional nginx -T fixture redirects certificate, include, PID and temporary paths into private scratch. It compares both policy dumps without starting a service or binding ports.

## Protected first mount installation

Only the protected bootstrap owner can call `native_cert_mounts.provision(host, journal, supervisor)` immediately after `POSTGRES_PROVISION_VERIFIED` in the same live journal. Keep the original fd 9, advisory session and supervisor, the persistent nginx mask and quiescent renewal throughout. Require a fresh host with no existing destinations, mount units or nginx.service.requires directory. The local Docker daemon must still be available. The adapter checks both local Compose volume labels, paths and identities, checks the certificate against the host CA bundle and requires seven days of remaining leaf validity.

The adapter records `CERT_MOUNTS_STARTED`, creates only the two pinned unit files and their persistent RequiredBy links, reloads systemd and requests both mounts together. It checks the kernel mount table, directory identities, hardening flags, absence of nested mounts, systemd fragments and link targets before recording `CERT_MOUNTS_VERIFIED`. Both records carry the same SHA-256 receipt covering unit pins, volume identities and the public chain digest. Compare the returned receipt with `native_cert_mounts.verify()` under the same ownership before continuing. This verifier needs Docker and is for bootstrap only. It is not a dependency of nginx at boot or a daemon outage probe.

Leave partial state and the mask in place for controlled recovery on failure. No retry, renewal, nginx activation, public traffic change or release admission follows from this step. Run the offline simulated host tests with `python -B -m unittest discover -s deploy/scripts -p test_native_cert_mounts.py`. Live boot, renewal, worker access and daemon outage qualification remain separate.
