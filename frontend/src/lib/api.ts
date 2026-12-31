import { buildAssetEvidenceForm } from '@/features/accounting/assetEvidenceContentDigest';
import { normalizePartnerInput } from '@sabalanerp/partner-sales-contracts';
import axios from 'axios';

import type { AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios';
import { createClientRequestId } from './requestIdentity';
import { compatibleLoadingPage } from './compatibleLoadingPage';
import { buildLoadingFinalizeRequest } from './loadingFinalizeRequest';
import { buildAuthorizedPhysicalExitRequest } from './authorizedPhysicalExitRequest';
import { createPrivateClient } from './privateClientScope';
import type { RequestClient } from './actorScopedHttp';
import { BrowserSessionContinuation, type BrowserSessionLease, type BrowserLoginAttempt } from './browserSessionContinuation';
import { bindBrowserBuildRequestIdentity, bindBrowserBuildResourceUrl } from './browserBuildRequestIdentity';
import { browserBuildHandoff } from './browserBuildHandoff';

const API_URL = process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === 'production' ? '/api' : 'http://localhost:5000');
const API_BASE = API_URL.endsWith('/api') ? API_URL : `${API_URL}/api`;
export const API_ORIGIN = API_BASE.endsWith('/api') ? API_BASE.slice(0, -4) : API_BASE;

const isPublicBrowserPath = (pathname: string) => (
  pathname === '/'
  || pathname === '/about'
  || pathname === '/contact'
  || pathname === '/apply'
  || pathname.startsWith('/apply/')
  || pathname === '/contracts/confirm'
  || pathname.startsWith('/contracts/confirm/')
  || pathname === '/delivery-receipt'
  || pathname === '/delivery-receipt/'
  || pathname.startsWith('/f/')
);

const containsPersianText = (value: string) => /[\u0600-\u06FF]/.test(value);

export const normalizeOperationalErrorPayload = (
  payload: unknown,
  status = 0,
  requestTrackingId?: string,
): unknown => {
  if (!payload || typeof payload !== 'object' || payload instanceof Blob) return payload;
  const data = payload as Record<string, unknown>;
  const candidates = [data.message, data.error].filter((value): value is string => typeof value === 'string');
  const safeMessage = candidates.find((value) => containsPersianText(value));
  const trackingId = String(data.trackingId || requestTrackingId || '').trim().slice(0, 64);
  const supportStep = trackingId
    ? `کد پیگیری ${trackingId} را به پشتیبانی اعلام کنید.`
    : 'با پشتیبانی تماس بگیرید.';
  const fallback = status === 403
    ? 'مجوز انجام این عملیات برای شما فعال نیست. از مدیر همان فضای کاری درخواست دسترسی کنید.'
    : status === 410
      ? 'این عملیات دیگر از این مسیر انجام نمی‌شود. صفحه را تازه‌سازی کنید و از مسیر پیشنهادی سامانه ادامه دهید.'
      : status === 404
        ? 'اطلاعات موردنظر پیدا نشد یا دیگر در دسترس نیست.'
        : status >= 500
          ? `سرویس موقتاً پاسخ‌گو نیست. دوباره تلاش کنید و در صورت تکرار ${supportStep}`
          : 'عملیات انجام نشد. اطلاعات را بررسی و دوباره تلاش کنید.';
  const message = safeMessage || (
    trackingId && status < 500
      ? `${fallback} کد پیگیری ${trackingId} را در صورت نیاز به پشتیبانی اعلام کنید.`
      : fallback
  );
  return { ...data, message, error: message, ...(trackingId ? { trackingId } : {}) };
};

export const resolveBackendAssetUrl = (url?: string | null) => {
  if (!url) return '';
  const value = /^https?:\/\//i.test(url) || /^(?:data|blob):/i.test(url) || url.startsWith('/') ? url : `/${url}`;
  return bindBrowserBuildResourceUrl(value, API_ORIGIN);
};

// Create axios instance
const api = axios.create({
  baseURL: API_BASE,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json',
  },
});

// A stalled pre-switch GET must release both shared probe slots and the
// notification refresh queue. Bound each read to one visible polling period.
// Never time out or repeat a business command as part of this recovery.
const recoveryReadTimeout = 30_000;
const sessionProbe = axios.create({ baseURL: API_BASE, withCredentials: true, timeout: recoveryReadTimeout });
sessionProbe.interceptors.request.use(config => {bindBrowserBuildRequestIdentity(config.headers); return config;});
export const browserSessionContinuation = new BrowserSessionContinuation(async expectedUserId => {
  const response = await sessionProbe.get('/auth/me', { headers: expectedUserId ? { 'x-sabalan-expected-user': expectedUserId } : undefined });
  return { userId: response.data.data?.id, sessionId: response.data.session?.id };
});

type RetryAwareConfig = InternalAxiosRequestConfig & { supportMutationFingerprint?: string; browserSessionLease?: BrowserSessionLease;
  browserBootstrapScope?: BrowserLoginAttempt; browserLoginAttempt?: BrowserLoginAttempt };
const retryKeys = new Map<string, { key: string; expiresAt: number }>();
const retryStorageKey = 'sabalan.mutation-retry-keys.v1';
const loadRetryKeys = () => {
  if (typeof window === 'undefined') return;
  try {
    const stored = JSON.parse(window.localStorage.getItem(retryStorageKey) || '{}') as Record<
      string,
      { key: string; expiresAt: number }
    >;
    for (const [fingerprint, value] of Object.entries(stored)) {
      if (value.expiresAt > Date.now()) retryKeys.set(fingerprint, value);
    }
  } catch {
    try {
      window.localStorage.removeItem(retryStorageKey);
    } catch {
      // Storage can be disabled; the in-memory retry guard remains available.
    }
  }
};
const persistRetryKeys = () => {
  if (typeof window === 'undefined') return;
  const active: Record<string, { key: string; expiresAt: number }> = {};
  retryKeys.forEach((value, fingerprint) => {
    if (value.expiresAt > Date.now()) active[fingerprint] = value;
    else retryKeys.delete(fingerprint);
  });
  try {
    window.localStorage.setItem(retryStorageKey, JSON.stringify(active));
  } catch {
    // Quota/security failures must not block the underlying business mutation.
  }
};
const mutationFingerprint = async (config: InternalAxiosRequestConfig) => {
  const method = String(config.method || 'get').toUpperCase();
  const url = `${config.baseURL || ''}${config.url || ''}`;
  let body = '';
  if (typeof FormData !== 'undefined' && config.data instanceof FormData) {
    const parts: string[] = [];
    config.data.forEach((value, key) => {
      parts.push(`${key}:${typeof value === 'string' ? value : `${value.name}:${value.size}:${value.type}`}`);
    });
    body = parts.join('|');
  } else if (typeof config.data === 'string') {
    body = config.data;
  } else if (config.data != null) {
    body = JSON.stringify(config.data);
  }
  const input = `${method}:${url}:${JSON.stringify(config.params || {})}:${body}`;
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  let hash = 2166136261;
  for (let index = 0; index < input.length; index += 1) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 16777619);
  }
  return `${input.length}:${hash >>> 0}`;
};
const clearRetryKey = (config?: RetryAwareConfig) => {
  if (config?.supportMutationFingerprint) {
    retryKeys.delete(config.supportMutationFingerprint);
    persistRetryKeys();
  }
};

api.interceptors.request.use(async (config) => {
  bindBrowserBuildRequestIdentity(config.headers);
  if (typeof window !== 'undefined' && config.url === '/auth/me') {
    (config as RetryAwareConfig).browserBootstrapScope = browserSessionContinuation.beginLogin();
    const owner = browserSessionContinuation.expectedUserId();
    if (owner && !config.headers.has('x-sabalan-expected-user')) config.headers.set('x-sabalan-expected-user', owner);
  }
  if (typeof window !== 'undefined' && config.url !== '/auth/login') {
    if (config.url === '/auth/me') {
      const owner = browserSessionContinuation.expectedUserId();
      if (owner && !config.headers.has('x-sabalan-expected-user')) config.headers.set('x-sabalan-expected-user', owner);
    } else {
      const attempt = browserSessionContinuation.beginLogin();
      let lease: BrowserSessionLease;
      try { lease = await browserSessionContinuation.acquire(); }
      catch (error) {
        if (error && typeof error === 'object') Object.assign(error, { browserSessionAttempt: attempt });
        throw error;
      }
      for (const [key, value] of [['x-sabalan-expected-user', lease.userId], ['x-sabalan-expected-session', lease.sessionId]]) {
        if (config.headers.has(key) && config.headers.get(key) !== value) {
          browserSessionContinuation.invalidate();
          throw Object.assign(new Error('نشست این صفحه تغییر کرده است.'), { code: 'AUTH_CONTEXT_CHANGED' });
        }
        config.headers.set(key, value);
      }
      (config as RetryAwareConfig).browserSessionLease = lease;
    }
  }
  if (config.url?.startsWith('/partner/') && config.data && typeof config.data === 'object'
      && !(typeof FormData !== 'undefined' && config.data instanceof FormData)) {
    config.data = normalizePartnerInput(config.data);
  }
  const method = String(config.method || 'get').toUpperCase();
  const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  if (!config.headers.has('x-correlation-id')) {
    config.headers['x-correlation-id'] = createClientRequestId();
  }
  if (isMutation && !config.headers['x-idempotency-key']) {
    loadRetryKeys();
    const fingerprint = await mutationFingerprint(config);
    const cached = retryKeys.get(fingerprint);
    const key = cached && cached.expiresAt > Date.now() ? cached.key : createClientRequestId();
    retryKeys.set(fingerprint, { key, expiresAt: Date.now() + 24 * 60 * 60 * 1_000 });
    persistRetryKeys();
    config.headers['x-idempotency-key'] = key;
    (config as RetryAwareConfig).supportMutationFingerprint = fingerprint;
  }
  return config;
});

// Response interceptor to handle errors
let unauthorizedRedirectStarted = false;

api.interceptors.response.use(
  (response) => {
    const lease = (response.config as RetryAwareConfig).browserSessionLease;
    if (lease) browserSessionContinuation.assertCurrent(lease);
    if (typeof window !== 'undefined' && response.config.url === '/auth/me') {
      browserSessionContinuation.acceptBootstrap({ userId: response.data.data?.id, sessionId: response.data.session?.id },
        (response.config as RetryAwareConfig).browserBootstrapScope!);
    }
    if (response.config.url === '/auth/login') unauthorizedRedirectStarted = false;
    clearRetryKey(response.config as RetryAwareConfig);
    return response;
  },
  async (error) => {
    if (error.response?.status === 409
      && [error.response.data?.code, error.response.data?.error].includes('API_BUILD_REFRESH_REQUIRED')) {
      // Expiry can reject the fresh /auth/me probe before a business request
      // acquires its lease. A prior tab lease may preserve local bytes only;
      // it never bypasses that denied request or authorizes a retry.
      const lease = (error.config as RetryAwareConfig | undefined)?.browserSessionLease
        || browserSessionContinuation.localRecoveryLease();
      const handoff = lease ? await browserBuildHandoff.preserve(lease, () => browserSessionContinuation.assertCurrent(lease))
        : { status: 'BLOCKED', code: 'BROWSER_BUILD_HANDOFF_OWNER_UNPROVEN', archives: [] };
      error.browserBuildHandoff = handoff;
      error.response.data = { ...error.response.data, code: 'API_BUILD_REFRESH_REQUIRED', buildHandoff: handoff,
        message: handoff.status === 'PRESERVED'
          ? 'پیش‌نویس‌های ثبت‌شده محفوظ شدند؛ برای ادامه صفحه را تازه کنید.'
          : 'ذخیرهٔ مطمئن نوشته‌های این صفحه تأیید نشد؛ صفحه را نبندید یا تازه نکنید.' };
    }
    if (error.response?.status === 401) {
      if (browserSessionContinuation.expectedUserId()) browserSessionContinuation.invalidate(error.browserSessionAttempt
        || error.config?.browserLoginAttempt || error.config?.browserSessionLease || error.config?.browserBootstrapScope);
      if (
        typeof window !== 'undefined'
        && !window.location.pathname.startsWith('/login')
        && !isPublicBrowserPath(window.location.pathname)
        && !unauthorizedRedirectStarted
        && !browserSessionContinuation.expectedUserId()
        && !error.config?.headers?.['x-sabalan-expected-user']
      ) {
        unauthorizedRedirectStarted = true;
        window.location.replace('/login');
      }
    }
    const status = Number(error.response?.status || 0);
    if (error.response) {
      const requestTrackingId = error.config?.headers?.get?.('x-correlation-id')
        || error.config?.headers?.['x-correlation-id'];
      error.response.data = normalizeOperationalErrorPayload(error.response.data, status, requestTrackingId);
    }
    if (status > 0 && status !== 409 && status < 500) {
      clearRetryKey(error.config as RetryAwareConfig | undefined);
    }
    return Promise.reject(error);
  }
);

// Auth API
export const authAPI = {
  login: (identifier: string, password: string) => {
    const attempt = browserSessionContinuation.beginLogin();
    const request: AxiosRequestConfig & { browserLoginAttempt: BrowserLoginAttempt } = { browserLoginAttempt: attempt };
    return api.post('/auth/login', { identifier, email: identifier, password,
      ...(attempt.userId ? { expectedUserId: attempt.userId } : {}) }, request)
      .then(response => {
        const identity = { userId: response.data.data?.user?.id, sessionId: response.data.session?.id };
        browserSessionContinuation.completeLogin(identity, attempt);
        return response;
      });
  },

  getMe: (expectedUserId?: string, timeout?: number) => api.get('/auth/me', { timeout, headers: expectedUserId ? { 'x-sabalan-expected-user': expectedUserId } : undefined }),
  logout: () => api.post('/auth/logout').finally(() => browserSessionContinuation.clear()),
  getSessions: () => api.get('/auth/sessions'),
  revokeSession: (id: string) => api.delete(`/auth/sessions/${id}`),
  revokeOtherSessions: () => api.post('/auth/sessions/revoke-others'),
  changePassword: (data: { currentPassword: string; newPassword: string }) => api.post('/auth/change-password', data),
  getSecurityNotifications: () => api.get('/auth/security-notifications'),
  markSecurityNotificationRead: (id: string) => api.put(`/auth/security-notifications/${id}/read`),
};

const notifyReadStateChanged = <T,>(response: T): T => {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('notifications:read-state-changed'));
  return response;
};

const notificationClient = (headers: Record<string, string> = {}) => ({
  list: (params?: { cursor?: string; limit?: number; state?: 'ALL' | 'UNREAD' | 'READ' | 'IMPORTANT'; search?: string; workspace?: string; category?: string }) =>
    api.get('/notifications', { params, headers, timeout: recoveryReadTimeout }),
  getUnreadCount: () => api.get('/notifications/unread-count', { headers, timeout: recoveryReadTimeout }),
  getMetadata: () => api.get('/notifications/metadata', { headers, timeout: recoveryReadTimeout }),
  markRead: (id: string) => api.put(`/notifications/${id}/read`, undefined, { headers }).then(notifyReadStateChanged),
  markUnread: (id: string) => api.delete(`/notifications/${id}/read`, { headers }).then(notifyReadStateChanged),
  markAllRead: () => api.put('/notifications/read-all', undefined, { headers }).then(notifyReadStateChanged),
  resolveSecurityAlert: (id: string, decision: 'MINE' | 'NOT_MINE') =>
    api.post(`/notifications/${id}/security-resolution`, { decision }, { headers }).then(notifyReadStateChanged),
  getPolicies: () => api.get('/notifications/admin/policies', { headers }),
  createPolicyVersion: (eventType: string, data: {
    enabled: boolean;
    titleTemplate: string;
    messageTemplate: string;
    priority: 'LOW' | 'NORMAL' | 'HIGH' | 'URGENT';
    channels: Array<'IN_APP' | 'REALTIME' | 'WEB_PUSH'>;
    recipientResolvers: string[];
    batching: 'IMMEDIATE' | 'DAILY';
    changeReason: string;
  }) => api.post(`/notifications/admin/policies/${eventType}/versions`, data, { headers }),
  getPreferences: () => api.get('/notifications/settings/preferences', { headers }),
  updatePreferences: (data: { webPushEnabled: boolean; mutedCategories: string[]; lowPriorityDelivery: 'IMMEDIATE' | 'DAILY' }) =>
    api.put('/notifications/settings/preferences', data, { headers }),
  registerDevice: (data: { endpoint: string; keys: { p256dh: string; auth: string }; deviceLabel?: string }) =>
    api.post('/notifications/settings/devices', data, { headers }),
  disableDevice: (deviceId: string) => api.delete(`/notifications/settings/devices/${deviceId}`, { headers }),
  disableAllDevices: () => api.delete('/notifications/settings/devices', { headers }),
});
export const notificationsAPI = notificationClient();
export const createScopedNotificationsAPI = (userId: string) => createPrivateClient(userId, async () => {
  const response = await authAPI.getMe(userId, recoveryReadTimeout);
  return { userId: response.data.data?.id, sessionId: response.data.session?.id };
}, notificationClient);

export const supportTicketsAPI = {
  getContext: () => api.get('/support-tickets/context'),
  list: (params?: Record<string, string | number | undefined>, signal?: AbortSignal) => api.get('/support-tickets', { params, signal, timeout: 30_000 }),
  get: (id: string) => api.get(`/support-tickets/${id}`),
  create: (data: {
    title: string;
    type: string;
    impact: string;
    workaroundExists: boolean;
    reportedWorkspace?: string | null;
    reportedFeature?: string | null;
    originRoute: string;
    description?: string;
    steps?: string;
    expectedResult?: string;
    stagedAttachmentTokens?: string[];
    sensitiveEvidenceConsent: boolean;
    sensitiveEvidenceSnapshot?: Record<string, unknown> | null;
    diagnosticSnapshot: Record<string, unknown>;
  }, idempotencyKey: string) => api.post('/support-tickets', data, {
    headers: { 'x-idempotency-key': idempotencyKey },
  }),
  stageAttachment: (data: FormData) =>
    api.post('/support-tickets/attachments/stage', data, { headers: { 'Content-Type': 'multipart/form-data' } }),
  addEntry: (id: string, body: string) => api.post(`/support-tickets/${id}/entries`, { body }),
  assignParticipant: (id: string, data: { userId: string; role: 'HANDLER' | 'COLLABORATOR' | 'WATCHER'; reason: string }) =>
    api.post(`/support-tickets/${id}/participants`, data),
  setPriority: (id: string, priority: string, reason: string) =>
    api.put(`/support-tickets/${id}/priority`, { priority, reason }),
  setStatus: (id: string, status: string, reason: string) =>
    api.put(`/support-tickets/${id}/status`, { status, reason }),
  markDuplicate: (id: string, canonicalTicketId: string, reason: string) =>
    api.post(`/support-tickets/${id}/duplicate`, { canonicalTicketId, reason }),
  reopen: (id: string, reason: string) => api.post(`/support-tickets/${id}/reopen`, { reason }),
  uploadAttachment: (id: string, data: FormData) =>
    api.post(`/support-tickets/${id}/attachments`, data, { headers: { 'Content-Type': 'multipart/form-data' } }),
  updateTranscript: (id: string, entryId: string, transcript: string) =>
    api.put(`/support-tickets/${id}/entries/${entryId}/transcript`, { transcript }),
  previewDiagnosticBundle: (id: string) => api.post(`/support-tickets/${id}/diagnostic-bundles/preview`),
  confirmDiagnosticBundle: (id: string, bundleId: string, data: { sensitiveAttachmentIds: string[]; reason: string }) =>
    api.post(`/support-tickets/${id}/diagnostic-bundles/${bundleId}/confirm`, data),
  diagnosticBundleDownloadUrl: (id: string, bundleId: string, format: 'markdown' | 'json') =>
    `${API_ORIGIN}/api/support-tickets/${id}/diagnostic-bundles/${bundleId}/download?format=${format}`,
  getSlaPolicies: () => api.get('/support-tickets/admin/sla-policies'),
  createSlaPolicy: (data: { calendar: Record<string, unknown>; targets: Record<string, unknown>; changeReason: string }) =>
    api.post('/support-tickets/admin/sla-policies', data),
  redactEntry: (id: string, entryId: string, reason: string) =>
    api.post(`/support-tickets/${id}/entries/${entryId}/redact`, { reason }),
  redactAttachment: (id: string, attachmentId: string, reason: string) =>
    api.post(`/support-tickets/${id}/attachments/${attachmentId}/redact`, { reason }),
  placeLegalHold: (id: string, reason: string) => api.post(`/support-tickets/${id}/legal-holds`, { reason }),
  releaseLegalHold: (id: string, holdId: string, reason: string) =>
    api.post(`/support-tickets/${id}/legal-holds/${holdId}/release`, { reason }),
};

export const systemRecoveryAPI = {
  getEnvironment: (request?: Pick<AxiosRequestConfig, 'signal'>) => api.get('/system-recovery/environment', request),
  getState: () => api.get('/system-recovery'),
  createBackup: (data: { packageType: 'COMPLETE' | 'SANITIZED_TEST'; adminPassword: string; passphrase: string }) =>
    api.post('/system-recovery/backups', data),
  downloadBackup: (id: string, adminPassword: string) =>
    api.post(`/system-recovery/${id}/download`, { adminPassword }, { responseType: 'blob' }),
  uploadBackup: (data: FormData) =>
    api.post('/system-recovery/uploads', data, { headers: { 'Content-Type': 'multipart/form-data' } }),
  approveRestore: (id: string, adminPassword: string) =>
    api.post(`/system-recovery/${id}/approve`, { adminPassword }),
  restore: (id: string, data: {
    adminPassword: string;
    passphrase: string;
    confirmationPhrase: string;
    breakGlassReason?: string;
  }) => api.post(`/system-recovery/${id}/restore`, data),
};

export const shipmentStatementOperationsAPI = {
  getState: () => api.get('/shipment-statement-operations'),
  transition: (data: {
    action: 'PAUSE_PLANNED' | 'PAUSE_INCIDENT' | 'RESUME';
    reason: string;
    adminPassword: string;
    expectedRevision: number;
  }) => api.post('/shipment-statement-operations/transitions', data),
};

// Users API
export type NewUserPersonnel = {
  kind: 'DIRECT_HIRE' | 'EXCEPTIONAL';
  nationalCode: string;
  employeeNumber: string;
  positionId: string;
  effectiveFrom: string;
  status: 'ACTIVE' | 'PLANNED';
  sourceCategory: string;
  reason: string;
  confirmDuplicate: boolean;
};

export const usersAPI = {
  getPersonnelRegistrationAccess: () => api.get('/users/personnel-registration/access'),
  getUsers: (page = 1, limit = 10, filters: { search?: string; departmentId?: string; role?: string; status?: string } = {}) => {
    const params = new URLSearchParams({ page: String(page), limit: String(limit) });
    Object.entries(filters).forEach(([key, value]) => { if (value) params.set(key, value); });
    return api.get(`/users?${params.toString()}`);
  },
  
  getUser: (id: string) => api.get(`/users/${id}`),
  
  createUser: (userData: {
    email: string;
    username: string;
    password: string;
    firstName: string;
    lastName: string;
    phone?: string;
    role?: string;
    departmentId?: string;
    isActive?: boolean;
    personnelMode?: 'none' | 'existing' | 'create';
    newPersonnel?: NewUserPersonnel;
    personnelId?: string;
    workspacePermissions?: Array<{
      workspace: string;
      permissionLevel: string;
      expiresAt?: string;
    }>;
    featurePermissions?: Array<{
      workspace: string;
      feature: string;
      permissionLevel: string;
      expiresAt?: string;
    }>;
  }) => api.post('/users', userData),
  
  updateUser: (id: string, userData: any) =>
    api.put(`/users/${id}`, userData),
  
  deleteUser: (id: string, confirmationUsername: string) =>
    api.delete(`/users/${id}`, { data: { confirmationUsername } }),
  getAuthentication: (id: string, params?: any) => api.get(`/users/${id}/authentication`, { params }),
  revokeUserSession: (id: string, sessionId: string, reason: string) => api.post(`/users/${id}/sessions/${sessionId}/revoke`, { reason }),
  revokeAllUserSessions: (id: string, reason: string) => api.post(`/users/${id}/sessions/revoke-all`, { reason }),
  resetPassword: (id: string, data: { temporaryPassword: string; adminPassword: string; requireChange?: boolean }) => api.post(`/users/${id}/reset-password`, data),
  getErasurePreview: (id: string) => api.get(`/users/${id}/erasure-preview`),
  eraseUser: (id: string, data: { reason: string; adminPassword: string }) => api.post(`/users/${id}/erase`, data),
  attributeCreator: (id: string, data: { creatorId: string; reason: string }) => api.post(`/users/${id}/creator-attribution`, data),
  previewBulk: (data: any) => api.post('/users/bulk/preview', data),
  executeBulk: (data: any) => api.post('/users/bulk/execute', data),
};

export const personnelAPI = {
  getPersonnel: (params?: { includeInactive?: boolean; search?: string; departmentId?: string }) =>
    api.get('/personnel', { params }),
  getPerson: (id: string) => api.get(`/personnel/${id}`),
};

export const hrAPI = {
  getDashboard: () => api.get('/hr/dashboard'),
  getFoundation: (params?: { dependencyAt?: string }) => api.get('/hr/foundation', { params }),
  getOperationalReference: (surface: 'personnel' | 'recruitment') => api.get(`/hr/operational-reference/${surface}`),
  getPositions: (params?: { filter?: string; dependencyAt?: string }) => api.get('/hr/positions', { params }),
  getPositionCapacitySummary: (params?: { dependencyAt?: string }) => api.get('/hr/positions/capacity-summary', { params }),
  getPositionHistory: (id: string) => api.get(`/hr/positions/${id}/history`),
  changePositionCapacity: (id: string, data: any) => api.post(`/hr/positions/${id}/capacity-changes`, data),
  getFoundationDependencies: (entityType: string, id: string, params?: { purpose?: 'deletion' }) => api.get(`/hr/foundation/${entityType}/${id}/dependencies`, { params }),
  getFoundationDetail: (entityType: string, id: string) => api.get(`/hr/foundation/${entityType}/${id}/detail`),
  changeFoundationLifecycle: (entityType: string, id: string, data: any) => api.post(`/hr/foundation/${entityType}/${id}/lifecycle`, data),
  permanentlyDeleteFoundation: (entityType: string, id: string, data: any) => api.delete(`/hr/foundation/${entityType}/${id}/permanent`, { data }),
  createOrganizationalUnit: (data: any) => api.post('/hr/organizational-units', data),
  updateOrganizationalUnit: (id: string, data: any) => api.put(`/hr/organizational-units/${id}`, data),
  createWorkplace: (data: any) => api.post('/hr/workplaces', data),
  updateWorkplace: (id: string, data: any) => api.put(`/hr/workplaces/${id}`, data),
  createCostCenter: (data: any) => api.post('/hr/cost-centers', data),
  updateCostCenter: (id: string, data: any) => api.put(`/hr/cost-centers/${id}`, data),
  createJob: (data: any) => api.post('/hr/jobs', data),
  updateJob: (id: string, data: any) => api.put(`/hr/jobs/${id}`, data),
  createPosition: (data: any) => api.post('/hr/positions', data),
  updatePosition: (id: string, data: any) => api.put(`/hr/positions/${id}`, data),
  getPersonnel: (params?: any) => api.get('/hr/personnel', { params }),
  resolvePersonnelOrigin: (origin: string) => api.get('/hr/personnel-origin', { params: { origin } }),
  getPersonnelWorkSchedule: (id: string) => api.get(`/hr/personnel/${id}/work-schedule`),
  archivePersonnel: (id: string, data: { reason: string; effectiveDate: string }) => api.post(`/hr/personnel/${id}/archive`, data),
  restorePersonnel: (id: string, reason: string) => api.post(`/hr/personnel/${id}/restore`, { reason }),
  getPersonnelDeletionPreview: (id: string) => api.get(`/hr/personnel/${id}/deletion-preview`),
  permanentlyDeletePersonnel: (id: string, data: any) => api.post(`/hr/personnel/${id}/permanent-delete`, data),
  createExceptionalPersonnel: (data: any) => api.post('/hr/personnel/exceptional', data),
  getPersonnelIdentity: (id: string) => api.get(`/hr/personnel/${id}/identity`),
  updatePersonnel: (id: string, data: any) => api.put(`/hr/personnel/${id}`, data),
  updatePersonnelWorkSchedule: (id: string, data: any) => api.put(`/hr/personnel/${id}/work-schedule`, data),
  createRelationship: (personnelId: string, data: any) => api.post(`/hr/personnel/${personnelId}/relationships`, data),
  updateRelationshipStatus: (id: string, data: any) => api.put(`/hr/relationships/${id}/status`, data),
  createAssignment: (relationshipId: string, data: any) => api.post(`/hr/relationships/${relationshipId}/assignments`, data),
  transferPrimaryAssignment: (relationshipId: string, data: any) => api.post(`/hr/relationships/${relationshipId}/transfer-primary`, data),
  updateAssignmentPerformanceContext: (id: string, data: any) => api.post(`/hr/assignments/${id}/performance-context`, data),
  cancelAssignment: (id: string, data: { reason: string }) => api.post(`/hr/assignments/${id}/cancel`, data),
  endAssignment: (id: string, data: { effectiveTo: string; reason: string }) => api.post(`/hr/assignments/${id}/end`, data),
  getSupervisorCandidates: (params: any) => api.get('/hr/supervisor-candidates', { params }),
  getMigrationPreview: () => api.get('/hr/migration/preview'),
  getMigrationRecords: (category: string) => api.get(`/hr/migration/records/${encodeURIComponent(category)}`),
  applyMigration: (data: any) => api.post('/hr/migration/apply', data),
  getMigrationReconciliation: (params?: Record<string, string | boolean | undefined>) => api.get('/hr/migration/reconciliation', { params }),
  reviewMigrationReconciliation: (id: string, data: { outcome: string; reason: string }) => api.post(`/hr/migration/reconciliation/${encodeURIComponent(id)}/reviews`, data),
  previewHrRedesignBackfill: () => api.get('/hr/migration/redesign-preview'),
  applyHrRedesignBackfill: () => api.post('/hr/migration/redesign-backfill'),
};

export const externalVehicleAssignmentsAPI = {
  list: () => api.get('/dispatch-master-data/external/driver-vehicle-assignments'),
  preview: (data: any) => api.post('/dispatch-master-data/external/driver-vehicle-assignments/preview', data),
  assign: (data: any) => api.post('/dispatch-master-data/external/driver-vehicle-assignments', data),
  end: (id: string, data: any) => api.post(`/dispatch-master-data/external/driver-vehicle-assignments/${id}/end`, data),
  updatePlan: (id: string, data: any) => api.put(`/dispatch-master-data/external/driver-vehicle-assignment-plans/${id}`, data),
  cancelPlan: (id: string, data: any) => api.post(`/dispatch-master-data/external/driver-vehicle-assignment-plans/${id}/cancel`, data),
  executePlan: (id: string, data: any) => api.post(`/dispatch-master-data/external/driver-vehicle-assignment-plans/${id}/execute`, data),
};
const biometricDriverPath = (key: string) => key.startsWith('external:') ? `external-drivers/${encodeURIComponent(key.slice(9))}` : `internal-drivers/${encodeURIComponent(key)}`;

export const dispatchMasterDataAPI = {
  getInternalDrivers: (params?: { at?: string }) => api.get('/dispatch-master-data/internal-drivers', { params }),
  getPersonnelDriverEligibility: (personnelId: string, params?: { at?: string }) => api.get(`/dispatch-master-data/internal-drivers/personnel/${personnelId}`, { params }),
  createInternalDriver: (data: any) => api.post('/dispatch-master-data/internal-drivers', data),
  transitionInternalDriverEligibility: (id: string, data: any) => api.post(`/dispatch-master-data/internal-drivers/${id}/eligibility`, data),
  getVehicleOperationsDrivers: (params?: { at?: string }) => api.get('/dispatch-master-data/vehicle-operations/internal-drivers', { params }),
  updateInternalDrivingProfile: (id: string, data: any) => api.put(`/dispatch-master-data/internal-drivers/${id}/profile`, data),
  transitionInternalDrivingProfile: (id: string, data: any) => api.post(`/dispatch-master-data/internal-drivers/${id}/profile-status`, data),
  getCompanyVehicles: (params?: { archived?: 'exclude' | 'include' | 'only' }) => api.get('/dispatch-master-data/company-vehicles', { params }),
  createCompanyVehicle: (data: any) => api.post('/dispatch-master-data/company-vehicles', data),
  changeCompanyVehiclePlate: (id: string, data: any) => api.post(`/dispatch-master-data/company-vehicles/${id}/plates`, data),
  transitionCompanyVehicleStatus: (id: string, data: any) => api.post(`/dispatch-master-data/company-vehicles/${id}/status`, data),
  deleteCompanyVehicleDraft: (id: string, reason?: string) => api.delete(`/dispatch-master-data/company-vehicles/${id}`, { data: { reason } }),
  getDriverPersonnelCandidates: () => api.get('/dispatch-master-data/vehicle-operations/personnel-candidates'),
  endInternalDriverActivity: (id: string, data: any) => api.post(`/dispatch-master-data/internal-drivers/${id}/end-activity`, data),
  updateCompanyVehicle: (id: string, data: any) => api.put(`/dispatch-master-data/company-vehicles/${id}`, data),
  getVehicleAssignments: () => api.get('/dispatch-master-data/driver-vehicle-assignments'),
  previewVehicleAssignment: (data: any) => api.post('/dispatch-master-data/driver-vehicle-assignments/preview', data),
  endVehicleAssignment: (id: string, data: any) => api.post(`/dispatch-master-data/driver-vehicle-assignments/${id}/end`, data),
  updateVehicleAssignmentPlan: (id: string, data: any) => api.put(`/dispatch-master-data/driver-vehicle-assignment-plans/${id}`, data),
  cancelVehicleAssignmentPlan: (id: string, data: any) => api.post(`/dispatch-master-data/driver-vehicle-assignment-plans/${id}/cancel`, data),
  executeVehicleAssignmentPlan: (id: string, data: any) => api.post(`/dispatch-master-data/driver-vehicle-assignment-plans/${id}/execute`, data),
  assignCompanyVehicle: (data: any) => api.post('/dispatch-master-data/driver-vehicle-assignments', data),
  getExternalDriverEligibility: (id: string) => api.get(`/dispatch-master-data/external-drivers/${id}/eligibility`),
  updateExternalDriver: (id: string, data: any) => api.put(`/dispatch-master-data/external-drivers/${id}`, data),
  updateExternalVehicle: (id: string, data: any) => api.put(`/dispatch-master-data/external-vehicles/${id}`, data),
  getExternalRegistry: (params?: { archived?: 'exclude' | 'include' | 'only' }) => api.get('/dispatch-master-data/external-registry', { params }),
  createExternalDriver: (data: any) => api.post('/dispatch-master-data/external-drivers', data),
  createExternalVehicle: (data: any) => api.post('/dispatch-master-data/external-vehicles', data),
  recordExternalDriverDocument: (id: string, data: any) => api.post(`/dispatch-master-data/external-drivers/${id}/documents`, data),
  recordExternalVehicleDocument: (id: string, data: any) => api.post(`/dispatch-master-data/external-vehicles/${id}/documents`, data),
  changeExternalVehiclePlate: (id: string, data: any) => api.post(`/dispatch-master-data/external-vehicles/${id}/plates`, data),
  transitionExternalDriverStatus: (id: string, data: any) => api.post(`/dispatch-master-data/external-drivers/${id}/status`, data),
  transitionExternalVehicleStatus: (id: string, data: any) => api.post(`/dispatch-master-data/external-vehicles/${id}/status`, data),
  deleteExternalDriverDraft: (id: string, reason: string) => api.delete(`/dispatch-master-data/external-drivers/${id}`, { data: { reason } }),
  deleteExternalVehicleDraft: (id: string, reason: string) => api.delete(`/dispatch-master-data/external-vehicles/${id}`, { data: { reason } }),
};

// Posts API
export const postsAPI = {
  getPosts: (page = 1, limit = 10, published?: boolean) => {
    const params = new URLSearchParams({
      page: page.toString(),
      limit: limit.toString(),
    });
    if (published !== undefined) {
      params.append('published', published.toString());
    }
    return api.get(`/posts?${params.toString()}`);
  },
  
  getPost: (id: string) => api.get(`/posts/${id}`),
  
  createPost: (postData: { title: string; content: string; published?: boolean }) =>
    api.post('/posts', postData),
  
  updatePost: (id: string, postData: any) =>
    api.put(`/posts/${id}`, postData),
  
  deletePost: (id: string) => api.delete(`/posts/${id}`),
};

// Orders API
export const ordersAPI = {
  getOrders: (page = 1, limit = 10, status?: string) => {
    const params = new URLSearchParams({
      page: page.toString(),
      limit: limit.toString(),
    });
    if (status) {
      params.append('status', status);
    }
    return api.get(`/orders?${params.toString()}`);
  },
  
  getOrder: (id: string) => api.get(`/orders/${id}`),
  
  createOrder: (orderData: { total: number }) =>
    api.post('/orders', orderData),
  
  updateOrderStatus: (id: string, status: string) =>
    api.put(`/orders/${id}/status`, { status }),
  
  deleteOrder: (id: string) => api.delete(`/orders/${id}`),
};

// Dashboard API
export const dashboardAPI = {
  getStats: (request?: Pick<AxiosRequestConfig, 'signal'>) => api.get('/dashboard/stats', request),
  getProfile: (request?: Pick<AxiosRequestConfig, 'signal'>) => api.get('/dashboard/profile', request),
  getRouteAvailability: (path: string, request?: Pick<AxiosRequestConfig, 'signal'>) =>
    api.get('/dashboard/route-availability', { ...request, params: { path } }),
  getActionAvailability: (workspace: string) => api.get('/dashboard/action-availability', { params: { workspace } }),
};

// Workspace Permissions API
export const workspacePermissionsAPI = {
  getUserWorkspaces: (expectedActorId?: string) => api.get('/workspace-permissions/user-workspaces', {
    headers: expectedActorId ? { 'x-sabalan-expected-user': expectedActorId } : undefined,
  }),
  getUserPermissions: (params?: { page?: number; limit?: number; userId?: string; workspace?: string }) =>
    api.get('/workspace-permissions', { params }),
  getRolePermissions: (params?: { role?: string; workspace?: string }) =>
    api.get('/workspace-permissions/role-permissions', { params }),
  createUserPermission: (data: any) => api.post('/workspace-permissions', data),
  updateUserPermission: (id: string, data: any) => api.put(`/workspace-permissions/${id}`, data),
  deleteUserPermission: (id: string) => api.delete(`/workspace-permissions/${id}`),
  createRolePermission: (data: any) => api.post('/workspace-permissions/role-permissions', data),
  updateRolePermission: (id: string, data: any) => api.put(`/workspace-permissions/role-permissions/${id}`, data),
  deleteRolePermission: (id: string) => api.delete(`/workspace-permissions/role-permissions/${id}`),
};

// Departments API
export const createDepartmentsAPI = (api: RequestClient) => ({
  getDepartments: () => api.get('/departments'),
  getDepartment: (id: string) => api.get(`/departments/${id}`),
  createDepartment: (data: any) => api.post('/departments', data),
  updateDepartment: (id: string, data: any) => api.put(`/departments/${id}`, data),
  deleteDepartment: (id: string) => api.delete(`/departments/${id}`),
});
export const departmentsAPI = createDepartmentsAPI(api);

// Sales Workspace API
export const salesAPI = {
  getCommercialSettings: () => api.get('/sales/commercial-settings'),
  updateCommercialSettings: (expiryDays: number) => api.put('/sales/commercial-settings', { expiryDays }),
  renewContract: (id: string, reason: string) => api.post(`/sales/contracts/${id}/renew`, { reason }),
  // Contracts
  getContracts: (params?: { page?: number; limit?: number; status?: string; departmentId?: string; search?: string; lifecycleView?: 'active' | 'inactive' }) =>
    api.get('/sales/contracts', { params }),
  
  getContract: (id: string) => api.get(`/sales/contracts/${id}`),

  getContractProductGraph: (id: string) =>
    api.get(`/sales/contracts/${id}/product-graph`),

  executeContractProductGraphCommand: (
    id: string,
    command: unknown,
    editSession: {
      draftId: string;
      browserSessionId: string;
      leaseToken: string;
      baseRevision: number;
    }
  ) => api.post(`/sales/contracts/${id}/product-graph/commands`, command, {
    headers: {
      'x-contract-draft-id': editSession.draftId,
      'x-contract-browser-session-id': editSession.browserSessionId,
      'x-contract-lease-token': editSession.leaseToken,
      'x-contract-base-revision': String(editSession.baseRevision)
    }
  }),

  migrateLegacyContractProductGraph: (
    id: string,
    editSession: {
      draftId: string;
      browserSessionId: string;
      leaseToken: string;
      baseRevision: number;
    }
  ) => api.post(`/sales/contracts/${id}/product-graph/migrate`, {}, {
    headers: {
      'x-contract-draft-id': editSession.draftId,
      'x-contract-browser-session-id': editSession.browserSessionId,
      'x-contract-lease-token': editSession.leaseToken,
      'x-contract-base-revision': String(editSession.baseRevision)
    }
  }),
  
  createContract: (contractData: any, editSession?: {
    draftId: string;
    browserSessionId: string;
    leaseToken: string;
    baseRevision: number;
  }) => api.post('/sales/contracts', contractData, editSession ? {
    headers: {
      'x-contract-draft-id': editSession.draftId,
      'x-contract-browser-session-id': editSession.browserSessionId,
      'x-contract-lease-token': editSession.leaseToken,
      'x-contract-base-revision': String(editSession.baseRevision)
    }
  } : undefined),
  getSellerProductHistory: () => api.get('/sales/contracts/product-history'),
  acquireContractEditSession: (draftId: string, data: {
    contractId?: string | null;
    browserSessionId: string;
    schemaVersion: number;
    baseRevision: number;
    takeover?: boolean;
  }) => api.post(`/sales/contract-edit-sessions/${encodeURIComponent(draftId)}/acquire`, data),
  discoverContractCreationDraft: (browserSessionId: string) =>
    api.post('/sales/contract-edit-sessions/creation-draft/discover', { browserSessionId }),
  heartbeatContractEditSession: (draftId: string, data: {
    browserSessionId: string;
    leaseToken: string;
    baseRevision: number;
  }) => api.post(`/sales/contract-edit-sessions/${encodeURIComponent(draftId)}/heartbeat`, data),
  discardContractCreationDraft: (draftId: string) =>
    api.post(`/sales/contract-edit-sessions/${encodeURIComponent(draftId)}/discard`),
  checkpointContractRecovery: (draftId: string, data: {
    browserSessionId: string;
    leaseToken: string;
    schemaVersion: number;
    baseRevision: number;
    recovery: unknown;
  }) => api.put(`/sales/contract-edit-sessions/${encodeURIComponent(draftId)}/recovery`, data),
  releaseContractEditSession: (draftId: string, data: {
    browserSessionId: string;
    leaseToken: string;
    baseRevision: number;
  }) => api.delete(`/sales/contract-edit-sessions/${encodeURIComponent(draftId)}`, { data }),

  updateContract: (id: string, contractData: any, editSession?: {
    draftId: string;
    browserSessionId: string;
    leaseToken: string;
    baseRevision: number;
  }) => api.put(`/sales/contracts/${id}`, contractData, editSession ? {
    headers: {
      'x-contract-draft-id': editSession.draftId,
      'x-contract-browser-session-id': editSession.browserSessionId,
      'x-contract-lease-token': editSession.leaseToken,
      'x-contract-base-revision': String(editSession.baseRevision)
    }
  } : undefined),
  
  approveContract: (id: string, note?: string, commercialRevision?: number) => api.put(`/sales/contracts/${id}/approve`, { note, ...(commercialRevision === undefined ? {} : { commercialRevision }) }),
  
  rejectContract: (id: string, note?: string) => api.put(`/sales/contracts/${id}/reject`, { note }),
  
  signContract: (id: string, note?: string) => api.put(`/sales/contracts/${id}/sign`, { note }),
  
  printContract: (id: string, note?: string) => api.put(`/sales/contracts/${id}/print`, { note }),

  reassignResponsibleSeller: (id: string, sellerId: string, reason?: string) =>
    api.put(`/sales/contracts/${id}/responsible-seller`, { sellerId, reason }),

  assignLegacyRealizedCredit: (id: string, sellerId: string, reason: string) =>
    api.put(`/sales/contracts/${id}/legacy-realized-credit`, { sellerId, reason }),

  getContractPdf: (contractId: string, params?: { fresh?: boolean; variant?: 'original' | 'summary' }) =>
    api.get(`/sales/contracts/${contractId}/pdf`, { params }),

  downloadContractPdf: (contractId: string, params?: { fresh?: boolean; variant?: 'original' | 'summary' }) =>
    api.get(`/sales/contracts/${contractId}/pdf`, {
      params: { ...params, download: true },
      responseType: 'blob'
    }),
  
  deleteContract: (id: string) => api.delete(`/sales/contracts/${id}`),
  
  // Dashboard
  getSalesStats: () => api.get('/sales/dashboard/stats'),
  
  // Deliveries
  getDeliveries: (contractId: string) => api.get(`/sales/contracts/${contractId}/deliveries`),
  
  createDelivery: (contractId: string, deliveryData: any) => api.post(`/sales/contracts/${contractId}/deliveries`, deliveryData),
  
  // Payments
  getPayments: (contractId: string) => api.get(`/sales/contracts/${contractId}/payments`),
  
  createPayment: (contractId: string, paymentData: any) => api.post(`/sales/contracts/${contractId}/payments`, paymentData),
  
  // Digital confirmation
  getCancellationNotice: (contractId: string) => api.get(`/sales/contracts/${contractId}/cancellation-notice`),
  retryCancellationNotice: (contractId: string, phoneNumber?: string) => api.post(`/sales/contracts/${contractId}/cancellation-notice/retry`, { phoneNumber }),
  sendForConfirmation: (contractId: string) =>
    api.post(`/sales/contracts/${contractId}/send-for-confirmation`),

  resendConfirmation: (contractId: string, phoneNumber?: string) =>
    api.post(`/sales/contracts/${contractId}/resend-confirmation`, { phoneNumber }),

  getConfirmationStatus: (contractId: string) =>
    api.get(`/sales/contracts/${contractId}/confirmation-status`),

  getConfirmationRecipients: (contractId: string) =>
    api.get(`/sales/contracts/${contractId}/confirmation-recipients`),

  cancelContract: (contractId: string) =>
    api.post(`/sales/contracts/${contractId}/cancel`),

  reactivateContract: (contractId: string, reason: string, expectedRevision: number) =>
    api.post(`/sales/contracts/${contractId}/reactivate`, { reason, expectedRevision }),
  
  // Contract Items
  createContractItem: (contractId: string, itemData: any) => api.post(`/sales/contracts/${contractId}/items`, itemData),
  
  // Products
  getProducts: (params?: any) => api.get('/products', { params }),
  
  getProduct: (id: string) => api.get(`/products/${id}`),
  
  createProduct: (productData: any) => api.post('/products', productData),
  
  updateProduct: (id: string, productData: any) => api.put(`/products/${id}`, productData),
  
  deleteProduct: (id: string) => api.delete(`/products/${id}`),
  
  // Excel Import/Export
  downloadProductTemplate: () => api.get('/products/template', { responseType: 'blob' }),
  previewProductImport: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/products/import/preview', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },
  applyProductImport: (importId: string) => api.post('/products/import/apply', { importId }),
  importProducts: (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post('/products/import', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },
  exportProducts: (params?: any) => api.get('/products/export', { 
    params, 
    responseType: 'blob' 
  }),

  uploadImage: (file: File) => {
    const formData = new FormData();
    formData.append('image', file);
    return api.post('/uploads/images', formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },
  
  // Departments
  getDepartments: () => api.get('/departments'),
  
  // Contract Number Generation
  getNextContractNumber: () => api.get('/sales/contracts/next-number'),

  // Contract discount ranges
  getDiscountRanges: (params?: { activeOnly?: boolean }) => api.get('/sales/discount-ranges', { params }),
  createDiscountRange: (data: any) => api.post('/sales/discount-ranges', data),
  updateDiscountRange: (id: string, data: any) => api.put(`/sales/discount-ranges/${id}`, data),
  deleteDiscountRange: (id: string) => api.delete(`/sales/discount-ranges/${id}`),
};

export type CrmCustomerOption = {
  id: string;
  firstName: string;
  lastName: string;
  companyName: string | null;
  customerType: string;
  status: string;
  trustCategory: 'NORMAL' | 'SPECIAL';
  isBlacklisted: boolean;
  isLocked: boolean;
  ownerUserId: string | null;
  ownerUser: { id: string; firstName: string | null; lastName: string | null; username: string } | null;
  phone: string | null;
  profileReady?: boolean;
};

export type FirstSaleCustomer = {
  id: string;
  name: string;
  firstName: string;
  lastName: string;
  customerType: string;
  activityCategory: 'BUILDER' | 'ARCHITECT' | 'NONE' | null;
  phone: string | null;
  relationshipStage: 'IDENTIFIED' | 'POTENTIAL' | 'NEGOTIATING' | 'READY_TO_BUY' | 'ACTUAL_CUSTOMER' | null;
  profileReady: boolean;
};

export type FirstSaleCustomerProfile = {
  firstName: string;
  lastName: string;
  customerType: 'Individual' | 'Company' | 'Government';
  activityCategory: NonNullable<FirstSaleCustomer['activityCategory']>;
};

type CrmFollowUpContact = Pick<CrmCustomerOption, 'id' | 'firstName' | 'lastName' | 'companyName'>;
export type CrmCustomerLookup = CrmFollowUpContact & Pick<CrmCustomerOption, 'phone'>;

const currentContractPotentialProject = () => {
  if (typeof window === 'undefined' || window.location.pathname.replace(/\/$/, '') !== '/dashboard/sales/contracts/create') return undefined;
  return new URLSearchParams(window.location.search).get('potentialProjectId') || undefined;
};

// CRM Workspace API
export const createCrmAPI = (api: RequestClient) => ({
  // Customers
  getCustomers: (params?: { page?: number; limit?: number; search?: string; status?: string; customerType?: string; trustCategory?: string; ownership?: string; isBlacklisted?: boolean; isLocked?: boolean; view?: 'directory' }, signal?: AbortSignal) =>
    api.get('/crm/customers', { params, signal }),

  getCustomerOptions: (params: { search?: string; id?: string; limit?: number; customerType?: string; purpose?: 'contract' | 'first-sale' }, signal?: AbortSignal) =>
    api.get<{ success: boolean; data: CrmCustomerOption[] }>('/crm/customer-options', {
      params: { ...params, potentialProjectId: params.id ? currentContractPotentialProject() : undefined }, signal,
    }),

  getFollowUpContactOptions: (params: { search?: string; id?: string }, signal?: AbortSignal) =>
    api.get<{ success: boolean; data: CrmCustomerLookup[] }>('/crm/customer-options', {
      params: { ...params, purpose: 'follow-up' }, signal,
    }),

  getFirstSaleCustomer: (id: string, signal?: AbortSignal) =>
    api.get<{ success: boolean; data: FirstSaleCustomer }>(`/crm/first-sale-customers/${encodeURIComponent(id)}`, {
      params: { potentialProjectId: currentContractPotentialProject() }, signal,
    }),

  completeFirstSaleCustomer: (id: string, profile: FirstSaleCustomerProfile) =>
    api.put<{ success: boolean; data: FirstSaleCustomer }>(`/crm/first-sale-customers/${encodeURIComponent(id)}`, profile, {
      params: { potentialProjectId: currentContractPotentialProject() },
    }),

  getCustomerOwners: () => api.get('/crm/customer-owners'),
  getSellers: () => api.get('/crm/sellers'),
  
  getCustomer: (id: string, signal?: AbortSignal) => api.get(`/crm/customers/${id}`, {
    params: { potentialProjectId: currentContractPotentialProject() }, signal,
  }),

  createProspectiveContact: (payload: { name: string; phone: string }) =>
    api.post<{ success: true; data: { id: string; name: string; phone: string; relationshipStage: 'IDENTIFIED' } }>(
      '/crm/prospective-contacts', payload,
    ),

  checkDuplicateCustomer: (payload: { nationalCode?: string | null; phoneNumbers?: Array<{ number?: string | null }> }) =>
    api.post('/crm/customers/duplicate-check', payload),
  
  createCustomer: (customerData: any) => api.post('/crm/customers', customerData),

  createPartnerContractCustomer: (command: any) => api.post('/crm/partner/contract-customers', command, {
    headers: { 'X-Correlation-Id': command.correlationId },
  }),

  addPartnerContractProject: (customerId: string, command: any) =>
    api.post(`/crm/partner/contract-customers/${encodeURIComponent(customerId)}/projects`, command, {
      headers: { 'X-Correlation-Id': command.correlationId },
    }),

  findPartnerDuplicateCustomer: (payload: any) => api.post('/crm/partner/customer-duplicates/search', payload, {
    headers: { 'X-Correlation-Id': payload.correlationId },
  }),

  requestPartnerCustomerTransfer: (command: any) => api.post('/crm/partner/customer-transfers', command, {
    headers: { 'X-Correlation-Id': command.correlationId },
  }),

  cancelPartnerCustomerTransfer: (transferId: string, command: any) =>
    api.post(`/crm/partner/customer-transfers/${encodeURIComponent(transferId)}/cancel`, command, {
      headers: { 'X-Correlation-Id': command.correlationId },
    }),
  
  updateCustomer: (id: string, customerData: any) => api.put(`/crm/customers/${id}`, customerData),
  getCustomerCredit: (id: string) => api.get(`/crm/customers/${id}/credit`),
  updateCustomerCredit: (id: string, input: { trustCategory: 'NORMAL' | 'SPECIAL'; limitRials: string | null; policyVersion: number; reason: string }) =>
    api.put(`/crm/customers/${id}/credit`, input),

  assignCustomerOwner: (id: string, ownerUserId: string | null) =>
    api.put(`/crm/customers/${id}/owner`, { ownerUserId }),
  
  deleteCustomer: (id: string) => api.delete(`/crm/customers/${id}`),
  
  // Project Addresses
  addProjectAddress: (customerId: string, addressData: any) => 
    api.post(`/crm/customers/${customerId}/project-addresses`, addressData),
  updateProjectAddress: (customerId: string, addressId: string, addressData: any) => 
    api.put(`/crm/customers/${customerId}/project-addresses/${addressId}`, addressData),
  deleteProjectAddress: (customerId: string, addressId: string) => 
    api.delete(`/crm/customers/${customerId}/project-addresses/${addressId}`),
  
  // Phone Numbers
  addPhoneNumber: (customerId: string, phoneData: any) => 
    api.post(`/crm/customers/${customerId}/phone-numbers`, phoneData),
  updatePhoneNumber: (customerId: string, phoneId: string, phoneData: any) => 
    api.put(`/crm/customers/${customerId}/phone-numbers/${phoneId}`, phoneData),
  deletePhoneNumber: (customerId: string, phoneId: string) => 
    api.delete(`/crm/customers/${customerId}/phone-numbers/${phoneId}`),
  
  // Blacklist/Lock Management
  toggleBlacklist: (id: string) => api.put(`/crm/customers/${id}/blacklist`),
  toggleLock: (id: string) => api.put(`/crm/customers/${id}/lock`),
  
  // Contacts
  getContacts: (params?: { page?: number; limit?: number; customerId?: string }) =>
    api.get('/crm/contacts', { params }),
  
  getContact: (id: string) => api.get(`/crm/contacts/${id}`),
  
  createContact: (customerIdOrData: string | any, contactData?: any) => {
    if (typeof customerIdOrData === 'string') {
      return api.post(`/crm/customers/${customerIdOrData}/contacts`, contactData);
    }
    return api.post(`/crm/customers/${customerIdOrData.customerId}/contacts`, customerIdOrData);
  },
  
  updateContact: (customerIdOrId: string, contactIdOrData: string | any, contactData?: any) => {
    if (typeof contactIdOrData === 'string') {
      return api.put(`/crm/customers/${customerIdOrId}/contacts/${contactIdOrData}`, contactData);
    }
    return api.put(`/crm/contacts/${customerIdOrId}`, contactIdOrData);
  },
  
  deleteContact: (customerIdOrId: string, contactId?: string) => {
    if (contactId) {
      return api.delete(`/crm/customers/${customerIdOrId}/contacts/${contactId}`);
    }
    return api.delete(`/crm/contacts/${customerIdOrId}`);
  },
  
  // Leads
  getLeads: (params?: { page?: number; limit?: number; status?: string; assignedTo?: string }) =>
    api.get('/crm/leads', { params }),
  
  getLead: (id: string) => api.get(`/crm/leads/${id}`),
  
  createLead: (leadData: any) => api.post('/crm/leads', leadData),
  
  updateLead: (id: string, leadData: any) => api.put(`/crm/leads/${id}`, leadData),
  
  deleteLead: (id: string) => api.delete(`/crm/leads/${id}`),
  
  // Communications
  getCommunications: (params?: { page?: number; limit?: number; customerId?: string; contactId?: string }) =>
    api.get('/crm/communications', { params }),
  
  getCommunication: (id: string) => api.get(`/crm/communications/${id}`),
  
  createCommunication: (communicationData: any) => api.post('/crm/communications', communicationData),
  
  updateCommunication: (id: string, communicationData: any) => api.put(`/crm/communications/${id}`, communicationData),
  
  deleteCommunication: (id: string) => api.delete(`/crm/communications/${id}`),
  
  // Dashboard
  getCrmStats: () => api.get('/crm/dashboard'),

  // Potential Projects
  getPotentialProjects: (params?: any, signal?: AbortSignal, timeout?: number) => api.get('/crm/potential-projects', { params, signal, timeout }),
  getPotentialProject: (id: string) => api.get(`/crm/potential-projects/${id}`),
  createPotentialProject: (data: any) => api.post('/crm/potential-projects', data),
  updatePotentialProject: (id: string, data: any) => api.put(`/crm/potential-projects/${id}`, data),
  reassignPotentialProject: (id: string, data: { responsibleSellerId: string; reason: string }) =>
    api.put(`/crm/potential-projects/${id}/reassign`, data),

  // Follow-up reports and next actions
  getFollowUpContact: (id: string, signal?: AbortSignal) =>
    api.get<{ success: boolean; data: CrmFollowUpContact & Pick<FirstSaleCustomer, 'relationshipStage'> }>(
      `/crm/follow-up-contacts/${encodeURIComponent(id)}`, { signal }),
  getCancelledSaleRelationshipReviews: (params: { customerId?: string; page: number; limit: number }, signal?: AbortSignal) =>
    api.get<{ success: boolean; data: Array<CrmFollowUpContact & { relationshipStageVersion: number }>; pagination: { total: number } }>(
      '/crm/cancelled-sale-relationship-reviews', { params, signal }),
  applyCancelledSaleRelationshipReview: (customerId: string, data: {
    assessedStage: Exclude<FirstSaleCustomer['relationshipStage'], 'ACTUAL_CUSTOMER' | null>;
    relationshipStageVersion: number;
  }) => api.post<{ success: boolean }>(`/crm/cancelled-sale-relationship-reviews/${encodeURIComponent(customerId)}`, data),
  getFollowUps: (params?: { page?: number; limit?: number; customerId?: string; potentialProjectId?: string; review?: 'pending' }, signal?: AbortSignal) =>
    api.get('/crm/follow-ups', { params, signal }),
  getFollowUp: (id: string, signal?: AbortSignal) => api.get(`/crm/follow-ups/${encodeURIComponent(id)}`, { signal }),
  reviewFollowUp: (id: string, input: { revision: number; assessedStage?: import('@/lib/crmPipeline').CrmPreSaleRelationshipStage;
    applyToRelationship?: boolean; relationshipStageVersion?: number }) =>
    api.post(`/crm/follow-ups/${encodeURIComponent(id)}/reviews`, input),
  correctFollowUp: (id: string, input: { revision: number; text: string }) =>
    api.post(`/crm/follow-ups/${encodeURIComponent(id)}/corrections`, input),
  createFollowUp: (data: any) => api.post('/crm/follow-ups', data),
  stageFollowUpAttachment: (file: File) => {
    const data = new FormData();
    data.append('file', file);
    return api.post('/crm/follow-ups/attachments/stage', data, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  discardFollowUpAttachment: (token: string) => api.post('/crm/follow-ups/attachments/discard', { token }),
  withdrawFollowUpAttachment: (reportId: string, attachmentId: string, reason: string) =>
    api.post(`/crm/follow-ups/${encodeURIComponent(reportId)}/attachments/${encodeURIComponent(attachmentId)}/withdraw`, { reason }),
  getNextActions: (params?: any) => api.get('/crm/next-actions', { params }),
  completeNextAction: (id: string) => api.put(`/crm/next-actions/${id}/complete`),
});
export const crmAPI = createCrmAPI(api);

export const shipmentQuantityAPI = {
  getContract: (contractId: string, params?: { cutoff?: string; mode?: 'operational' | 'audit-known-at' }) =>
    api.get(`/shipment-quantities/contracts/${contractId}`, { params }),
  getCustomer: (customerId: string, params?: { cutoff?: string; mode?: 'operational' | 'audit-known-at' }) =>
    api.get(`/shipment-quantities/customers/${customerId}`, { params }),
};

export const dispatchCasesAPI = {
  list: (workspace: string, filters: { subjectId?: string; loadingId?: string } = {}) => api.get('/dispatch-cases', { params: { workspace, ...filters } }),
  detail: (workspace: string, id: string, filters: { subjectId?: string; loadingId?: string } = {}) => api.get(`/dispatch-cases/${id}`, { params: { workspace, ...filters } }),
};

// Inventory Workspace API
export const inventoryAPI = {
  // Cut Types
  getCutTypes: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/cut-types', { params }),
  
  getCutType: (id: string) => api.get(`/inventory/cut-types/${id}`),
  
  createCutType: (cutTypeData: any) => api.post('/inventory/cut-types', cutTypeData),
  
  updateCutType: (id: string, cutTypeData: any) => api.put(`/inventory/cut-types/${id}`, cutTypeData),
  
  deleteCutType: (id: string) => api.delete(`/inventory/cut-types/${id}`),
  
  // Stone Materials
  getStoneMaterials: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/stone-materials', { params }),
  
  getStoneMaterial: (id: string) => api.get(`/inventory/stone-materials/${id}`),
  
  createStoneMaterial: (stoneMaterialData: any) => api.post('/inventory/stone-materials', stoneMaterialData),
  
  updateStoneMaterial: (id: string, stoneMaterialData: any) => api.put(`/inventory/stone-materials/${id}`, stoneMaterialData),
  
  deleteStoneMaterial: (id: string) => api.delete(`/inventory/stone-materials/${id}`),
  
  // Cut Widths
  getCutWidths: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/cut-widths', { params }),
  
  getCutWidth: (id: string) => api.get(`/inventory/cut-widths/${id}`),
  
  createCutWidth: (cutWidthData: any) => api.post('/inventory/cut-widths', cutWidthData),
  
  updateCutWidth: (id: string, cutWidthData: any) => api.put(`/inventory/cut-widths/${id}`, cutWidthData),
  
  deleteCutWidth: (id: string) => api.delete(`/inventory/cut-widths/${id}`),
  
  // Thicknesses
  getThicknesses: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/thicknesses', { params }),
  
  getThickness: (id: string) => api.get(`/inventory/thicknesses/${id}`),
  
  createThickness: (thicknessData: any) => api.post('/inventory/thicknesses', thicknessData),
  
  updateThickness: (id: string, thicknessData: any) => api.put(`/inventory/thicknesses/${id}`, thicknessData),
  
  deleteThickness: (id: string) => api.delete(`/inventory/thicknesses/${id}`),
  
  // Mines
  getMines: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/mines', { params }),
  
  getMine: (id: string) => api.get(`/inventory/mines/${id}`),
  
  createMine: (mineData: any) => api.post('/inventory/mines', mineData),
  
  updateMine: (id: string, mineData: any) => api.put(`/inventory/mines/${id}`, mineData),
  
  deleteMine: (id: string) => api.delete(`/inventory/mines/${id}`),
  
  // Finish Types
  getFinishTypes: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/finish-types', { params }),
  
  getFinishType: (id: string) => api.get(`/inventory/finish-types/${id}`),
  
  createFinishType: (finishTypeData: any) => api.post('/inventory/finish-types', finishTypeData),
  
  updateFinishType: (id: string, finishTypeData: any) => api.put(`/inventory/finish-types/${id}`, finishTypeData),
  
  deleteFinishType: (id: string) => api.delete(`/inventory/finish-types/${id}`),
  
  // Colors
  getColors: (params?: { page?: number; limit?: number; search?: string; isActive?: boolean }) =>
    api.get('/inventory/colors', { params }),
  
  getColor: (id: string) => api.get(`/inventory/colors/${id}`),
  
  createColor: (colorData: any) => api.post('/inventory/colors', colorData),
  
  updateColor: (id: string, colorData: any) => api.put(`/inventory/colors/${id}`, colorData),
  
  deleteColor: (id: string) => api.delete(`/inventory/colors/${id}`),
};

// Accounting Workspace API
export const createAccountingAPI = (api: RequestClient) => ({
  recordCustomerPaperSignature: (contractId: string, revision: number) => api.post(`/accounting/contracts/${contractId}/customer-paper-signature`, { revision }),
  getCustomerAccounts: (params?: { search?: string; asOf?: string }) => api.get('/accounting/ledger/customer-profiles', { params }),
  dispatchReviews: () => api.get('/accounting/ledger/customer-sales/dispatch-reviews'),
  reconcileDispatchExit: (exitId:string, invoiceId:string, reason:string) =>
    api.post('/accounting/ledger/customer-sales/dispatch-reviews/' + encodeURIComponent(exitId) + '/reconcile', { invoiceId, reason }),
  completeDispatchCost: (postingId:string,reconcileDocument=false) =>
    api.post('/accounting/ledger/customer-sales/dispatch-postings/' + encodeURIComponent(postingId) + (reconcileDocument ? '/document' : '/cost'), {}),
  getCustomerWorkspaceAccounts: (params?: { search?: string; asOf?: string; page?: number }) => api.get('/accounting/ledger/customer-accounts', { params }),
  recordCustomerCollection: (id: string, input: unknown) => api.post(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/collections`, input),
  getCustomerWorkspace: (id: string, params?: { openingBasisAt?: string }) => api.get(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}`, { params }),
  getCustomerWorkspaceContext: (id: string, params: { operation: string; supplierPartyId?: string }) => api.get(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/context`, { params }),
  recordCustomerAccountOperation: (id: string, data: unknown) => api.post(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/operations`, data),
  recordCustomerWorkspaceTreasury: (id: string, data: unknown, expected?: { userId: string; sessionId: string }) => api.post(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/treasury`, data,
    expected ? { headers: { 'x-sabalan-expected-user': expected.userId, 'x-sabalan-expected-session': expected.sessionId } } : undefined),
  getCustomerAllocationCommandStatus: (id: string, data: unknown, expected: { userId: string; sessionId: string }) => api.post(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/treasury/status`, data,
    { headers: { 'x-sabalan-expected-user': expected.userId, 'x-sabalan-expected-session': expected.sessionId } }),
  discoverCustomerAllocationIntent: (id: string, expected: { userId: string; sessionId: string }) =>
    api.get(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/treasury/allocation-intent`,
      { headers: { 'x-sabalan-expected-user': expected.userId, 'x-sabalan-expected-session': expected.sessionId } }),
  customerAllocationIntent: (id: string, action: 'prepare' | 'status' | 'cancel' | 'reconcile', data: unknown, expected: { userId: string; sessionId: string }) =>
    api.post(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/treasury/allocation-intent${action === 'prepare' ? '' : `/${action}`}`, data,
      { headers: { 'x-sabalan-expected-user': expected.userId, 'x-sabalan-expected-session': expected.sessionId } }),
  attributeCustomerOpening: (id: string, data: unknown) => api.post(`/accounting/ledger/customer-accounts/${encodeURIComponent(id)}/opening-attribution`, data),
  getCustomerAccountProjection: (id: string, params?: { asOf?: string }) => api.get(`/accounting/ledger/customer-profiles/${id}/projection`, { params }),
  getCustomerStatement: (id: string, params: { kind?: string; search?: string; asOf: string; from?: string; through?: string }) =>
    api.get(`/accounting/ledger/customer-profiles/${encodeURIComponent(id)}/statement`, { params }),
  exportCustomerStatement: (id: string, format: 'pdf' | 'xlsx', asOf: string, range?: { kind?: string; search?: string; from?: string; through?: string }) =>
    api.get(`/accounting/ledger/customer-profiles/${encodeURIComponent(id)}/export.${format}`, { params: { asOf, ...range }, responseType: 'blob' }),
  getTreasuryOverview: (bankLinePage = 1, checkId?: string) => api.get('/accounting/ledger/treasury/overview', { params: { bankLinePage, checkId } }),
  getTreasurySummary: (checkId?: string, signal?: AbortSignal) => api.get('/accounting/ledger/treasury/summary', { params: { checkId }, signal }),
  getTreasuryBankLines: (page: number, signal?: AbortSignal) => api.get('/accounting/ledger/treasury/bank-lines', { params: { page }, signal }),
  searchTreasuryCustomerProfiles: (search: string, signal?: AbortSignal) => api.get('/accounting/ledger/treasury/customer-profiles', { params: { search }, signal }),
  getTreasuryCustomerBalance: (id: string, signal?: AbortSignal) => api.get(`/accounting/ledger/treasury/customer-profiles/${encodeURIComponent(id)}/balance`, { signal }),
  getTaxOverview: (signal?: AbortSignal) => api.get('/accounting/ledger/tax/overview', { signal }),
  getTaxInvoiceAttempts: (id: string, signal?: AbortSignal) =>
    api.get(`/accounting/ledger/tax/invoices/${encodeURIComponent(id)}/attempts`, { signal }),
  recordCustomerReceipt: (data: any) => api.post('/accounting/ledger/treasury/receipts', data),
  allocateCustomerReceipt: (data: any) => api.post('/accounting/ledger/treasury/allocations', data),
  reverseCustomerAllocation: (id: string, data: any) => api.post(`/accounting/ledger/treasury/allocations/${id}/reverse`, data),
  importBankStatementLine: (data: any) => api.post('/accounting/ledger/treasury/bank-lines/import', data),
  importBankStatementFile: (data: any) => api.post('/accounting/ledger/treasury/bank-lines/import-file', data),
  resolveBankFileException: (id: string, data: any) => api.post(`/accounting/ledger/treasury/bank-file-exceptions/${id}/resolve`, data),
  createBankImportMapping: (data: any) => api.post('/accounting/ledger/treasury/bank-mappings', data),
  proposeBankMatches: (id: string) => api.post(`/accounting/ledger/treasury/bank-lines/${id}/propose-matches`),
  confirmBankMatch: (id: string, reason: string) => api.post(`/accounting/ledger/treasury/bank-matches/${id}/confirm`, { reason }),
  reverseBankMatch: (id: string, reason: string) => api.post(`/accounting/ledger/treasury/bank-matches/${id}/reverse`, { reason }),
  recordInternalTreasuryTransfer: (data: any) => api.post('/accounting/ledger/treasury/internal-transfers', data),
  createReceivableCheck: (data: any) => api.post('/accounting/ledger/treasury/checks', data),
  transitionReceivableCheck: (id: string, data: any) => api.post(`/accounting/ledger/treasury/checks/${id}/events`, data),
  recordCashCount: (data: any) => api.post('/accounting/ledger/treasury/cash-counts', data),
  issuePettyCashAdvance: (data: any) => api.post('/accounting/ledger/treasury/petty-cash-advances', data),
  settlePettyCashAdvance: (id: string, data: any) => api.post(`/accounting/ledger/treasury/petty-cash-advances/${id}/settle`, data),
  configureTaxChannel: (data: any) => api.post('/accounting/ledger/tax-channels', data),
  createTaxRule: (data: any) => api.post('/accounting/ledger/tax-rules', data),
  bindTaxOutboxChannel: (id: string, channelId: string) => api.post(`/accounting/ledger/tax-outbox/${id}/channel`, { channelId }),
  reconcileVatPeriod: (data: any) => api.post('/accounting/ledger/tax/vat-reconciliations', data),
  getSupplyChainWorkspace: (signal?: AbortSignal) => api.get('/accounting/supply-chain/workspace', { signal }),
  getSupplierAging: (id: string, asOf?: string) => api.get(`/accounting/supply-chain/suppliers/${id}/aging`, { params: { asOf } }),
  createSupplyChainPostingRule: (data: any) => api.post('/accounting/supply-chain/posting-rules', data),
  approveSupplierRelationship: (data: any) => api.post('/accounting/supply-chain/supplier-relationships', data),
  createSupplierInvoice: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/supplier-invoices', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  createSupplierInvoiceCorrection: (id: string, data: any, idempotencyKey: string) => api.post(`/accounting/supply-chain/supplier-invoices/${id}/corrections`, data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  createSupplierPayment: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/supplier-payments', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  reverseSupplierAllocation: (id: string, data: any, idempotencyKey: string) => api.post(`/accounting/supply-chain/allocations/${id}/reversal`, data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  recordAccountingInventoryMovement: (data: any) => api.post('/accounting/supply-chain/inventory/movements', data),
  reserveAccountingInventory: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/inventory/reservations', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  releaseAccountingInventoryReservation: (id: string, data: any) => api.post(`/accounting/supply-chain/inventory/reservations/${id}/release`, data),
  consumeAccountingInventory: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/inventory/consumptions', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  completeAccountingProduction: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/production', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  issuePayableCheck: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/checks', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  assignCustomerCheck: (data: any, idempotencyKey: string) => api.post('/accounting/supply-chain/checks/assigned-customer', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  transitionPayableCheck: (id: string, data: any) => api.post(`/accounting/supply-chain/checks/${id}/transitions`, data),
  previewOpeningInventory: (data: any) => api.post('/accounting/supply-chain/opening-inventory/preview', data),
  commitOpeningInventory: (id: string, data: any, idempotencyKey: string) => api.post(`/accounting/supply-chain/opening-inventory/${id}/commit`, data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  getReplacementOverview: (bookId: string, options?: { includeAudit: boolean; signal: AbortSignal }) =>
    api.get('/accounting/replacement/overview', { params: { bookId, includeAudit: options?.includeAudit }, signal: options?.signal }),
  verifyReplacementAudit: (bookId: string, signal: AbortSignal) =>
    api.get('/accounting/replacement/audit-verification', { params: { bookId }, signal }),
  getSepidarSourceSnapshots: (bookId: string, signal?: AbortSignal) => api.get('/accounting/replacement/sepidar-snapshots', { params: { bookId }, signal }),
  getSepidarSourceReadiness: (bookId: string, snapshotId: string, signal: AbortSignal) =>
    api.get(`/accounting/replacement/sepidar-snapshots/${snapshotId}/readiness`, { params: { bookId }, signal }),
  getSepidarSourceRecords: (bookId: string, snapshotId: string, table: string, page: number, signal?: AbortSignal) => api.get(`/accounting/replacement/sepidar-snapshots/${snapshotId}/records`, { params: { bookId, table, page }, signal }),
  getSepidarVouchers: (bookId: string, snapshotId: string, year: string, page: number, signal?: AbortSignal) => api.get(`/accounting/replacement/sepidar-snapshots/${snapshotId}/vouchers`, { params: { bookId, year, page }, signal }),
  getSepidarVoucher: (bookId: string, snapshotId: string, voucherKey: string, signal?: AbortSignal) => api.get(`/accounting/replacement/sepidar-snapshots/${snapshotId}/vouchers/${voucherKey}`, { params: { bookId }, signal }),
  searchLegacyAccountingArchive: (bookId: string, query: string, signal?: AbortSignal) => api.get('/accounting/replacement/legacy-archive', { params: { bookId, query }, signal }),
  previewAccountingMigration: (data: any) => api.post('/accounting/replacement/migrations/preview', data),
  commitAccountingMigration: (id: string, data: any) => api.post(`/accounting/replacement/migrations/${id}/commit`, data),
  recordAccountingParallelRun: (data: any) => api.post('/accounting/replacement/parallel-runs', data),
  getAccountingParallelContext: (bookId: string, periodId?: string, signal?: AbortSignal) => api.get('/accounting/replacement/parallel-comparisons/context', { params: { bookId, periodId }, signal }),
  compareAccountingParallelEvents: (data: { bookId: string; periodId: string; snapshotId: string; pair?: { sourceKey: string; targetId: string; reason: string } }) => api.post('/accounting/replacement/parallel-comparisons', data),
  manageAccountingParallelDifference: (data: { bookId: string; comparisonId: string; differenceIdentity: string; action: 'OPEN' | 'NOTE' | 'RESOLVE'; cause?: string; resolution?: string }) => api.post('/accounting/replacement/parallel-differences', data),
  recordAccountingRecoveryProof: (data: any) => api.post('/accounting/replacement/recovery-proofs', data),
  prepareAccountingCutover: (data: any) => api.post('/accounting/replacement/cutovers', data),
  transferAccountingAuthority: (id: string, data: any) => api.post(`/accounting/replacement/cutovers/${id}/transfer`, data),
  acknowledgeAccountingAuthoritativeWrite: (id: string, data: any) => api.post(`/accounting/replacement/cutovers/${id}/authoritative-write`, data),
  recordAccountingCutoverFailure: (id: string, data: any) => api.post(`/accounting/replacement/cutovers/${id}/failures`, data),
  resumeAccountingFixForward: (id: string, data: any) => api.post(`/accounting/replacement/cutovers/${id}/resume`, data),
  getLedgerContext: (signal?: AbortSignal) => api.get('/accounting/ledger/context', { signal }),
  getCustomerPostingRules: () => api.get('/accounting/ledger/customer-sales/posting-rules'),
  createCustomerPostingRule: (data: unknown) => api.post('/accounting/ledger/customer-sales/posting-rules', data),
  setupLedger: (data: any) => api.post('/accounting/ledger/setup', data),
  createLedgerFiscalYear: (data: any) => api.post('/accounting/ledger/fiscal-years', data),
  setLedgerPeriodStatus: (id: string, data: { status: 'OPEN' | 'SOFT_CLOSED' | 'HARD_CLOSED'; reason: string }) => api.patch(`/accounting/ledger/periods/${id}/status`, data),
  createLedgerAccount: (data: any) => api.post('/accounting/ledger/accounts', data),
  createLedgerDimension: (data: any) => api.post('/accounting/ledger/dimensions', data),
  createLedgerDimensionMember: (dimensionId: string, data: any) => api.post(`/accounting/ledger/dimensions/${dimensionId}/members`, data),
  createLedgerFinancialAccount: (data: any) => api.post('/accounting/ledger/financial-accounts', data),
  createLedgerVoucher: (data: any, idempotencyKey: string) => api.post('/accounting/ledger/vouchers', data, { headers: { 'Idempotency-Key': idempotencyKey } }),
  postLedgerVoucher: (id: string, data: { reason: string; override?: { confirmed: boolean; reason: string } }) => api.post(`/accounting/ledger/vouchers/${id}/post`, data),
  reverseLedgerVoucher: (id: string, data: { reason: string; idempotencyKey: string; targetFiscalYearId: string; targetPeriodId: string; documentDate: string; override?: { confirmed: boolean; reason: string } }) => api.post(`/accounting/ledger/vouchers/${id}/reverse`, data, { headers: { 'Idempotency-Key': data.idempotencyKey } }),
  getLedgerJournal: (params: { bookId: string; fiscalYearId: string; periodId?: string }, signal?: AbortSignal) => api.get('/accounting/ledger/journal', { params, signal }),
  getLedgerVouchers: (params: { bookId: string; fiscalYearId: string; periodId?: string; status?: 'DRAFT' | 'POSTED' | 'REVERSED' }, signal?: AbortSignal) => api.get('/accounting/ledger/vouchers', { params, signal }),
  getLedgerVoucherEvidence: (id: string, reason: string) => api.get(`/accounting/ledger/vouchers/${id}/evidence`, { params: { reason } }),
  getLedgerTrialBalance: (params: { bookId: string; fiscalYearId: string; periodId?: string }, signal?: AbortSignal) => api.get('/accounting/ledger/trial-balance', { params, signal }),
  verifyLedgerAuditChain: () => api.get('/accounting/ledger/audit/verify'),
  getPeriodEndOverview: (bookId: string) => api.get('/accounting/period-end/overview', { params: { bookId } }),
  getTAccount: (params: { accountId: string; from: string; to: string; cutoffAt: string }) => api.get('/accounting/period-end/t-accounts', { params }),
  submitPeriodEndEvidence: (data: any) => api.post('/accounting/period-end/evidence', data),
  recordPayrollSettlementAttempt: (id: string, data: any) => api.post(`/accounting/period-end/payroll-obligations/${id}/settlement-attempts`, data),
  createPayrollSettlementVoucher: (id: string, data: any) => api.post(`/accounting/period-end/payroll-obligations/${id}/settlement-voucher`, data),
  createAssetClassPolicy: (data: any) => api.post('/accounting/period-end/asset-policies', data),
  createFixedAsset: (data: any) => api.post('/accounting/period-end/assets', data),
  postAssetDepreciation: (id: string, data: any) => api.post(`/accounting/period-end/assets/${id}/depreciation`, data),
  getAssetEvidence: (id: string, bookId: string) => api.get(`/accounting/period-end/assets/${id}/evidence`, { params: { bookId } }),
  downloadAssetEvidence: (assetId: string, evidenceId: string, bookId: string) => api.get(
    `/accounting/period-end/assets/${assetId}/evidence/${evidenceId}/download`,
    { params: { bookId }, responseType: 'blob' },
  ),
  uploadAssetEvidence: async (id: string, bookId: string, purpose: 'COST' | 'READY', file: File) => {
    const data = await buildAssetEvidenceForm(bookId, purpose, file);
    return api.post(`/accounting/period-end/assets/${id}/evidence`, data, { headers: { 'Content-Type': undefined } });
  },
  createRecognitionSchedule: (data: any) => api.post('/accounting/period-end/schedules', data),
  createEstimateCase: (data: any) => api.post('/accounting/period-end/estimate-cases', data),
  createFinancialStatementMapping: (data: any) => api.post('/accounting/period-end/mappings', data),
  createStatutoryFormat: (data: any) => api.post('/accounting/period-end/statutory-formats', data),
  downloadOfficialReportSnapshot: (id: string, format: 'pdf' | 'xlsx') => api.get(`/accounting/period-end/report-snapshots/${encodeURIComponent(id)}/export.${format}`, { responseType: 'blob' }),
  createOfficialReportSnapshot: (data: any) => api.post('/accounting/period-end/report-snapshots', data),
  createTaxObligation: (data: any) => api.post('/accounting/period-end/tax-obligations', data),
  createTaxPaymentVoucher: (id: string, data: any) => api.post(`/accounting/period-end/tax-obligations/${id}/payment-voucher`, data),
  recordTaxSubmissionAttempt: (id: string, data: any) => api.post(`/accounting/period-end/tax-obligations/${id}/attempts`, data),
  reconcileTaxObligation: (id: string, data: any) => api.post(`/accounting/period-end/tax-obligations/${id}/reconcile`, data),
  advanceCloseRun: (data: any) => api.post('/accounting/period-end/close-runs', data),
  finalizeCloseRun: (id: string, data: { confirmed: boolean; reason: string }) => api.post(`/accounting/period-end/close-runs/${id}/finalize`, data),
  createYearEndTransition: (id: string, data: { retainedResultAccountId: string; openingFiscalYearId: string; openingPeriodId: string; closingPeriodId?: string }) => api.post(`/accounting/period-end/close-runs/${id}/year-end-transition`, data),
  reopenCloseRun: (id: string, data: { confirmed: boolean; reason: string }) => api.post(`/accounting/period-end/close-runs/${id}/reopen`, data),
  createRestatementCase: (data: any) => api.post('/accounting/period-end/restatement-cases', data),
  archiveAccountingEvidence: (data: any) => api.post('/accounting/period-end/archive-evidence', data),
  getPartnerSabalanPlanCandidates: (request?: AxiosRequestConfig) => api.get('/partner/accounting/sabalan-plan-candidates', request),
  setPartnerSabalanPaymentPlan: (data: any, request?: AxiosRequestConfig) => api.post('/partner/accounting/sabalan-payment-plan', data, request),
  getWorkspace: (params?: any) => api.get('/accounting/workspace', { params }),
  getDashboard: (params: { range: '1m' | '3m' | '6m' | '1y'; due?: string; deadlineType?: string }) =>
    api.get('/accounting/dashboard', { params }),
  getDashboardChange: (params: { range: '1m' | '3m' | '6m' | '1y'; due?: string; deadlineType?: string;
    accessRevision?: string; workspaceRevision?: string; trendRevision?: string }) => api.get('/accounting/dashboard/change', { params }),
  getDashboardWorkspace: (params: { range: '1m' | '3m' | '6m' | '1y'; due?: string; deadlineType?: string }) =>
    api.get('/accounting/dashboard/workspace', { params }),
  getFinancialTrend: (range: '1m' | '3m' | '6m' | '1y') => api.get('/accounting/financial-trend', { params: { range } }),
  getDispatchCandidates: (loadingId?: string) => api.get('/accounting/dispatch-candidates', { params: { loadingId } }),
  getDispatchCandidatePage: (page: number, pageSize: number, search: string, status?: string, sepidar?: string) =>
    api.get('/accounting/dispatch-candidates', { params: { page, pageSize, search, status, sepidar } }),
  getSepidarDispatchInvoices: (loadingId: string, signal?: AbortSignal) =>
    api.get(`/accounting/loadings/${encodeURIComponent(loadingId)}/sepidar-reference`, { signal }),
  saveSepidarDispatchInvoices: (loadingId: string, data: { invoices: { number: string; amountRial: string }[]; expectedVersion: string | null; reason?: string }) =>
    api.post(`/accounting/loadings/${encodeURIComponent(loadingId)}/sepidar-reference`, data),
  issueLoadingDocuments: (loadingId: string, commandId: string, recovery?: { waybillId: string; invoiceId: string; reason: string }, queueTurnId?: string) =>
    api.post(`/accounting/loadings/${encodeURIComponent(loadingId)}/issue-dispatch-documents`, { commandId, recovery, queueTurnId }),
  getLoadingDocumentIssueReceipt: (loadingId: string, commandId: string) =>
    api.get(`/accounting/loadings/${encodeURIComponent(loadingId)}/issue-dispatch-documents/${encodeURIComponent(commandId)}`),
  returnSellerDispatchDuty: (loadingId: string) => api.post(`/accounting/loadings/${encodeURIComponent(loadingId)}/return-seller-duty`),
  reconstructLegacyWaybill: (waybillId: string, reason: string) => api.post(`/accounting/dispatch-waybills/${encodeURIComponent(waybillId)}/reconstruct-legacy`, { reason }),
  decideDispatchCandidate: (id: string, data: { action: 'ACCEPT' | 'REJECT'; reason: string; idempotencyKey: string }) =>
    api.post(`/accounting/dispatch-candidates/${id}/decision`, data),
  voidDispatchWaybill: (id: string, data: { reason: string; idempotencyKey: string; expectedInvoiceId?: string | null }) =>
    api.post(`/accounting/dispatch-waybills/${id}/void`, data),
  replaceDispatchWaybill: (id: string, data: { reason: string; idempotencyKey: string }) =>
    api.post(`/accounting/dispatch-waybills/${id}/replace`, data),
  getContracts: (params?: any, signal?: AbortSignal) => api.get('/accounting/contracts', { params, signal }),
  getContract: (contractId: string) => api.get(`/accounting/contracts/${contractId}`),
  getContractLifecycle: (contractId: string) => api.get(`/accounting/contracts/${contractId}/lifecycle`),
  getContractLifecycleRequests: (params?: any) => api.get('/accounting/contract-lifecycle-requests', { params }),
  requestContractLifecycle: (contractId: string, data: { kind: 'DELETE' | 'DEACTIVATE' | 'REACTIVATE'; reason: string }) =>
    api.post(`/accounting/contracts/${contractId}/lifecycle-requests`, data),
  executeContractLifecycle: (contractId: string, data: { action: 'DELETE' | 'DEACTIVATE' | 'REACTIVATE'; reason: string }) =>
    api.post(`/accounting/contracts/${contractId}/lifecycle-actions`, data),
  decideContractLifecycleRequest: (requestId: string, data: { decision: 'APPROVE' | 'REJECT'; reason?: string }) =>
    api.post(`/accounting/contract-lifecycle-requests/${requestId}/decision`, data),
  getContractPdf: (contractId: string) => api.get(`/accounting/contracts/${contractId}/pdf`),
  downloadContractPdf: (contractId: string) =>
    api.get(`/accounting/contracts/${contractId}/pdf`, {
      params: { download: true },
      responseType: 'blob'
    }),
  getPartnerInternalPdf: (caseId: string, params?: Record<string, string | boolean>) =>
    api.get(`/accounting/contracts/partner/${encodeURIComponent(caseId)}/internal-pdf`, { params }),
  getPartnerInternalDocument: (caseId: string) =>
    api.get(`/accounting/contracts/partner/${encodeURIComponent(caseId)}/internal`),
  createPartnerReceivable: (invoiceRecordId: string, expected: { caseId: string; revision: number; integrityHash: string }) =>
    api.post('/partner/accounting/receivables', { invoiceRecordId, expected }),
  createPartnerInternalCorrectionRequest: (caseId: string,
    data: { category: string; priority: string; reason: string }, idempotencyKey: string) =>
    api.post(`/accounting/contracts/partner/${encodeURIComponent(caseId)}/correction-requests`, data,
      { headers: { 'X-Idempotency-Key': idempotencyKey } }),
  flagPartnerInternalRecord: (caseId: string,
    data: { category: string | number; severity: string | number; title: string; note: string }) =>
    api.post(`/accounting/contracts/partner/${encodeURIComponent(caseId)}/flags`, data),
  resolvePartnerInternalFlag: (caseId: string, flagId: string, reason: string) =>
    api.post(`/accounting/contracts/partner/${encodeURIComponent(caseId)}/flags/${encodeURIComponent(flagId)}/resolve`, { reason }),
  downloadPartnerInternalPdf: (caseId: string, params?: Record<string, string | boolean>) =>
    api.get(`/accounting/contracts/partner/${encodeURIComponent(caseId)}/internal-pdf`, {
      params: { ...params, download: true }, responseType: 'blob'
    }),
  getSalesContractPdf: (contractId: string, params?: any) =>
    api.get(`/accounting/contracts/${contractId}/sales-pdf`, { params }),
  downloadSalesContractPdf: (contractId: string, params?: any) =>
    api.get(`/accounting/contracts/${contractId}/sales-pdf`, {
      params: { ...params, download: true },
      responseType: 'blob'
    }),
  getFinancialRecords: (params?: any, request?: AxiosRequestConfig) => api.get('/accounting/financial-records', { ...request, params }),
  getReceivables: (params?: any, request?: AxiosRequestConfig) => api.get('/accounting/receivables', { ...request, params }),
  getPayments: (params?: any, request?: AxiosRequestConfig) => api.get('/accounting/payments', { ...request, params }),
  getTaxRecords: (params?: any, request?: AxiosRequestConfig) => api.get('/accounting/tax', { ...request, params }),
  getCorrectionRequests: (params?: any) => api.get('/accounting/correction-requests', { params }),
  createCorrectionRequest: (
    contractId: string,
    data: { category: string; priority: string; reason: string },
    idempotencyKey: string,
  ) => api.post(`/accounting/contracts/${contractId}/correction-requests`, data, {
    headers: { 'X-Idempotency-Key': idempotencyKey },
  }),
  getAuditLogs: (params?: any) => api.get('/accounting/audit', { params }),
  getPerformanceReport: (params?: any) => api.get('/accounting/performance', { params }),
  getSettings: () => api.get('/accounting/settings'),
  updateSettings: (data: any) => api.put('/accounting/settings', data),
  executeAction: (data: any, request?: AxiosRequestConfig) => api.post('/accounting/actions', data, request),
  getBiometricConnectorDiagnostics: () => api.get('/biometric-connector/diagnostics'),
  createBiometricDiagnosticCommand: (workstationId: string) => api.post('/biometric-connector/diagnostics/command', { workstationId }),
  completeBiometricDiagnostic: (data: any) => api.post('/biometric-connector/diagnostics/result', data),
});
export const accountingAPI = createAccountingAPI(api);

export const createDispatchConfirmationAPI = (api: RequestClient) => ({
  getCapabilities: () => api.get('/dispatch-confirmation/capabilities'),
  enrollInternalDriver: (personnelId: string, data: any) => api.post(`/dispatch-confirmation/${biometricDriverPath(personnelId)}/enrollment`, data),
  cancelEnrollmentSession: (personnelId: string, enrollmentSessionId: string) => api.post(`/dispatch-confirmation/${biometricDriverPath(personnelId)}/enrollment-session/cancel`, { enrollmentSessionId }),
  acceptEnrollmentCapture: (personnelId: string, data: any) => api.post(`/dispatch-confirmation/${biometricDriverPath(personnelId)}/enrollment-captures`, data),
  createEnrollmentCommand: (personnelId: string, data: { workstationId: string; finger: string; enrollmentSessionId: string }) => api.post(`/dispatch-confirmation/${biometricDriverPath(personnelId)}/enrollment-commands`, data),
  updateEnrollmentConfirmationPhone: (enrollmentId: string, confirmationPhone: string) =>
    api.patch(`/dispatch-confirmation/enrollments/${enrollmentId}/confirmation-phone`, { confirmationPhone }),
  deactivateEnrollment: (enrollmentId: string, reason: string) => api.post(`/dispatch-confirmation/enrollments/${enrollmentId}/deactivate`, { reason }),
  getEnrollmentImage: (enrollmentId: string, finger: string) => api.get(`/dispatch-confirmation/enrollments/${enrollmentId}/images/${finger}`, { responseType: 'blob' }),
  startSession: (waybillId: string, workstationId: string) => api.post(`/dispatch-confirmation/waybills/${waybillId}/sessions`, { workstationId }),
  verifyBiometric: (sessionId: string) => api.post(`/dispatch-confirmation/sessions/${sessionId}/biometric-attempts`, {}),
  createBiometricCommand: (sessionId: string, finger: 'RIGHT_INDEX' | 'LEFT_INDEX') => api.post(`/dispatch-confirmation/sessions/${sessionId}/biometric-command`, { finger }),
  completeBiometricAttempt: (sessionId: string, data: any) => api.post(`/dispatch-confirmation/sessions/${sessionId}/biometric-attempts`, data),
  beginFallback: (sessionId: string) => api.post(`/dispatch-confirmation/sessions/${sessionId}/fallback`, {}),
  resendOtp: (sessionId: string) => api.post(`/dispatch-confirmation/sessions/${sessionId}/otp/resend`, {}),
  verifyOtp: (sessionId: string, code: string) => api.post(`/dispatch-confirmation/sessions/${sessionId}/otp/verify`, { code }),
  revokeAuthorization: (authorizationId: string, reason: string) => api.post(`/dispatch-confirmation/authorizations/${authorizationId}/revoke`, { reason }),
  revokeAuthorizationAsGuard: (authorizationId: string, reason: string, discrepancy = false) => api.post(`/dispatch-confirmation/guard/authorizations/${authorizationId}/revoke`, { reason, discrepancy }),
});
export const dispatchConfirmationAPI = createDispatchConfirmationAPI(api);

export const hrHiringMetricsAPI = {
  getDashboardMetrics: () => api.get('/hr-hiring/dashboard-metrics'),
};

export const createBiAPI = (api: RequestClient) => ({
  getSalesOverview: (params?: any) => api.get('/bi/sales/overview', { params }),
  getSalesAnalysis: (view: string, params?: any) => api.get(`/bi/sales/analysis/${view}`, { params }),
  exportSalesTable: (table: string, params?: any) =>
    api.get(`/bi/sales/export/${table}`, { params, responseType: 'blob' }),
  downloadSalesSummaryPdf: (params?: any) =>
    api.get('/bi/sales/summary.pdf', { params, responseType: 'blob' }),
});
export const biAPI = createBiAPI(api);

export const createSalesReportsAPI = (api: RequestClient) => ({
  getOverview: (params?: any) => api.get('/sales/reports/overview', { params }),
  getSummary: (params: Record<string, string>, signal?: AbortSignal) => api.get('/sales/reports/summary', { params, signal }),
  getDetails: (params: Record<string, string | number>, signal?: AbortSignal) => api.get('/sales/reports/details', { params, signal }),
  getProductPriceOptions: (params: Record<string, string>, signal?: AbortSignal) =>
    api.get('/sales/reports/product-price-history/products', { params, signal }),
  getProductPriceHistory: (params: Record<string, string | number>, signal?: AbortSignal) =>
    api.get('/sales/reports/product-price-history', { params, signal }),

  getSellers: (params?: any, signal?: AbortSignal) => api.get('/sales/reports/sellers', { params, signal }),
  getPresets: (signal?: AbortSignal) => api.get('/sales/reports/presets', { signal }),
  createPreset: (data: any) => api.post('/sales/reports/presets', data),
  deletePreset: (id: string) => api.delete(`/sales/reports/presets/${id}`),
  downloadPdf: (filters: any, configuration: any) =>
    api.post('/sales/reports/export.pdf', { filters, configuration }, { responseType: 'blob' }),
  downloadExcel: (filters: any, configuration: any) =>
    api.post('/sales/reports/export.xlsx', { filters, configuration }, { responseType: 'blob' })
});
export const salesReportsAPI = createSalesReportsAPI(api);

export const logisticsAPI = {
  loadingVisit: (id: string) => api.get(`/logistics/loadings/${encodeURIComponent(id)}/visit`),
  changeLoadingVisit: (id: string, command: { action: string; version: number; targetId?: string; expected?: unknown; order?: string[]; projectId?: string; deliveryId?: string; idempotencyKey?: string }) =>
    api.post(`/logistics/loadings/${encodeURIComponent(id)}/visit`, command),
  getDashboard: () => api.get('/logistics/dashboard'),
  getLoadableCustomers: (params?: any) => api.get('/logistics/customers', { params }),
  getCustomerProjects: (customerId: string, projectId?: string) =>
    api.get(`/logistics/customers/${customerId}/projects`, { params: { projectId } }),
  getProjects: (params?: any) => api.get('/logistics/projects', { params }),
  getRemaining: (projectId: string) => api.get(`/logistics/projects/${projectId}/remaining`),
  createOrResumeDraft: (projectId: string, data?: any) => api.post(`/logistics/projects/${projectId}/draft`, data || {}),
  getLoadings: (params?: { page?: number; search?: string; status?: string; projectId?: string }, signal?: AbortSignal) =>
    api.get('/logistics/loadings', { params, signal }).then(response => params?.page === undefined ? response :
      { ...response, data: compatibleLoadingPage(response.data, params) }),
  createLoading: (data: any) => api.post('/logistics/loadings', data),
  splitLoadingDrivers: (id: string, turnIds: string[], expected?: unknown) =>
    api.post(`/logistics/loadings/${encodeURIComponent(id)}/split-drivers`, { turnIds, expected }),
  getLoading: (id: string) => api.get(`/logistics/loadings/${id}`),
  updateLoading: (id: string, data: any) => api.put(`/logistics/loadings/${id}`, data),
  savePartnerLoadingDraft: (id: string, data: {
    expectedUpdatedAt?: string;
    expected: import("@/features/logistics/partnerLoadingWizard").PartnerLoadingRevision;
    rowIds: string[];
    notes: string;
    allocations: Array<{ queueTurnId: string; lines: Array<{
      sourceKind: "PARTNER_CASE"; productRowId: string; unit: string; quantity: string; pieceCount?: string;
      areaCalculation?: import("@/features/logistics/partnerLoadingWizard").PartnerAreaCalculation;
    }> }>;
  }) => api.put(`/logistics/loadings/${encodeURIComponent(id)}/partner-draft`, data),
  deleteLoading: (id: string) => api.delete(`/logistics/loadings/${id}`),
  finalizeLoading: (id: string, partner?: { expected: unknown; reason: string }, visitReview?: { version: number; drafts: Record<string,string> }) => {
    const request = buildLoadingFinalizeRequest(id);
    return api.post(request.path, { ...request.body, ...partner, visitReview }, request.config);
  },
  requestLoadingCancellation: (id: string, reason: string) =>
    api.post(`/logistics/loadings/${encodeURIComponent(id)}/cancellation-request`, { reason }),
  getCancellationDocuments: (id: string) => api.get(`/logistics/loadings/${encodeURIComponent(id)}/cancellation-documents`),
  cancelLoading: (id: string, reason: string, expectedDocumentIds?: string[]) =>
    api.post(`/logistics/loadings/${encodeURIComponent(id)}/cancel`, { reason, expectedDocumentIds }),
  createCorrection: (id: string, data: any) => api.post(`/logistics/loadings/${id}/corrections`, data),
  correctMeasurement: (id: string, data: { productRowId: string; expectedQuantity: string; reason: string }) =>
    api.post(`/logistics/loadings/${encodeURIComponent(id)}/measurement-corrections`, data),
  getDrivers: (params?: any, signal?: AbortSignal) => api.get('/logistics/drivers', { params, signal, timeout: 30_000 }),
  selectLoadingTransport: (loadingId: string, mode: 'PERSONAL' | 'DRIVERS', expected?: unknown) =>
    api.put(`/logistics/loadings/${encodeURIComponent(loadingId)}/transport`, { mode, expected }),
  reserveCanonicalDriver: (queueTurnId: string, loadingId: string, context?: { expected: unknown; reason: string }) =>
    api.post(`/logistics/canonical-driver-queue/${queueTurnId}/reserve`, { loadingId, ...context }),
  releaseCanonicalDriver: (queueTurnId: string, loadingId: string, reason: string) =>
    api.post(`/logistics/canonical-driver-queue/${queueTurnId}/release`, { loadingId, reason }),
  saveCanonicalAllocation: (loadingId: string, queueTurnId: string, data: { lines: any[]; expected?: unknown; reason?: string }) =>
    api.put(`/logistics/loadings/${loadingId}/canonical-allocations/${queueTurnId}`, data),
};

// Contract Templates API
export const contractTemplatesAPI = {
  getAll: (params?: { page?: number; limit?: number; category?: string; isActive?: boolean }) =>
    api.get('/contract-templates', { params }),
  
  getById: (id: string) => api.get(`/contract-templates/${id}`),
  
  create: (templateData: {
    name: string;
    namePersian: string;
    description?: string;
    content: string;
    variables?: any;
    structure?: any;
    calculations?: any;
    category?: string;
  }) => api.post('/contract-templates', templateData),
  
  update: (id: string, templateData: {
    name: string;
    namePersian: string;
    description?: string;
    content: string;
    variables?: any;
    structure?: any;
    calculations?: any;
    category?: string;
    isActive?: boolean;
  }) => api.put(`/contract-templates/${id}`, templateData),
  
  delete: (id: string) => api.delete(`/contract-templates/${id}`),
  
  generateContract: (id: string, contractData: {
    customerId: string;
    departmentId: string;
    contractData: any;
    title?: string;
    titlePersian?: string;
  }) => api.post(`/contract-templates/${id}/generate`, contractData),
};

// Customers API
const warnLegacyCustomersApiUsage = (action: string) => {
  if (typeof window === 'undefined') return;
  console.warn('[legacy-customers-api-usage]', {
    action,
    path: window.location.pathname,
    source: 'frontend/src/lib/api.ts',
    message: 'Use crmAPI for new sales contract flow.'
  });
};

const publicApi = axios.create({
  baseURL: `${API_BASE}/public`,
  headers: {
    'Content-Type': 'application/json'
  }
});
publicApi.interceptors.request.use(config => {bindBrowserBuildRequestIdentity(config.headers); return config;});

export const publicDeliveryReceiptsAPI = {
  verifyCode: (code: string) => publicApi.post<{ confirmed: boolean }>('/delivery-receipts/verify', { code }, { timeout: 30_000 }),
};

export interface BuyerInvoiceConfirmationView {
  invoiceNumber: string;
  maskedPhone: string;
  resendAt: string;
  status: 'PENDING' | 'CONFIRMED' | 'DISCREPANCY';
}

type BuyerInvoiceFields = [label: string, value: string][];
type BuyerInvoiceDetail = { title: string; fields?: BuyerInvoiceFields };
export interface BuyerInvoicePresentation {
  invoiceNumber: string;
  date: string;
  loadingNumber: string;
  replacesNumber?: string;
  parties: BuyerInvoiceDetail[];
  groups: { reference?: string; rows: BuyerInvoiceDetail[] }[];
  totals: BuyerInvoiceFields;
  amountInWords?: string;
  transport?: BuyerInvoiceDetail[];
  terms?: string[];
  historicalNotice?: string;
}

export const publicSalesInvoicesAPI = {
  getConfirmation: (token: string) =>
    publicApi.get<BuyerInvoiceConfirmationView>(`/sales-invoices/confirm/${token}`),
  verifyCode: (token: string, code: string) =>
    publicApi.post<{ ticket: string }>(`/sales-invoices/confirm/${token}/verify`, { code }),
  resendCode: (token: string) => publicApi.post(`/sales-invoices/confirm/${token}/resend`),
  getDetails: (token: string, ticket: string) =>
    publicApi.post<BuyerInvoicePresentation>(`/sales-invoices/confirm/${token}/details`, { ticket }),
  getPdf: (token: string, ticket: string) =>
    publicApi.post<Blob>(`/sales-invoices/confirm/${token}/pdf`, { ticket }, { responseType: 'blob' }),
  decide: (token: string, ticket: string, decision: 'CONFIRM' | 'DISCREPANCY', discrepancy?: string) =>
    publicApi.post(`/sales-invoices/confirm/${token}/decision`, { ticket, decision, discrepancy }),
};

export const publicContractsAPI = {
  lookupConfirmationContract: (contractNumber: string, phoneNumber: string) =>
    publicApi.post('/contracts/confirm/lookup', { contractNumber, phoneNumber }),

  verifyManualConfirmationCode: (contractNumber: string, phoneNumber: string, code: string) =>
    publicApi.post('/contracts/confirm/verify', { contractNumber, phoneNumber, code }),

  resendManualConfirmationCode: (contractNumber: string, phoneNumber: string) =>
    publicApi.post('/contracts/confirm/resend', { contractNumber, phoneNumber }),

  getConfirmationContract: (token: string) =>
    publicApi.get(`/contracts/confirm/${token}`),

  verifyConfirmationCode: (token: string, code: string) =>
    publicApi.post(`/contracts/confirm/${token}/verify`, { code }),

  resendConfirmationCode: (token: string) =>
    publicApi.post(`/contracts/confirm/${token}/resend`),

  rejectConfirmation: (token: string) =>
    publicApi.post(`/contracts/confirm/${token}/reject`)
};

export const customersAPI = {
  getAll: (params?: { page?: number; limit?: number; search?: string }) =>
    (warnLegacyCustomersApiUsage('getAll'), api.get('/customers', { params })),
  
  getById: (id: string) => (warnLegacyCustomersApiUsage('getById'), api.get(`/customers/${id}`)),
  
  create: (customerData: {
    firstName: string;
    lastName: string;
    companyName?: string;
    email?: string;
    phone?: string;
    address?: string;
    city?: string;
    country?: string;
  }) => (warnLegacyCustomersApiUsage('create'), api.post('/customers', customerData)),
  
  update: (id: string, customerData: {
    firstName: string;
    lastName: string;
    companyName?: string;
    email?: string;
    phone?: string;
    address?: string;
    city?: string;
    country?: string;
  }) => (warnLegacyCustomersApiUsage('update'), api.put(`/customers/${id}`, customerData)),
  
  delete: (id: string) => (warnLegacyCustomersApiUsage('delete'), api.delete(`/customers/${id}`)),
};


// Contracts API
export const contractsAPI = {
  getAll: (params?: { page?: number; limit?: number; status?: string; departmentId?: string }) =>
    api.get('/contracts', { params }),
  
  getById: (id: string) => api.get(`/contracts/${id}`),
  
  create: (contractData: {
    title: string;
    titlePersian: string;
    customerId: string;
    departmentId: string;
    templateId?: string;
    totalAmount?: number;
    currency?: string;
    notes?: string;
  }) => api.post('/contracts', contractData),
  
  update: (id: string, contractData: {
    title?: string;
    titlePersian?: string;
    status?: string;
    totalAmount?: number;
    currency?: string;
    notes?: string;
  }) => api.put(`/contracts/${id}`, contractData),
  
  approve: (id: string, note?: string) =>
    api.put(`/contracts/${id}/approve`, { note }),

  reject: (id: string, note?: string) =>
    api.put(`/contracts/${id}/reject`, { note }),

  sign: (id: string, note?: string) =>
    api.put(`/contracts/${id}/sign`, { note }),

  print: (id: string, note?: string) =>
    api.put(`/contracts/${id}/print`, { note }),
  
  delete: (id: string) => api.delete(`/contracts/${id}`),
};

export type GuardAdmissionBlockingExit = {
  exitId: string;
  source: 'PHYSICAL' | 'MANUAL_OUTAGE';
  occurredAt: string;
};

export type GuardAdmissionOptions = {
  unavailableInternalDrivers?: {
    driverId: string; driverName: string; fleetCode?: string; blockers: string[]; licenceExpiresAt?: string;
  }[];
  internalAssignments: {
    assignmentId: string; driverId: string; driverName: string; fleetCode: string; plate: string;
    blockingExits: GuardAdmissionBlockingExit[]; deliveryBlocked?: boolean;
  }[];
  externalDrivers: {
    id: string; firstName: string; lastName: string; vehicleId: string;
    blockingExits: GuardAdmissionBlockingExit[]; deliveryBlocked?: boolean;
  }[];
  externalVehicles: { id: string; vehicleType: string; plate: string }[];
};

export const createSecurityAPI = (api: RequestClient) => ({
  // Shift management
  getShifts: () => api.get('/security/shifts'),
  createShift: (data: any) => api.post('/security/shifts', data),
  startShift: (shiftId: string) => api.post('/security/shifts/start', { shiftId }),
  endShift: () => api.post('/security/shifts/end'),
  getShiftPlans: (includeDrafts = false) => api.get('/security/shift-plans', { params: { includeDrafts } }),
  getShiftPlanDefaults: () => api.get('/security/shift-plans/defaults'),
  createShiftPlan: (data: any) => api.post('/security/shift-plans', data),
  publishShiftPlan: (id: string) => api.post(`/security/shift-plans/${id}/publish`),
  deleteShiftPlan: (id: string) => api.delete(`/security/shift-plans/${id}`),
  getShiftPlanSlots: (params?: any) => api.get('/security/shift-plan-slots', { params }),
  getShiftPlanSlot: (id: string) => api.get(`/security/shift-plan-slots/${id}`),
  setShiftReplacement: (id: string, personnelId: string, overrideReason?: string) => api.put(`/security/shift-plan-slots/${id}/replacement`, { personnelId, overrideReason }),
  markShiftEmergencyUncovered: (id: string, reason: string) => api.put(`/security/shift-plan-slots/${id}/emergency-uncovered`, { reason }),
  addTemporaryShiftCoverage: (id: string, data: any) => api.post(`/security/shift-plan-slots/${id}/temporary-coverage`, data),
  getCurrentShiftWorkflow: () => api.get('/security/shift-workflow/current'),
  getMyShiftWorkflow: (params?: { from?: string; to?: string }) => api.get('/security/shift-workflow/me', { params }),
  registerShiftAttendance: (slotId: string) => api.post(`/security/shift-plan-slots/${slotId}/attendance`),
  startPlannedShift: (slotId: string) => api.post(`/security/shift-plan-slots/${slotId}/start`),
  endPlannedShift: (slotId: string, closureSummary?: string) => api.post(`/security/shift-plan-slots/${slotId}/end`, { closureSummary }),
  forceCloseShift: (sessionId: string, reason: string, summary: string) => api.post(`/security/shift-sessions/${sessionId}/force-close`, { reason, summary }),
  correctShiftAttendance: (attendanceId: string, arrivedAt: string, reason: string) => api.put(`/security/shift-attendance/${attendanceId}/correct`, { arrivedAt, reason }),
  correctShiftSession: (slotId: string, data: { startedAt?: string; endedAt?: string; reason: string; deviationConfirmed?: boolean }) =>
    api.post(`/security/shift-plan-slots/${slotId}/session-correction`, data),
  confirmNoShift: (slotId: string, reason: string) =>
    api.post(`/security/shift-plan-slots/${slotId}/confirm-no-shift`, { reason }),
  
  // Attendance management
  checkIn: (employeeId: string, entryTimeOrData?: string | Record<string, any>) =>
    api.post('/security/attendance/checkin', typeof entryTimeOrData === 'object' ? { employeeId, ...entryTimeOrData } : { employeeId, entryTime: entryTimeOrData }),
  checkOut: (employeeId: string, exitTimeOrData?: string | Record<string, any>) =>
    api.post('/security/attendance/checkout', typeof exitTimeOrData === 'object' ? { employeeId, ...exitTimeOrData } : { employeeId, exitTime: exitTimeOrData }),
  correctAttendanceInterval: (intervalId: string, data: { enteredAt: string; exitedAt?: string | null; reason: string }) =>
    api.put(`/security/attendance/intervals/${intervalId}`, data),
  voidAttendanceInterval: (intervalId: string, reason: string) =>
    api.post(`/security/attendance/intervals/${intervalId}/void`, { reason }),
  recordException: (data: any) => api.post('/security/attendance/exception', data),
  
  // Reports and dashboard
  getDailyAttendance: (dateOrParams?: string | Record<string, any>) => {
    const params = typeof dateOrParams === 'string' ? { date: dateOrParams } : dateOrParams;
    return api.get('/security/attendance/daily', { params });
  },
  getDashboardStats: (params?: any) => api.get('/security/dashboard/stats', { params }),
  getDashboardCurrentShift: () => api.get('/security/dashboard/current-shift'),
  getOperationalPersonnel: () => api.get('/security/operational-personnel'),
  getSecurityReportSummary: (params?: any) => api.get('/security/reports/summary', { params }),
  getSecurityPersonnelPerformance: (params?: any) => api.get('/security/reports/security-personnel-performance', { params }),
  downloadSecurityPersonnelPerformancePdf: (params?: any) => api.get('/security/reports/security-personnel-performance.pdf', { params, responseType: 'blob' }),
  getLatestCompletedShiftReportStatus: () => api.get('/security/reports/latest-completed-shift'),
  downloadLatestCompletedShiftPdf: () => api.get('/security/reports/latest-completed-shift.pdf', { responseType: 'blob' }),
  getCompletedSecurityShifts: (params?: { q?: string; status?: string; startDate?: string; endDate?: string }) => api.get('/security/reports/completed-shifts', { params }),
  getCompletedSecurityShift: (id: string) => api.get(`/security/reports/completed-shifts/${id}`),
  downloadCompletedSecurityShiftsPdf: (shiftIds: string[]) => api.post('/security/reports/completed-shifts.pdf', { shiftIds }, { responseType: 'blob' }),
  previewSecurityShiftAttendance: (shiftIds: string[], personnelIds: string[] = []) => api.post('/security/reports/attendance-preview', { shiftIds, personnelIds }),
  downloadSecurityShiftAttendancePdf: (shiftIds: string[], personnelIds: string[] = []) => api.post('/security/reports/attendance.pdf', { shiftIds, personnelIds }, { responseType: 'blob' }),
  previewPersonnelAttendance: (options: { startDate: string; endDate: string; restMinutes?: number; personnelIds: string[]; includeNoMovement: boolean; mergeMatchingNames: boolean }) => api.post('/security/reports/personnel-attendance-preview', options),
  downloadPersonnelAttendancePdf: (options: { startDate: string; endDate: string; restMinutes?: number; personnelIds: string[]; includeNoMovement: boolean; mergeMatchingNames: boolean }) => api.post('/security/reports/personnel-attendance.pdf', options, { responseType: 'blob' }),
  getPersonnelReportDirectory: (params?: any) => api.get('/security/reports/personnel-history', { params }),
  getPersonnelReportHistory: (personnelId: string, params?: any) => api.get(`/security/reports/personnel-history/${personnelId}`, { params }),
  downloadPersonnelReportHistoryPdf: (personnelId: string, filters: any, includeImages: boolean) => api.post(`/security/reports/personnel-history/${personnelId}.pdf`, { filters, includeImages }, { responseType: 'blob' }),
  getSecurityPersonnelShiftHistory: (id: string, params?: any) => api.get(`/security/reports/security-personnel/${id}/shift-history`, { params }),
  exportSecurityReport: (format: 'pdf' | 'excel', params?: any) => api.get('/security/reports/export', { params: { ...params, format }, responseType: 'blob' }),
  
  // Personnel management
  getPersonnel: () => api.get('/security/personnel'),
  getEligiblePersonnelUsers: () => api.get('/security/personnel/eligible-users'),
  assignPersonnel: (data: any) => api.post('/security/personnel', data),
  updatePersonnelStatus: (id: string, isActive: boolean) => api.put(`/security/personnel/${id}/status`, { isActive }),

  // Vehicle gate operations
  getVehiclePairs: (params?: any) => api.get('/security/vehicle-pairs', { params }),
  getVehiclePairPhoto: (photoId: string) => api.get(`/security/vehicle-pairs/photos/${photoId}`, { responseType: 'blob' }),
  getDriverQueue: (history = false) => api.get('/security/driver-queue', { params: { history } }),
  getCanonicalDriverQueue: () => api.get('/security/canonical-driver-queue'),
  getCanonicalDriverQueueHistory: (page: number, signal?: AbortSignal, receiptManagement?: boolean, search?: string) =>
    api.get('/security/canonical-driver-queue', { params: { history: true, page, receiptManagement, search }, signal }),
  getCanonicalDriverQueueEvents: (id: string, signal?: AbortSignal) =>
    api.get(`/security/canonical-driver-queue/${encodeURIComponent(id)}/events`, { signal }),
  viewSentDeliveryCode: (receiptId: string) =>
    api.post<{ data: { code: string; expiresAt: string } }>(
      `/security/delivery-receipts/${encodeURIComponent(receiptId)}/view-sent-code`, {}),
  verifyDeliveryReceipt: (receiptId: string, code: string) =>
    api.post(`/security/delivery-receipts/${encodeURIComponent(receiptId)}/verify`, { code }),
  getDeliveryDestination: (receiptId: string) =>
    api.post<{ data: { confirmationPhone: string | null; deliveryGeneration: number; outcomeVersion: number } }>(
      `/security/delivery-receipts/${encodeURIComponent(receiptId)}/destination`, {}),
  resendDeliveryReceiptCode: (receiptId: string, input: {
    phoneNumber: string; expectedGeneration: number; expectedOutcomeVersion: number;
  }) =>
    api.post<{ data: { status: "PENDING" | "NEEDS_ATTENTION" } }>(
      `/security/delivery-receipts/${encodeURIComponent(receiptId)}/resend`, input),
  changeDeliveryReceipt: (receiptId: string, action: 'return' | 'reopen' | 'override-admission' | 'confirm-paper' | 'cancel-paper', outcomeVersion: number, reason?: string) =>
    api.post(`/security/delivery-receipts/${encodeURIComponent(receiptId)}/${action}`, { outcomeVersion, reason }),
  getCanonicalQueueAdmissionOptions: () =>
    api.get<{ success: boolean; data: GuardAdmissionOptions }>('/security/canonical-driver-queue/admission-options'),
  admitCanonicalQueueTurn: (data: { purpose?: 'PROJECT_RETURN' } & (
    { source: 'INTERNAL' | 'EXTERNAL'; driverId: string; vehicleId?: string } |
    { source: 'CUSTOMER_PICKUP'; vehicleType: string; plate: string; phone: string } |
    { source: 'PERSONAL_PICKUP'; purpose: 'PROJECT_RETURN'; plate: string }
  )) => api.post('/security/canonical-driver-queue', data),
  recordProjectReturnExit: (id: string) => api.post(`/security/canonical-driver-queue/${encodeURIComponent(id)}/project-return-exit`),
  transferProjectReturnToLoading: (id: string) => api.post(`/security/canonical-driver-queue/${encodeURIComponent(id)}/project-return-transfer`),
  completePersonalProjectReturn: (id: string) => api.post(`/security/canonical-driver-queue/${encodeURIComponent(id)}/project-return-complete`),
  makeCanonicalQueueTurnAvailable: (id: string) => api.post(`/security/canonical-driver-queue/${id}/available`),
  returnCanonicalQueueTurnToWaiting: (id: string, reason: string) => api.post(`/security/canonical-driver-queue/${id}/return-to-waiting`, { reason }),
  closeCanonicalQueueTurnWithoutLoading: (id: string, reason: string) => api.post(`/security/canonical-driver-queue/${id}/close-without-loading`, { reason }),
  voidCanonicalQueueTurn: (id: string, reason: string, replacementTurnId?: string) => api.post(`/security/canonical-driver-queue/${id}/void`, { reason, replacementTurnId }),
  getAuthorizedPhysicalExits: () => api.get('/security/exit-desk/authorizations'),
  recordAuthorizedPhysicalExit: (authorizationId: string) => {
    const request = buildAuthorizedPhysicalExitRequest(authorizationId, createClientRequestId());
    return api.post(request.path, request.body, request.config);
  },
  getVehicleMovements: (params?: any) => api.get('/security/vehicle-movements', { params }),
  getReadyExitLoadings: () => api.get('/security/vehicle-movements/ready-exit'),
  createInboundVehicleMovement: (data: any) => api.post('/security/vehicle-movements/inbound', data),
  completeVehicleMovement: (id: string, data: any) => api.put(`/security/vehicle-movements/${id}/complete`, data),
  recordVehicleExit: (data: any) => api.post('/security/vehicle-movements/exit', data),
  voidVehicleMovement: (id: string, reason: string) => api.put(`/security/vehicle-movements/${id}/void`, { reason }),
  addVehicleMovementAttachment: (id: string, data: any) => api.post(`/security/vehicle-movements/${id}/attachments`, data),
  getSupervisorReports: (params?: any) => api.get('/security/supervisor-reports', { params }),
  createSupervisorReport: (data: any) => api.post('/security/supervisor-reports', data),
  getInstantReportCategories: (includeInactive = false) => api.get('/security/instant-report-categories', { params: { includeInactive } }),
  createInstantReportCategory: (data: any) => api.post('/security/instant-report-categories', data),
  updateInstantReportCategory: (id: string, data: any) => api.put(`/security/instant-report-categories/${id}`, data),
  getInstantReportTypes: (includeInactive = false) => api.get('/security/instant-report-types', { params: { includeInactive } }),
  createInstantReportType: (data: any) => api.post('/security/instant-report-types', data),
  updateInstantReportType: (id: string, data: any) => api.put(`/security/instant-report-types/${id}`, data),
  getAttendanceRoster: (params?: any) => api.get('/security/attendance-roster', { params }),
  addAttendanceRosterMember: (data: any) => api.post('/security/attendance-roster', data),
  removeAttendanceRosterMember: (personnelId: string, data: any) => api.put(`/security/attendance-roster/${personnelId}/remove`, data),
  getActiveShiftLog: () => api.get('/security/shift-log/active'),
  createShiftLogEntry: (data: FormData) => api.post('/security/shift-log/entries', data, { headers: { 'Content-Type': 'multipart/form-data' } }),
  getShiftLogParticipants: () => api.get('/security/shift-log/participants'),
  voidShiftLogEntry: (id: string, reason: string) => api.put(`/security/shift-log/entries/${id}/void`, { reason }),
  startPatrol: () => api.post('/security/shift-log/patrols/start'),
  finishPatrol: (id: string, description: string) => api.put(`/security/shift-log/patrols/${id}/finish`, { description }),

  // Exception handling system
  createExceptionRequest: (data: any) => api.post('/security/exceptions/request', data),
  getExceptionRequests: (params?: any) => api.get('/security/exceptions/requests', { params }),
  approveExceptionRequest: (id: string, notes?: string) => 
    api.put(`/security/exceptions/${id}/approve`, { notes }),
  rejectExceptionRequest: (id: string, rejectionReason: string) => 
    api.put(`/security/exceptions/${id}/reject`, { rejectionReason }),
  updateException: (id: string, data: any) => api.put(`/security/exceptions/${id}`, data),
  deleteException: (id: string) => api.delete(`/security/exceptions/${id}`),
  cancelException: (id: string, reason: string) => api.put(`/security/exceptions/${id}/cancel`, { reason }),
  correctException: (id: string, data: any) => api.put(`/security/exceptions/${id}/correct`, data),

  // Mission management
  createMissionAssignment: (data: any) => api.post('/security/missions/assign', data),
  getMissionAssignments: (params?: any) => api.get('/security/missions', { params }),
  approveMissionAssignment: (id: string) => api.put(`/security/missions/${id}/approve`),
  updateMissionAssignment: (id: string, data: any) => api.put(`/security/missions/${id}`, data),
  deleteMissionAssignment: (id: string) => api.delete(`/security/missions/${id}`),
  rejectMissionAssignment: (id: string, reason: string) => api.put(`/security/missions/${id}/reject`, { reason }),
  cancelMissionAssignment: (id: string, reason: string) => api.put(`/security/missions/${id}/cancel`, { reason }),
  correctMissionAssignment: (id: string, data: any) => api.put(`/security/missions/${id}/correct`, data),

  // Digital signature management
  saveAttendanceSignature: (id: string, signatureData: string, signatureType?: string) => 
    api.put(`/security/attendance/${id}/signature`, { signatureData, signatureType }),
  getAttendanceSignature: (id: string) => api.get(`/security/attendance/${id}/signature`),
  validateSignature: (signatureData: string, employeeId: string) => 
    api.post('/security/signature/validate', { signatureData, employeeId }),
});
export const securityAPI = createSecurityAPI(api);

export const personalAPI = {
  getLeaveRequests: (params?: any) => api.get('/personal/leave-requests', { params }),
  getLeaveUsers: () => api.get('/personal/leave-users'),
  createLeaveRequest: (data: any) => api.post('/personal/leave-requests', data),
  updateLeaveRequest: (id: string, data: any) => api.put(`/personal/leave-requests/${id}`, data),
  approveLeaveRequest: (id: string) => api.put(`/personal/leave-requests/${id}/approve`),
  rejectLeaveRequest: (id: string, rejectionReason: string) => api.put(`/personal/leave-requests/${id}/reject`, { rejectionReason }),
  cancelLeaveRequest: (id: string, reason?: string) => api.put(`/personal/leave-requests/${id}/cancel`, { reason }),
};

export const sabalanCalendarAPI = {
  getEntries: (params?: any) => api.get('/sabalan-calendar', { params }),
  createEntry: (data: any) => api.post('/sabalan-calendar', data),
  updateEntry: (id: string, data: any) => api.put(`/sabalan-calendar/${id}`, data),
};

export const hrAuthorizationAPI = {
  getMe: () => api.get('/hr/authorization/me'),
  getContext: () => api.get('/hr/authorization/context', {
    params: { _fresh: Date.now() },
    headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
  }),
  getEffectiveAccess: (userId: string) => api.get(`/hr/authorization/effective-access/${userId}`, {
    params: { _fresh: Date.now() },
    headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' },
  }),
  saveUserAccess: (userId: string, data: {
    preserveFeatureInheritance?: boolean;
    managedFeatures?: string[];
    role: string;
    workspaceLevels: Record<string, string | null>;
    features: Array<{ key: string; level: string }>;
    expiresAt?: string;
    reason: string;
  }) => api.post(`/hr/authorization/user-access/${userId}`, data),
  grantWorkspace: (data: { userId: string; level: 'VIEW' | 'EDIT' | 'ADMIN'; reason: string }) =>
    api.post('/hr/authorization/workspace-grants', data),
  revokeWorkspace: (id: string, reason: string) =>
    api.post(`/hr/authorization/workspace-grants/${id}/revoke`, { reason }),
  grantFeature: (data: { userId: string; featureCode: string; level: 'VIEW' | 'EDIT' | 'ADMIN'; reason: string }) =>
    api.post('/hr/authorization/feature-grants', data),
  revokeFeature: (id: string, reason: string) =>
    api.post(`/hr/authorization/feature-grants/${id}/revoke`, { reason }),
  grantAuthority: (data: { userId: string; authorityCode: string; reason: string }) =>
    api.post('/hr/authorization/business-authorities', data),
  revokeAuthority: (id: string, reason: string) =>
    api.post(`/hr/authorization/business-authorities/${id}/revoke`, { reason }),
  assignResponsibility: (data: {
    assignedUserId: string;
    responsibilityTypeCode: string;
    scopeType: string;
    scopeId?: string;
    assignmentKind: 'PRIMARY' | 'ACTING' | 'SUBSTITUTE';
    principalResponsibilityId?: string;
    reason: string;
  }) => api.post('/hr/authorization/responsibilities', data),
  endResponsibility: (id: string, reason: string) =>
    api.post(`/hr/authorization/responsibilities/${id}/end`, { reason }),
};

// Permissions API
export const permissionsAPI = {
  // Feature permissions
  getFeaturePermissions: (params?: any) => api.get('/permissions/features', { params }),
  getFeatureDefinitions: () => api.get('/permissions/features/definitions'),
  createFeaturePermission: (data: any) => api.post('/permissions/features', data),
  bulkUpsertFeaturePermissions: (data: any) => api.post('/permissions/features/bulk', data),
  updateFeaturePermission: (id: string, data: any) => api.put(`/permissions/features/${id}`, data),
  deleteFeaturePermission: (id: string) => api.delete(`/permissions/features/${id}`),
  getUserFeaturePermissions: (userId: string) => api.get(`/permissions/features/user/${userId}`),
  
  // Role feature permissions
  getRoleFeaturePermissions: (params?: any) => api.get('/permissions/role-features', { params }),
  createRoleFeaturePermission: (data: any) => api.post('/permissions/role-features', data),
  updateRoleFeaturePermission: (id: string, data: any) => api.put(`/permissions/role-features/${id}`, data),
  deleteRoleFeaturePermission: (id: string) => api.delete(`/permissions/role-features/${id}`),
  
  // User features summary
  getUserFeaturesSummary: (userId: string) => api.get(`/permissions/user/${userId}/features`),
};

// Services API
export const servicesAPI = {
  // Services
  getServices: (params?: any) => api.get('/services', { params }),
  getService: (id: string) => api.get(`/services/${id}`),
  createService: (data: any) => api.post('/services', data),
  updateService: (id: string, data: any) => api.put(`/services/${id}`, data),
  deleteService: (id: string) => api.delete(`/services/${id}`),
  toggleServiceStatus: (id: string) => api.patch(`/services/${id}/toggle`),
  
  // Cutting Types
  getCuttingTypes: (params?: any) => api.get('/cutting-types', { params }),
  getCuttingType: (id: string) => api.get(`/cutting-types/${id}`),
  createCuttingType: (data: any) => api.post('/cutting-types', data),
  updateCuttingType: (id: string, data: any) => api.put(`/cutting-types/${id}`, data),
  deleteCuttingType: (id: string) => api.delete(`/cutting-types/${id}`),
  toggleCuttingTypeStatus: (id: string) => api.patch(`/cutting-types/${id}/toggle`),
  
  // Contract tools. Backed by the legacy sub-services API for compatibility.
  getSubServices: (params?: any) => api.get('/sub-services', { params }),
  getSubService: (id: string) => api.get(`/sub-services/${id}`),
  createSubService: (data: any) => api.post('/sub-services', data),
  getOperationMinimumAccess: () => api.get('/sub-services/minimum-access'),
  updateOperationMinimum: (kind: 'tool' | 'finishing', id: string, minimumQuantity: string) =>
    api.patch(`/${kind === 'tool' ? 'sub-services' : 'stone-finishings'}/${id}/minimum`, { minimumQuantity }),
  updateSubService: (id: string, data: any) => api.put(`/sub-services/${id}`, data),
  deleteSubService: (id: string) => api.delete(`/sub-services/${id}`),
  toggleSubServiceStatus: (id: string) => api.patch(`/sub-services/${id}/toggle`),
  getTools: (params?: any) => api.get('/sub-services', { params }),
  getTool: (id: string) => api.get(`/sub-services/${id}`),
  createTool: (data: any) => api.post('/sub-services', data),
  updateTool: (id: string, data: any) => api.put(`/sub-services/${id}`, data),
  deleteTool: (id: string) => api.delete(`/sub-services/${id}`),
  toggleToolStatus: (id: string) => api.patch(`/sub-services/${id}/toggle`),

  // Stair standard lengths
  getStairStandardLengths: (params?: any) => api.get('/stair-standard-lengths', { params }),
  getStairStandardLength: (id: string) => api.get(`/stair-standard-lengths/${id}`),
  createStairStandardLength: (data: any) => api.post('/stair-standard-lengths', data),
  updateStairStandardLength: (id: string, data: any) => api.put(`/stair-standard-lengths/${id}`, data),
  deleteStairStandardLength: (id: string) => api.delete(`/stair-standard-lengths/${id}`),
  toggleStairStandardLengthStatus: (id: string) => api.patch(`/stair-standard-lengths/${id}/toggle`),

  // Layer types
  getLayerTypes: (params?: any) => api.get('/layer-types', { params }),
  getContractLayerTypes: () => api.get('/layer-types/contract-catalog'),
  getLayerType: (id: string) => api.get(`/layer-types/${id}`),
  createLayerType: (data: any) => api.post('/layer-types', data),
  updateLayerType: (id: string, data: any) => api.put(`/layer-types/${id}`, data),
  deleteLayerType: (id: string) => api.delete(`/layer-types/${id}`),
  toggleLayerTypeStatus: (id: string) => api.patch(`/layer-types/${id}/toggle`),

  // Stone finishing services
  getStoneFinishings: (params?: any) => api.get('/stone-finishings', { params }),
  getStoneFinishing: (id: string) => api.get(`/stone-finishings/${id}`),
  createStoneFinishing: (data: any) => api.post('/stone-finishings', data),
  updateStoneFinishing: (id: string, data: any) => api.put(`/stone-finishings/${id}`, data),
  deleteStoneFinishing: (id: string) => api.delete(`/stone-finishings/${id}`),
  toggleStoneFinishingStatus: (id: string) => api.patch(`/stone-finishings/${id}/toggle`),

  downloadCatalogTemplate: (catalog: string) => api.get(`/catalog-excel/${catalog}/template`, { responseType: 'blob' }),
  exportCatalog: (catalog: string) => api.get(`/catalog-excel/${catalog}/export`, { responseType: 'blob' }),
  previewCatalogImport: (catalog: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return api.post(`/catalog-excel/${catalog}/import/preview`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' }
    });
  },
  applyCatalogImport: (catalog: string, importId: string) => api.post(`/catalog-excel/${catalog}/import/apply`, { importId })
};

export const personnelPerformanceAPI = {
  capabilities: () => api.get('/hr/personnel-performance/capabilities'),
  simpleWorkspace: () => api.get('/hr/personnel-performance/simple/workspace'),
  simpleProfiles: () => api.get('/hr/personnel-performance/simple/profiles'),
  simpleHistory: (personnelId: string, page = 1) => api.get(
    `/hr/personnel-performance/simple/history/${encodeURIComponent(personnelId)}`, { params: { page } },
  ),
  createSimpleProfile: (input: unknown) => api.post('/hr/personnel-performance/simple/profiles', input),
  assignSimpleProfile: (input: { personnelId: string; profileId: string }) => api.post('/hr/personnel-performance/simple/profile-assignments', input),
  createSimpleEvaluation: (input: { personnelId: string; evaluationDate: string }) => api.post('/hr/personnel-performance/simple/evaluations', input),
  saveSimpleEvaluation: (evaluationId: string, values: Array<{ indicatorId: string; actual: string }>, reason?: string) => api.put(
    `/hr/personnel-performance/simple/evaluations/${encodeURIComponent(evaluationId)}/draft`, { values, reason },
  ),
  finalizeSimpleEvaluation: (evaluationId: string, input?: { confirmedSeriousViolation?: boolean }) => api.post(`/hr/personnel-performance/simple/evaluations/${encodeURIComponent(evaluationId)}/finalize`, input ?? {}),
  publishSimpleEvaluation: (evaluationId: string) => api.post(`/hr/personnel-performance/simple/evaluations/${encodeURIComponent(evaluationId)}/publish`),
  appealSimpleEvaluation: (evaluationId: string, text: string) => api.post(`/hr/personnel-performance/simple/evaluations/${encodeURIComponent(evaluationId)}/appeal`, { text }),
  resolveSimpleEvaluationAppeal: (evaluationId: string, resolution: string) => api.post(`/hr/personnel-performance/simple/evaluations/${encodeURIComponent(evaluationId)}/resolve-appeal`, { resolution }),
  correctSimpleEvaluation: (evaluationId: string, reason: string) => api.post(
    `/hr/personnel-performance/simple/evaluations/${encodeURIComponent(evaluationId)}/corrections`, { reason },
  ),
  sellerPerformancePolicy: () => api.get('/hr/personnel-performance/seller-policy'),
  behaviorSurveys: () => api.get('/hr/personnel-performance/behavior-surveys'),
  createBehaviorSurvey: (input: unknown) => api.post('/hr/personnel-performance/behavior-surveys', input),
  deleteBehaviorSurvey: (campaignId: string) => api.delete(`/hr/personnel-performance/behavior-surveys/${encodeURIComponent(campaignId)}`),
  updateBehaviorSurvey: (campaignId: string, input: unknown) => api.put(
    `/hr/personnel-performance/behavior-surveys/${encodeURIComponent(campaignId)}`, input,
  ),
  activateBehaviorSurvey: (campaignId: string, input: { opensAt: string; closesAt: string }) => api.post(
    `/hr/personnel-performance/behavior-surveys/${encodeURIComponent(campaignId)}/activate`, input,
  ),
  assignedBehaviorSurveys: () => api.get('/hr/personnel-performance/behavior-surveys/assigned'),
  saveBehaviorSurveyResponse: (campaignId: string, targetPersonnelId: string, input: unknown) => api.put(
    `/hr/personnel-performance/behavior-surveys/${encodeURIComponent(campaignId)}/responses/${encodeURIComponent(targetPersonnelId)}`, input,
  ),
  behaviorSurveyAggregate: (campaignId: string) => api.get(
    `/hr/personnel-performance/behavior-surveys/${encodeURIComponent(campaignId)}/aggregate`,
  ),
  personalBadge: () => api.get('/hr/personnel-performance/badge/me'),
  badges: (personnelIds: string[]) => api.post('/hr/personnel-performance/badges', { personnelIds }),
  history: (personnelId: string) => api.get(`/hr/personnel-performance/history/${encodeURIComponent(personnelId)}`),
  analytics: (input?: { personnelIds?: string[]; reportingFrom?: string; reportingTo?: string }) => api.post('/hr/personnel-performance/analytics', input ?? {}),
  ranking: (input?: { personnelIds?: string[]; reportingFrom?: string; reportingTo?: string }) => api.post('/hr/personnel-performance/ranking', input ?? {}),
  calibrationEvaluators: () => api.get('/hr/personnel-performance/calibration/evaluators'),
  calibration: (evaluatorPersonnelId: string) => api.post('/hr/personnel-performance/calibration', { evaluatorPersonnelId }),
  requestExport: (input: unknown) => api.post('/hr/personnel-performance/exports', input),
  exportStatus: (exportId: string) => api.get(`/hr/personnel-performance/exports/${encodeURIComponent(exportId)}`),
  downloadExport: (exportId: string, token: string) => api.get(`/hr/personnel-performance/exports/${encodeURIComponent(exportId)}/download`, { params: { token }, responseType: 'blob' }),
  createConsequenceHandoff: (input: unknown) => api.post('/hr/personnel-performance/consequence-handoffs', input),
  consequenceHandoff: (handoffId: string) => api.get(`/hr/personnel-performance/consequence-handoffs/${encodeURIComponent(handoffId)}`),
  eligibleConsequenceResults: (personnelId: string, consequenceType: string) => api.get(`/hr/personnel-performance/consequence-handoffs/eligible-results/${encodeURIComponent(personnelId)}`, { params: { consequenceType } }),
  rollout: () => api.get('/hr/personnel-performance/rollout'),
  reconstructReadiness: (input: { measurementFrom: string; measurementTo: string; batchSize?: number }, idempotencyKey: string) => api.post(
    '/hr/personnel-performance/readiness/reconstruct', input, { headers: { 'x-idempotency-key': idempotencyKey } },
  ),
  readinessRun: (runId: string) => api.get(`/hr/personnel-performance/readiness/${encodeURIComponent(runId)}`),
  retryReadiness: (runId: string, batchSize = 100) => api.post(`/hr/personnel-performance/readiness/${encodeURIComponent(runId)}/retry`, { batchSize }),
  supervisorSections: () => api.get('/hr/personnel-performance/supervisor/sections'),
  supervisorSection: (sectionId: string) => api.get(`/hr/personnel-performance/supervisor/sections/${encodeURIComponent(sectionId)}`),
  saveSupervisorDraft: (sectionId: string, payload: unknown) => api.put(`/hr/personnel-performance/supervisor/sections/${encodeURIComponent(sectionId)}/draft`, payload),
  submitSupervisorSection: (sectionId: string, idempotencyKey: string) => api.post(
    `/hr/personnel-performance/supervisor/sections/${encodeURIComponent(sectionId)}/submit`, undefined,
    { headers: { 'x-idempotency-key': idempotencyKey } },
  ),
  reviews: () => api.get('/hr/personnel-performance/reviews'),
  lifecycleSections: () => api.get('/hr/personnel-performance/lifecycle/sections'),
  review: (submissionId: string) => api.get(`/hr/personnel-performance/reviews/${encodeURIComponent(submissionId)}`),
  claimReview: (submissionId: string) => api.post(`/hr/personnel-performance/reviews/${encodeURIComponent(submissionId)}/claim`),
  decideReview: (submissionId: string, input: { decision: 'ACCEPTED' | 'REJECTED' | 'NOT_EVALUABLE'; reason: string; reasonCategory?: string; criterionVersionId?: string; evidenceReferenceId?: string }, idempotencyKey: string) => api.post(
    `/hr/personnel-performance/reviews/${encodeURIComponent(submissionId)}/decision`, input,
    { headers: { 'x-idempotency-key': idempotencyKey } },
  ),
  extendSection: (sectionId: string, input: { dueAt: string; reason: string }) => api.post(`/hr/personnel-performance/sections/${encodeURIComponent(sectionId)}/extend`, input),
  markSectionNotEvaluable: (sectionId: string, input: { reasonCategory: string; reason: string }, idempotencyKey: string) => api.post(
    `/hr/personnel-performance/sections/${encodeURIComponent(sectionId)}/not-evaluable`, input,
    { headers: { 'x-idempotency-key': idempotencyKey } },
  ),
  cancelEvaluation: (evaluationId: string, reason: string) => api.post(`/hr/personnel-performance/evaluations/${encodeURIComponent(evaluationId)}/cancel`, { reason }),
  invalidateEvaluation: (evaluationId: string, reason: string) => api.post(`/hr/personnel-performance/evaluations/${encodeURIComponent(evaluationId)}/invalidate`, { reason }),
  runReminders: () => api.post('/hr/personnel-performance/reminders/run'),
  ownerReferences: () => api.get('/hr/personnel-performance/owner-references'),
  criteria: () => api.get('/hr/personnel-performance/criteria'),
  createCriterion: (content: unknown) => api.post('/hr/personnel-performance/criteria', content),
  updateCriterion: (versionId: string, content: unknown) => api.put(`/hr/personnel-performance/criteria/${versionId}`, content),
  scheduleCriterion: (versionId: string, input: { effectiveFrom: string; reason: string }) => (
    api.post(`/hr/personnel-performance/criteria/${versionId}/schedule`, input)
  ),
  templates: () => api.get('/hr/personnel-performance/templates'),
  createTemplate: (input: unknown) => api.post('/hr/personnel-performance/templates', input),
  updateTemplate: (versionId: string, content: unknown) => api.put(`/hr/personnel-performance/templates/${versionId}`, content),
  scheduleTemplate: (versionId: string, input: { effectiveFrom: string; reason: string }) => (
    api.post(`/hr/personnel-performance/templates/${versionId}/schedule`, input)
  ),
  previewCatalogImport: (manifest: unknown) => api.post('/hr/personnel-performance/catalog-import/preview', manifest),
  applyCatalogImport: (manifest: unknown) => api.post('/hr/personnel-performance/catalog-import/apply', manifest),
  approveCatalogDraft: (artifactType: 'criteria' | 'templates', versionId: string, reason: string) => (
    api.post(`/hr/personnel-performance/catalog-import/${artifactType}/${versionId}/approve`, { reason })
  ),
  policies: () => api.get('/hr/personnel-performance/policies'),
  createPolicy: (input: unknown) => api.post('/hr/personnel-performance/policies', input),
  updatePolicy: (versionId: string, content: unknown) => api.put(`/hr/personnel-performance/policies/${versionId}`, content),
  previewPolicy: (versionId: string, effectiveFrom: string) => api.post(`/hr/personnel-performance/policies/${versionId}/preview`, { effectiveFrom }),
  schedulePolicy: (versionId: string, input: { effectiveFrom: string; reason: string; confirmedPreviewHash: string; confirmedPopulationHash: string }) => (
    api.post(`/hr/personnel-performance/policies/${versionId}/schedule`, input)
  ),
  cancelVersion: (artifactType: 'criteria' | 'templates' | 'policies', versionId: string, reason: string) => (
    api.post(`/hr/personnel-performance/${artifactType}/${versionId}/cancel`, { reason })
  ),
  retireVersion: (artifactType: 'criteria' | 'templates', versionId: string, reason: string) => (
    api.post(`/hr/personnel-performance/${artifactType}/${versionId}/retire`, { reason })
  ),
  activateDuePolicies: (idempotencyKey: string) => api.post(
    '/hr/personnel-performance/activation/run-due-policies',
    undefined,
    { headers: { 'x-idempotency-key': idempotencyKey } },
  ),
  activateDueArtifacts: (idempotencyKey: string) => api.post(
    '/hr/personnel-performance/activation/run-due-artifacts',
    undefined,
    { headers: { 'x-idempotency-key': idempotencyKey } },
  ),
  trace: (traceId: string) => api.get(`/hr/personnel-performance/traces/${encodeURIComponent(traceId)}`),
};

export default api;
