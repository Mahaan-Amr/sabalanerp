import { randomUUID } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Prisma } from '@prisma/client';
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
  outcome: 'client_abort' | 'pool_timeout' | 'transaction_admission_timeout' | 'transaction_expired' | 'lock_timeout'
    | 'statement_cancelled' | 'contention' | 'response_error' | 'completed';
  code?: DatabaseWriteFailure;
  transactions?: TransactionObservation[];
};

type TransactionObservation = {
  phase: 'admission' | 'work' | 'commit';
  outcome: 'committed' | 'rolled_back' | 'not_started' | 'unknown';
  admissionMs: number;
  workMs?: number;
  lockMs?: number;
  commitMs?: number;
  code?: DatabaseWriteFailure;
};

const writeObservation = new AsyncLocalStorage<{ observe: (transaction: TransactionObservation) => void }>();
const transactionTiming = new AsyncLocalStorage<{ lockMs: number }>();

export async function measureWriteLock<T>(lock: () => Promise<T>): Promise<T> {
  const timing = transactionTiming.getStore();
  if (!timing) return lock();
  const started = performance.now();
  try {
    return await lock();
  } finally {
    timing.lockMs += performance.now() - started;
  }
}

export async function observeInteractiveWrite<T>(
  start: (work: (tx: Prisma.TransactionClient) => Promise<T>) => Promise<T>,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  const observation = writeObservation.getStore();
  if (!observation) return start(work);
  const startedAt = performance.now();
  let enteredAt: number | undefined;
  let settledAt: number | undefined;
  const timing = { lockMs: 0 };
  const settlement = (succeeded: boolean, error?: unknown): TransactionObservation => {
    const endedAt = performance.now();
    const code = databaseWriteFailure(error);
    const phase = settledAt === undefined ? enteredAt === undefined ? 'admission' : 'work' : 'commit';
    const knownRollback = phase === 'work' || code === 'P2034' || code === '40P01' || code === '40001';
    return {
      phase,
      outcome: succeeded ? 'committed' : phase === 'admission' ? 'not_started' : knownRollback ? 'rolled_back' : 'unknown',
      admissionMs: Math.round((enteredAt ?? endedAt) - startedAt),
      ...(enteredAt === undefined ? {} : { workMs: Math.round((settledAt ?? endedAt) - enteredAt) }),
      ...(timing.lockMs ? { lockMs: Math.round(timing.lockMs) } : {}),
      ...(settledAt === undefined ? {} : { commitMs: Math.round(endedAt - settledAt) }),
      ...(code ? { code } : {}),
    };
  };
  try {
    const result = await start(async tx => {
      enteredAt = performance.now();
      const value = await transactionTiming.run(timing, () => work(tx));
      settledAt = performance.now();
      return value;
    });
    observation.observe(settlement(true));
    return result;
  } catch (error) {
    observation.observe(settlement(false, error));
    throw error;
  }
}

export function observeWriteRequests(
  sourceCommit: string | undefined,
  log: (record: WriteRecord) => void = record => console.info(JSON.stringify(record)),
  logLateTransaction: (record: { kind: 'write_transaction_settled'; requestId: string; commit: string; group: string;
    transaction: TransactionObservation }) => void = record => console.info(JSON.stringify(record)),
): RequestHandler {
  const commit = sourceCommit && /^(?:[a-f0-9]{40}|local)$/.test(sourceCommit) ? sourceCommit : 'unattested';
  return (req, res, next) => {
    if (!writeMethods.has(req.method) || !req.path.startsWith('/api/')) return next();
    const segment = req.path.split('/', 3)[2].toLowerCase();
    const group = groups.has(segment) ? segment : 'other';
    const started = performance.now();
    const requestId = randomUUID();
    const transactions: TransactionObservation[] = [];
    let responseClosed = false;
    failures.set(res, undefined);
    res.setHeader('X-Write-Request-Id', requestId);

    const complete = (finished: boolean) => {
      responseClosed = !finished;
      res.off('finish', finish);
      res.off('close', close);
      const durationMs = Math.round(performance.now() - started);
      const code = failures.get(res);
      const failedTransaction = [...transactions].reverse().find(item => item.code && item.code === code);
      failures.delete(res);
      // Successful high-frequency polls need no additional per-request log.
      if (finished && !code && res.statusCode < 500 && durationMs < 1000) return;
      const template: unknown = req.route?.path;
      const route = typeof template === 'string' && /^\/[\w/:.-]{0,160}$/.test(template) ? template : '/:path';
      const outcome = !finished ? 'client_abort'
        : code === 'P2024' ? 'pool_timeout'
        : code === 'P2028' && failedTransaction?.phase === 'admission' ? 'transaction_admission_timeout'
        : code === 'P2028' ? 'transaction_expired'
        : code === '55P03' ? 'lock_timeout'
        : code === '57014' ? 'statement_cancelled'
        : code ? 'contention'
        : res.statusCode >= 400 ? 'response_error' : 'completed';
      log({ kind: 'write_request', commit, requestId, group, route, method: req.method,
        status: finished ? res.statusCode : null, durationMs, outcome, ...(code ? { code } : {}),
        ...(transactions.length ? { transactions: [...transactions] } : {}) });
    };
    const finish = () => complete(true);
    const close = () => complete(false);
    res.once('finish', finish);
    res.once('close', close);
    writeObservation.run({ observe: transaction => {
      if (transactions.length < 8) transactions.push(transaction);
      if (responseClosed) logLateTransaction({ kind: 'write_transaction_settled', requestId, commit, group, transaction });
    } }, next);
  };
}
