# Provision the native maintenance observer once

This procedure requires separate authorization from the production and independent backup host owners. It creates a new SSH identity on production and one new system account on the independent host. It does not change any service, existing account, backup restriction or deployment gate. [Engine maintenance](docker-engine-upgrade.md) remains blocked pending independent qualification.

## Before installation

1. Authenticate both existing machines using separate trusted administration channels. Confirm Ubuntu 24.04 on production and Ubuntu 22.04 on the independent machine. Verify the observer public IPv4, the production source IPv4 seen by sshd and the single public ingress IPv4 for both application names. Confirm independent routing and TLS termination. Stop on ambiguous addresses, IPv6 exposure, multiple routes or shared host control.
2. Obtain the independent host's Ed25519 host public key from its authenticated console and compare its fingerprint against the owner's independent record. Use only its first two fields, separated by one space. Never enroll a network scan or a first-use prompt.
3. Require exclusive provisioning access, local root-controlled accounts, system Python and CA roots, and a root-owned trusted filesystem. Require an absent /etc/sabalan-observer on both machines and an unused observe user, group and home on the independent host. Check the existing sshd and PAM policies for all sources, including Match and group rules. Require password lock enforcement, no alternate authentication provider or keys for observe, no unsafe environment imports, no privileged group membership and normal home authorized_keys support. The installer checks a subset of the effective policy for the supplied source. Stop on conflicts and preserve existing restrictions.
4. Stage deploy/scripts/install-native-observer.py under a new root-owned 0700 /root/observer-stage directory on each host. On the independent host include native_observer.py, host_ingress.py and engine_fence.py beside it. Use root-owned 0600 regular files and exact bytes from one reviewed revision. Authenticate the installer digest **before executing it** on both machines. Obtain the three lowercase SHA-256 values independently from that reviewed revision. Never derive expected values from the uploaded files.

## Production client

As root with umask 077, supply the verified numeric address and the authenticated public key.

```sh
/usr/bin/python3 -IBS /root/observer-stage/install-native-observer.py client \
  --observer-ip "$OBSERVER_IP" --host-key "$OBSERVER_HOST_KEY"
```

The client pins the numeric destination in known_hosts and creates a dedicated Ed25519 identity under /etc/sabalan-observer. Transfer only the single public line printed on success through the authenticated administration channel. Keep key on production, root-only. Do not copy it into evidence, a checkout or another account.

## Independent host

As root with umask 077, use the public line as OBSERVE_PUBLIC_KEY. PRODUCTION_IP is the SSH source, which can differ from INGRESS_IP.

```sh
/usr/bin/python3 -IBS /root/observer-stage/install-native-observer.py server \
  --production-ip "$PRODUCTION_IP" --ingress-ip "$INGRESS_IP" \
  --public-key "$OBSERVE_PUBLIC_KEY" \
  --sha256 "native_observer.py=$NATIVE_OBSERVER_SHA256" \
  --sha256 "host_ingress.py=$HOST_INGRESS_SHA256" \
  --sha256 "engine_fence.py=$ENGINE_FENCE_SHA256"
```

Verify the new password-locked observe account has only its private group, the root-owned /etc/sabalan-observer home and its run file as shell. Verify effective SSH policy again with the actual account. Check that the only authorized key uses restrict, an exact source and the fixed command. Only root may write any home entry. Verify the installed module hashes, address and the production host pin. Preserve host identities, public fingerprints, hashes and approvals in the operation record.

Installation refuses an existing destination. On any failure stop, preserve partial state and arrange owner review before remediation. Never reuse an account or overwrite an identity to retry. No service reload is required. Provisioning alone proves neither live reachability nor maintenance closure. Require separate authorized readiness and fence evidence before relying on this path.

The SSH command `readiness` is reserved for a read-only check before closure. It checks HTTP GET / for a same-host HTTPS redirect (301), then HTTPS GET /healthz for 200 on sabalanerp.com and 410 on inquiry.sabalanerp.com. Both use the installed IPv4 address. The production boundary compares the returned address and verified leaf certificate digests with local pins before recording fence intent. Only a separate operation-specific 503 observation can prove closure.
