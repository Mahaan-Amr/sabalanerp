import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response } from 'express';

export type DatabaseWriteFailure = 'P2024' | 'P2028' | 'P2034' | '40P01' | '40001' | '55P03' | '57014';

export function databaseWriteFailure(error: unknown): DatabaseWriteFailure | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return;
  const meta = 'meta' in error ? error.meta : undefined;
  const code = error.code === 'P2010' && meta && typeof meta === 'object' && 'code' in meta
    ? meta.code : error.code;
  switch (code) {
    case 'P2024': case 'P2028': case 'P2034':
    case '40P01': case '40001': case '55P03': case '57014':
      return code;
  }
}

const failures = new WeakMap<Response, DatabaseWriteFailure | undefined>();
const writeMethods = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const groups = new Set([
  'accounting', 'attendance-device', 'auth', 'biometric-connector', 'catalog-excel', 'crm',
  'dispatch-cases', 'dispatch-confirmation', 'dispatch-credit', 'duties', 'hr', 'hr-duties', 'hr-hiring',
  'inventory', 'logistics', 'partner', 'products', 'purchasing', 'sales', 'security', 'support-tickets', 'users',
]);

export function reportWriteRequestFailure(response: Response, error: unknown) {
  const code = databaseWriteFailure(error);
  if (code && failures.has(response)) failures.set(response, code);
}

type WriteRecord = {
  kind: 'write_request';
  commit: string;
  requestId: string;
  group: string;
  route: string;
  method: string;
  status: number | null;
  durationMs: number;
  outcome: 'client_abort' | 'pool_timeout' | 'transaction_expired' | 'lock_timeout'
    | 'statement_cancelled' | 'contention' | 'response_error' | 'completed';
  code?: DatabaseWriteFailure;
};

export function observeWriteRequests(
  sourceCommit: string | undefined,
  log: (record: WriteRecord) => void = record => console.info(JSON.stringify(record)),
): RequestHandler {
  const commit = sourceCommit && /^(?:[a-f0-9]{40}|local)$/.test(sourceCommit) ? sourceCommit : 'unattested';
  return (req, res, next) => {
    if (!writeMethods.has(req.method) || !req.path.startsWith('/api/')) return next();
    const segment = req.path.split('/', 3)[2].toLowerCase();
    const group = groups.has(segment) ? segment : 'other';
    const started = performance.now();
    const requestId = randomUUID();
    failures.set(res, undefined);
    res.setHeader('X-Write-Request-Id', requestId);

    const complete = (finished: boolean) => {
      res.off('finish', finish);
      res.off('close', close);
      const durationMs = Math.round(performance.now() - started);
      const code = failures.get(res);
      failures.delete(res);
      // Successful high-frequency polls need no additional per-request log.
      if (finished && !code && res.statusCode < 500 && durationMs < 1000) return;
      const template: unknown = req.route?.path;
      const route = typeof template === 'string' && /^\/[\w/:.-]{0,160}$/.test(template) ? template : '/:path';
      const outcome = !finished ? 'client_abort'
        : code === 'P2024' ? 'pool_timeout'
        : code === 'P2028' ? 'transaction_expired'
        : code === '55P03' ? 'lock_timeout'
        : code === '57014' ? 'statement_cancelled'
        : code ? 'contention'
        : res.statusCode >= 400 ? 'response_error' : 'completed';
      log({ kind: 'write_request', commit, requestId, group, route, method: req.method,
        status: finished ? res.statusCode : null, durationMs, outcome, ...(code ? { code } : {}) });
    };
    const finish = () => complete(true);
    const close = () => complete(false);
    res.once('finish', finish);
    res.once('close', close);
    next();
  };
}
