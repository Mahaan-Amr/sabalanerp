import { isDeepStrictEqual as same } from 'node:util';

// Recover the authenticated short-bind representation only for the three
// known Worker paths. The caller must still check the entire original hash
// or tuple list. Never apply this to an original container or an API.
export function priorWorkerTuples(host, tuples) {
  const targets = new Set(['/run/sabalan-runtime',
    '/run/deployment-secrets/system-recovery-owner-public.pem',
    '/run/deployment-secrets/partner-release-trust-public.der']);
  const result = tuples.map(tuple => {
    const [Type, Name, Source, Target, rw, mode, propagation] = tuple;
    if (!targets.delete(Target)) return tuple;
    const matches = host.Mounts.filter(m => m.Target === Target);
    const { BindOptions = {}, ...actual } = matches[0] ?? {};
    if (matches.length !== 1 || Type !== 'bind' || Name !== null || rw !== false ||
        mode !== '' || propagation !== 'rprivate' || !Source.startsWith('/') ||
        (host.Binds ?? []).some(value => value.split(':')[1] === Target) ||
        !same(actual, {Type, Source, Target, ReadOnly:true}) ||
        !Object.keys(BindOptions).every(k => ['Propagation','CreateMountpoint'].includes(k)) ||
        (Object.hasOwn(BindOptions, 'Propagation') && BindOptions.Propagation !== propagation) ||
        (Object.hasOwn(BindOptions, 'CreateMountpoint') && BindOptions.CreateMountpoint !== false)) {
      throw new Error('ERP_WORKER_STRUCTURED_BIND_MISMATCH');
    }
    return [Type, Name, Source, Target, rw, 'ro', propagation];
  });
  if (targets.size) throw new Error('ERP_WORKER_STRUCTURED_BIND_MISSING');
  return result;
}
