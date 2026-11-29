import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { accountingReadTiming, type AccountingReadTimings, type AccountingReadWork } from '../services/accountingReadTiming';

const accountingRoutes = [
  [/^\/api\/accounting\/dashboard$/, '/api/accounting/dashboard'],
  [/^\/api\/accounting\/dashboard\/workspace$/, '/api/accounting/dashboard/workspace'],
  [/^\/api\/accounting\/dashboard\/change$/, '/api/accounting/dashboard/change'],
  [/^\/api\/accounting\/financial-trend$/, '/api/accounting/financial-trend'],
  [/^\/api\/accounting\/receivables$/, '/api/accounting/receivables'],
  [/^\/api\/accounting\/payments$/, '/api/accounting/payments'],
  [/^\/api\/accounting\/contracts$/, '/api/accounting/contracts'],
  [/^\/api\/accounting\/contracts\/.+$/, '/api/accounting/contracts/:path'],
  [/^\/api\/accounting\/dispatch-candidates$/, '/api/accounting/dispatch-candidates'],
  [/^\/api\/accounting\/dispatch-candidates\/[^/]+\/decision$/, '/api/accounting/dispatch-candidates/:id/decision'],
  [/^\/api\/accounting\/dispatch-candidates\/[^/]+\/document-read-model$/, '/api/accounting/dispatch-candidates/:id/document-read-model'],
  [/^\/api\/accounting\/dispatch-candidates\/.+$/, '/api/accounting/dispatch-candidates/:path'],
  [/^\/api\/accounting\/dispatch-waybills(?:\/.*)?$/, '/api/accounting/dispatch-waybills/:path'],
  [/^\/api\/accounting\/loadings\/[^/]+\/sepidar-reference$/, '/api/accounting/loadings/:id/sepidar-reference'],
  [/^\/api\/dispatch-confirmation(?:\/.*)?$/, '/api/dispatch-confirmation/:path'],
  [/^\/api\/accounting(?:\/.*)?$/, '/api/accounting/:path'],
  [/^\/files\/accounting-contracts(?:\/.*)?$/, '/files/accounting-contracts/:path'],
] as const;

const relatedReadRoutes = [
  [/^\/api\/(?:hr-)?duties\/workspaces\/accounting\/duties$/, '/api/duties/workspaces/accounting/duties'],
  [/^\/api\/(?:hr-)?duties\/workspaces\/accounting\/summary$/, '/api/duties/workspaces/accounting/summary'],
  [/^\/api\/notifications$/, '/api/notifications'],
  [/^\/api\/notifications\/metadata$/, '/api/notifications/metadata'],
  [/^\/api\/notifications\/unread-count$/, '/api/notifications/unread-count'],
  [/^\/api\/partner\/accounting\/sabalan-plan-candidates$/, '/api/partner/accounting/sabalan-plan-candidates'],
] as const;

function hasExactView(search: string, view: 'reviewable' | 'history') {
  const query = new URLSearchParams(search);
  const views = query.getAll('view');
  return views.length === 1 && views[0] === view && ![...query.keys()].some(key => key.startsWith('view['));
}

export function accountingOperationalRoute(url: string | undefined, method?: string) {
  const target = url ?? '';
  const [pathname] = target.split('?', 1);
  const path = pathname.replace(/\/$/, '').toLowerCase();
  if (method === 'POST' && (path === '/api/accounting/actions' || path === '/api/partner/accounting/enqueue')) return path;
  const route = accountingRoutes.find(([pattern]) => pattern.test(path))?.[1];
  if (method !== 'GET') return route;

  const readRoute = route ?? relatedReadRoutes.find(([pattern]) => pattern.test(path))?.[1];
  const search = target.slice(pathname.length);
  if (path === '/api/dashboard/route-availability') {
    const query = new URLSearchParams(search);
    const paths = query.getAll('path');
    if (paths.length === 1 && /^\/dashboard\/accounting(?:\/|$)/.test(paths[0]) &&
        ![...query.keys()].some(key => key.startsWith('path['))) {
      return '/api/dashboard/route-availability?scope=accounting';
    }
  }
  if (readRoute === '/api/accounting/contracts' && hasExactView(search, 'reviewable')) {
    return '/api/accounting/contracts?view=reviewable';
  }
  if (readRoute === '/api/duties/workspaces/accounting/duties' && hasExactView(search, 'history')) {
    return '/api/duties/workspaces/accounting/duties?view=history';
  }
  return readRoute;
}

type DatabaseFailure = 'P2024' | 'P2028' | 'P2034' | '40P01' | '40001';

function databaseFailure(error: unknown): DatabaseFailure | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return;
  if (error.code === 'P2010' && 'meta' in error && error.meta && typeof error.meta === 'object' && 'code' in error.meta) {
    if (error.meta.code === '40P01' || error.meta.code === '40001') return error.meta.code;
  }
  switch (error.code) {
    case 'P2024':
    case 'P2028':
    case 'P2034':
    case '40P01':
    case '40001':
      return error.code;
  }
}

type Outcome = 'success' | 'client_abort' | 'contention' | 'pool_timeout' | 'transaction_expired'
  | 'unavailable' | 'internal_error' | 'rejected';

function outcomeFor(status: number, failure?: DatabaseFailure, reported = false): Outcome {
  if (failure === 'P2024') return 'pool_timeout';
  if (failure === 'P2028') return 'transaction_expired';
  if (failure === 'P2034' || failure === '40P01' || failure === '40001') return 'contention';
  if (status === 503) return 'unavailable';
  if (status >= 400 && status < 500) return 'rejected';
  if (status >= 500 || reported) return 'internal_error';
  return 'success';
}

type AccountingApiRecord = {
  kind: 'accounting_api_request';
  at: string;
  route: NonNullable<ReturnType<typeof accountingOperationalRoute>>;
  requestId: string;
  commit: string;
  method: string;
  durationMs: number;
  status: number | null;
  outcome: Outcome;
  code?: DatabaseFailure;
  trackingId?: string;
  stagesMs?: AccountingReadTimings;
  readWork?: AccountingReadWork;
};

const requestFailures = new WeakMap<ServerResponse, Pick<AccountingApiRecord, 'code' | 'trackingId'> | undefined>();
const methods = new Set(['GET', 'HEAD', 'OPTIONS', 'POST', 'PATCH', 'PUT', 'DELETE']);

export function reportAccountingRequestFailure(response: ServerResponse, error: unknown, trackingId?: string, status = 500) {
  if (!requestFailures.has(response)) return;
  const previous = requestFailures.get(response);
  const code = databaseFailure(error) ?? previous?.code;
  if (!response.headersSent) response.setHeader('X-Accounting-Outcome', outcomeFor(status, code));
  const safeTrackingId = trackingId && /^ACC-[0-9A-Z]+$/.test(trackingId) ? trackingId : previous?.trackingId;
  requestFailures.set(response, { code, trackingId: safeTrackingId });
}

export function accountingMeasurementCommit(sourceCommit: string | undefined) {
  return sourceCommit && /^(?:[a-f0-9]{40}|local)$/.test(sourceCommit) ? sourceCommit : 'unattested';
}

export function createAccountingRequestObserver(
  sourceCommit: string | undefined,
  log: (record: AccountingApiRecord) => void = record => console.info(JSON.stringify(record)),
) {
  const commit = accountingMeasurementCommit(sourceCommit);
  return (request: IncomingMessage, response: ServerResponse, next: () => void) => {
    const route = accountingOperationalRoute(request.url, request.method);
    if (!route) return next();

    requestFailures.set(response, undefined);
    const requestId = randomUUID();
    const started = performance.now();
    const timings: AccountingReadTimings & { readWork?: AccountingReadWork } = {};
    const method = request.method && methods.has(request.method) ? request.method : 'OTHER';
    response.setHeader('X-Accounting-Request-Id', requestId);
    response.setHeader('X-Accounting-Commit', commit);

    const finish = (completed: boolean) => {
      response.off('finish', onFinish);
      response.off('close', onClose);
      const failure = requestFailures.get(response);
      const { readWork, ...phases } = timings;
      const stages = Object.entries(phases);
      log({
        kind: 'accounting_api_request',
        at: new Date().toISOString(),
        route,
        requestId,
        commit,
        method,
        durationMs: Math.round((performance.now() - started) * 100) / 100,
        status: completed ? response.statusCode : null,
        outcome: completed ? outcomeFor(response.statusCode, failure?.code, Boolean(failure)) : 'client_abort',
        ...(stages.length ? { stagesMs: Object.fromEntries(stages.map(([name, ms]) => [name, Math.round(ms * 100) / 100])) } : {}),
        ...(readWork ? { readWork } : {}),
        ...failure,
      });
    };
    const onFinish = () => finish(true);
    const onClose = () => finish(false);
    response.once('finish', onFinish);
    response.once('close', onClose);
    accountingReadTiming.run(timings, next);
  };
}
