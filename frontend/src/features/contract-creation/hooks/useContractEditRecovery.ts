import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { salesAPI, browserSessionContinuation } from '@/lib/api';
import { browserBuildHandoff } from '@/lib/browserBuildHandoff';
import {
  createCoalescedContractCheckpointState,
  createContractRecoveryEnvelope,
  flushCoalescedContractCheckpoint,
  getContractRecoveryStorageKey,
  parseContractRecoveryEnvelope,
  persistContractRecoveryEnvelope,
  selectNewestContractRecovery,
  type ContractRecoveryEnvelope,
  type ContractRecoveryScope
} from '../utils/contractRecoveryJournal';
import {
  classifyContractEditRecoveryFailure,
  getContractEditRecoveryMessage,
  isGenuineContractRevisionConflict,
  type ContractEditRecoveryBlockReason
} from '../utils/contractEditRecoveryConflictPolicy';
import { shouldRotateUnavailableCreationDraft } from '../services/contractCreationDraftPolicy';

const BROWSER_SESSION_STORAGE_KEY = 'sabalan-contract-browser-session-id';
const CHECKPOINT_DELAY_MS = 250;
const HEARTBEAT_INTERVAL_MS = 25_000;
const ACTIVE_DOCUMENT_BROWSER_SESSION_KEY = '__sabalanContractBrowserSessionId';
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

const createStableClientId = (prefix: string): string => {
  const randomId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  return `${prefix}-${randomId}`;
};

const activeDraftStorageKey = (userId: string, creationEntry?: string) =>
  `sabalan-contract-active-draft:${userId}${creationEntry ? `:${creationEntry}` : ''}`;

export const decideContractRecoveryDelivery = ({
  mode,
  recoveryKey,
  lastRestoredKey,
}: {
  mode: 'offer' | 'restore';
  recoveryKey: string;
  lastRestoredKey: string | null;
}): 'offer' | 'restore' | 'skip' => {
  if (mode === 'offer') return 'offer';
  return lastRestoredKey === recoveryKey ? 'skip' : 'restore';
};

export const getOrCreateContractBrowserSessionId = (): string => {
  if (typeof window === 'undefined') return 'server-render';
  const activeWindow = window as Window & { __sabalanContractBrowserSessionId?: string };
  if (activeWindow[ACTIVE_DOCUMENT_BROWSER_SESSION_KEY]) {
    return activeWindow[ACTIVE_DOCUMENT_BROWSER_SESSION_KEY];
  }
  const existing = window.sessionStorage.getItem(BROWSER_SESSION_STORAGE_KEY);
  const navigation = typeof performance !== 'undefined'
    ? performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    : undefined;
  // sessionStorage survives refresh (which is required for silent recovery), but
  // browsers also copy it when a tab is duplicated. A duplicated/new navigation
  // must receive a new editor identity so it cannot share the original lease.
  if (existing && (navigation?.type === 'reload' || navigation?.type === 'back_forward')) {
    activeWindow[ACTIVE_DOCUMENT_BROWSER_SESSION_KEY] = existing;
    return existing;
  }
  const created = createStableClientId('browser');
  window.sessionStorage.setItem(BROWSER_SESSION_STORAGE_KEY, created);
  activeWindow[ACTIVE_DOCUMENT_BROWSER_SESSION_KEY] = created;
  return created;
};

export const getOrCreateContractDraftId = (
  userId: string,
  contractId?: string | null,
  creationEntry?: string,
): string => {
  if (contractId) return `contract-${contractId}`;
  if (typeof window === 'undefined') return `draft-${userId}`;
  const key = activeDraftStorageKey(userId, creationEntry);
  const existing = window.localStorage.getItem(key);
  if (existing) return existing;
  return createStableClientId('draft');
};

export const activateContractDraftId = (userId: string, draftId: string, creationEntry?: string): void => {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(activeDraftStorageKey(userId, creationEntry), draftId);
  }
};

export const clearActiveContractDraftId = (userId: string, draftId: string, creationEntry?: string): void => {
  if (typeof window !== 'undefined') {
    const key = activeDraftStorageKey(userId, creationEntry);
    if (window.localStorage.getItem(key) === draftId) window.localStorage.removeItem(key);
  }
};

export const createFreshContractDraftId = (userId: string, creationEntry?: string): string => {
  const created = createStableClientId('draft');
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(activeDraftStorageKey(userId, creationEntry));
  }
  return created;
};

interface UseContractEditRecoveryInput<Payload> {
  scope: ContractRecoveryScope | null;
  contractId?: string | null;
  enabled?: boolean;
  discoverCreationDraft?: boolean;
  onDraftDiscovered?: (draftId: string) => void;
  onCreationDraftUnavailable?: () => void;
  onRecoveryAvailable?: (payload: Payload) => void;
  onRestore: (payload: Payload) => void;
  correctionExpiresAt?: string | null;
  captureDraft?: (capturedAt: number) => Payload | null;
}

export const useContractEditRecovery = <Payload>({
  scope,
  contractId,
  enabled = true,
  discoverCreationDraft = false,
  onDraftDiscovered,
  onCreationDraftUnavailable,
  onRecoveryAvailable,
  onRestore,
  correctionExpiresAt,
  captureDraft,
}: UseContractEditRecoveryInput<Payload>) => {
  const scopeKey = scope ? getContractRecoveryStorageKey(scope) : null;
  const [browserSessionId] = useState(getOrCreateContractBrowserSessionId);
  const [leaseToken, setLeaseToken] = useState<string | null>(null);
  const [blockReason, setBlockReason] = useState<ContractEditRecoveryBlockReason | null>(null);
  const [ready, setReady] = useState(false);
  const [checkpointError, setCheckpointError] = useState(false);
  const [takeoverPending, setTakeoverPending] = useState(false);
  const [reloadPending, setReloadPending] = useState(false);
  const reloading = useRef(false);
  const sequenceRef = useRef(0);
  const checkpointState = useMemo(
    () => ({
      ...createCoalescedContractCheckpointState<ContractRecoveryEnvelope<Payload>>(),
      scopeKey
    }),
    [scopeKey]
  );
  const checkpointTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restoredScopeRef = useRef<string | null>(null);
  const onRestoreRef = useRef(onRestore);
  const onRecoveryAvailableRef = useRef(onRecoveryAvailable);
  const onDraftDiscoveredRef = useRef(onDraftDiscovered);
  const onCreationDraftUnavailableRef = useRef(onCreationDraftUnavailable);
  const deactivatedRef = useRef(false);
  const blocked = blockReason !== null;
  const committedCapture = useRef(captureDraft);
  const committedScopeKey=useRef(scopeKey);
  // Capture current committed domain state on demand, not the delayed
  // queueRecovery effect's last payload. Layout runs before event/network work
  // can observe a newly committed editor render.
  useBrowserLayoutEffect(() => { committedCapture.current = captureDraft;committedScopeKey.current=scopeKey; }, [captureDraft,scopeKey]);
  useBrowserLayoutEffect(() => {
    if (!scope || !captureDraft) return;
    return browserBuildHandoff.register({ userId: scope.userId, workflow: 'sales-contract', draftId: scope.draftId,
      schemaVersion: scope.schemaVersion, baseRevision: scope.baseRevision, capturePayloadJson: (capturedAt) => {
        if (deactivatedRef.current) throw Error('CONTRACT_DRAFT_OWNER_INACTIVE');
        const payload = committedCapture.current?.(capturedAt);
        if (payload === null || payload === undefined) throw Error('CONTRACT_DRAFT_CAPTURE_UNAVAILABLE');
        return JSON.stringify(payload);
      } });
  }, [scopeKey, Boolean(captureDraft)]);

  useEffect(() => {
    onRestoreRef.current = onRestore;
  }, [onRestore]);

  useEffect(() => {
    onRecoveryAvailableRef.current = onRecoveryAvailable;
  }, [onRecoveryAvailable]);

  useEffect(() => {
    onDraftDiscoveredRef.current = onDraftDiscovered;
  }, [onDraftDiscovered]);

  useEffect(() => {
    onCreationDraftUnavailableRef.current = onCreationDraftUnavailable;
  }, [onCreationDraftUnavailable]);

  const applyNewestRecovery = useCallback((
    local: ContractRecoveryEnvelope<Payload> | null,
    serverValue: unknown,
    mode: 'offer' | 'restore' = 'restore',
    targetScope: ContractRecoveryScope | null = scope,
  ) => {
    if (!targetScope) return;
    const server = serverValue && typeof serverValue === 'object'
      ? parseContractRecoveryEnvelope<Payload>(JSON.stringify(serverValue), targetScope)
      : null;
    const newest = selectNewestContractRecovery(local, server);
    if (!newest) return;
    sequenceRef.current = Math.max(sequenceRef.current, newest.sequence);
    const restoreKey = `${getContractRecoveryStorageKey(targetScope)}:${newest.sequence}:${newest.updatedAt}`;
    const delivery = decideContractRecoveryDelivery({
      mode,
      recoveryKey: restoreKey,
      lastRestoredKey: restoredScopeRef.current,
    });
    if (delivery === 'skip') return;
    if (delivery === 'offer' && onRecoveryAvailableRef.current) {
      onRecoveryAvailableRef.current(newest.payload);
    } else {
      restoredScopeRef.current = restoreKey;
      onRestoreRef.current(newest.payload);
    }
  }, [scope, scopeKey]);

  const acquire = useCallback(async (takeover: boolean): Promise<boolean> => {
    if (!scope || !scopeKey || deactivatedRef.current) return false;
    if (correctionExpiresAt && Date.parse(correctionExpiresAt) <= Date.now()) {
      setBlockReason('correction-expired');
      setReady(true);
      return false;
    }
    const local = parseContractRecoveryEnvelope<Payload>(
      window.localStorage.getItem(scopeKey),
      scope
    );
    if (takeover) setTakeoverPending(true);
    try {
      const response = await salesAPI.acquireContractEditSession(scope.draftId, {
        contractId,
        browserSessionId,
        schemaVersion: scope.schemaVersion,
        baseRevision: scope.baseRevision,
        takeover
      });
      const result = response.data.data;
      applyNewestRecovery(local, result.recovery, 'restore');
      setLeaseToken(result.session.leaseToken);
      setBlockReason(null);
      setCheckpointError(false);
      setReady(true);
      return true;
    } catch (error: any) {
      const status = error?.response?.status;
      const conflict = error?.response?.data?.data;
      if (shouldRotateUnavailableCreationDraft({
        status,
        code: conflict?.code,
        contractId,
        takeover,
      })) {
        window.localStorage.removeItem(scopeKey);
        checkpointState.pending = null;
        setLeaseToken(null);
        setBlockReason(null);
        setReady(true);
        onCreationDraftUnavailableRef.current?.();
        return false;
      }
      if (status === 409 || status === 403 || takeover) {
        const failure = classifyContractEditRecoveryFailure({
          status,
          code: conflict?.code,
          phase: takeover ? 'takeover' : 'acquire',
          currentBaseRevision: conflict?.currentBaseRevision,
          expectedBaseRevision: scope.baseRevision
        });
        if (failure.applyRecovery) {
          applyNewestRecovery(local, conflict?.recovery);
        }
        setLeaseToken(null);
        setBlockReason(failure.reason);
        setReady(true);
        return false;
      }
      // Offline startup keeps the local recovery visible and retries on reconnect.
      applyNewestRecovery(local, null);
      setReady(true);
      setCheckpointError(true);
      return false;
    } finally {
      if (takeover) setTakeoverPending(false);
    }
  }, [applyNewestRecovery, browserSessionId, checkpointState, contractId, scope, scopeKey, correctionExpiresAt]);

  useEffect(() => {
    if (!ready || !correctionExpiresAt) return;
    const deadline = Date.parse(correctionExpiresAt);
    if (!Number.isFinite(deadline)) return;
    const check = () => {
      if (Date.now() >= deadline) setBlockReason('correction-expired');
    };
    check();
    const timer = window.setInterval(check, 1_000);
    window.addEventListener('focus', check);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', check); };
  }, [correctionExpiresAt, ready]);

  useEffect(() => {
    if (!scope || !scopeKey) return;
    deactivatedRef.current = false;
    setReady(false);
    setLeaseToken(null);
    setBlockReason(null);
    const local = parseContractRecoveryEnvelope<Payload>(
      window.localStorage.getItem(scopeKey),
      scope
    );
    if (!enabled) {
      applyNewestRecovery(local, null, 'offer');
      if (!discoverCreationDraft) {
        setReady(true);
        return;
      }
      void salesAPI.discoverContractCreationDraft(browserSessionId)
        .then(response => {
          const discovered = response.data.data;
          if (!discovered?.draftId || !discovered.recovery) return;
          const discoveredScope: ContractRecoveryScope = {
            ...scope,
            draftId: discovered.draftId
          };
          onDraftDiscoveredRef.current?.(discovered.draftId);
          const discoveredKey = getContractRecoveryStorageKey(discoveredScope);
          const discoveredLocal = parseContractRecoveryEnvelope<Payload>(
            window.localStorage.getItem(discoveredKey),
            discoveredScope
          );
          applyNewestRecovery(discoveredLocal, discovered.recovery, 'offer', discoveredScope);
          setBlockReason(discovered.activeElsewhere ? 'owned-elsewhere' : null);
        })
        .catch(() => {
          setCheckpointError(true);
        })
        .finally(() => setReady(true));
      return;
    }
    applyNewestRecovery(local, null, 'restore');
    void acquire(false);
  }, [
    acquire,
    applyNewestRecovery,
    browserSessionId,
    discoverCreationDraft,
    enabled,
    scope,
    scopeKey
  ]);

  const flushCheckpoint = useCallback((): Promise<void> => {
    if (deactivatedRef.current || !scope || !leaseToken || blocked || checkpointState.pending === null) {
      return Promise.resolve();
    }
    return flushCoalescedContractCheckpoint(checkpointState, envelope =>
      salesAPI.checkpointContractRecovery(scope.draftId, {
        browserSessionId,
        leaseToken,
        schemaVersion: scope.schemaVersion,
        baseRevision: scope.baseRevision,
        recovery: envelope
      })
    ).then(() => {
      setCheckpointError(false);
    }).catch((error: any) => {
      if (error?.response?.status === 409) {
        const conflict = error.response?.data?.data;
        const isRealRevisionConflict = isGenuineContractRevisionConflict({
          code: conflict?.code,
          currentBaseRevision: conflict?.currentBaseRevision,
          expectedBaseRevision: scope.baseRevision
        });
        if (conflict?.code !== 'revision-conflict' || isRealRevisionConflict) {
          const failure = classifyContractEditRecoveryFailure({
            status: error.response.status,
            code: conflict?.code,
            phase: 'checkpoint',
            currentBaseRevision: conflict?.currentBaseRevision,
            expectedBaseRevision: scope.baseRevision
          });
          setLeaseToken(null);
          setBlockReason(failure.reason);
        }
      }
      setCheckpointError(true);
    });
  }, [blocked, browserSessionId, checkpointState, leaseToken, scope]);

  const queueRecovery = useCallback((payload: Payload) => {
    if (deactivatedRef.current || !scope || !scopeKey || blocked) return;
    const envelope = createContractRecoveryEnvelope({
      scope,
      sequence: sequenceRef.current + 1,
      payload
    });
    sequenceRef.current = envelope.sequence;
    checkpointState.pending = envelope;
    const localRecoverySaved = persistContractRecoveryEnvelope(
      window.localStorage,
      scopeKey,
      envelope
    );
    if (!localRecoverySaved) setCheckpointError(true);
    if (checkpointTimerRef.current) clearTimeout(checkpointTimerRef.current);
    checkpointTimerRef.current = setTimeout(() => {
      checkpointTimerRef.current = null;
      void flushCheckpoint();
    }, CHECKPOINT_DELAY_MS);
  }, [blocked, checkpointState, flushCheckpoint, scope, scopeKey]);

  useEffect(() => {
    const handleOnline = () => {
      if (deactivatedRef.current) return;
      if (!leaseToken) {
        void acquire(false);
      } else {
        void flushCheckpoint();
      }
    };
    window.addEventListener('online', handleOnline);
    return () => window.removeEventListener('online', handleOnline);
  }, [acquire, flushCheckpoint, leaseToken]);

  useEffect(() => {
    if (!scope || !leaseToken || blocked) return;
    const heartbeat = () => {
      void salesAPI.heartbeatContractEditSession(scope.draftId, {
        browserSessionId,
        leaseToken,
        baseRevision: scope.baseRevision
      }).catch((error: any) => {
        if (error?.response?.status !== 409) {
          setCheckpointError(true);
          return;
        }
        setLeaseToken(null);
        setBlockReason('ownership-lost');
        setReady(true);
      });
    };
    const timer = window.setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [blocked, browserSessionId, leaseToken, scope]);

  useEffect(() => () => {
    if (checkpointTimerRef.current) clearTimeout(checkpointTimerRef.current);
  }, []);

  const takeover = useCallback(async () => {
    return acquire(true);
  }, [acquire]);

  const activate = useCallback(async () => acquire(false), [acquire]);

  const clearLocalRecovery = useCallback(() => {
    if (scopeKey) window.localStorage.removeItem(scopeKey);
    checkpointState.pending = null;
  }, [checkpointState, scopeKey]);

  const finalizeCommitted = useCallback(() => {
    deactivatedRef.current = true;
    if (checkpointTimerRef.current) {
      clearTimeout(checkpointTimerRef.current);
      checkpointTimerRef.current = null;
    }
    clearLocalRecovery();
    setLeaseToken(null);
    setBlockReason(null);
    setCheckpointError(false);
    setReady(true);
  }, [clearLocalRecovery]);

  const release = useCallback(async () => {
    deactivatedRef.current = true;
    if (!scope || !leaseToken) {
      clearLocalRecovery();
      return;
    }
    try {
      await salesAPI.releaseContractEditSession(scope.draftId, {
        browserSessionId,
        leaseToken,
        baseRevision: scope.baseRevision
      });
    } finally {
      clearLocalRecovery();
      setLeaseToken(null);
      setBlockReason(null);
      setCheckpointError(false);
    }
  }, [browserSessionId, clearLocalRecovery, leaseToken, scope]);

  const discard = useCallback(async () => {
    deactivatedRef.current = true;
    if (!scope) return false;
    try {
      await salesAPI.discardContractCreationDraft(scope.draftId);
      clearLocalRecovery();
      setLeaseToken(null);
      setBlockReason(null);
      return true;
    } catch (error: any) {
      if (error?.response?.status === 404) {
        clearLocalRecovery();
        setLeaseToken(null);
        setBlockReason(null);
        return true;
      }
      setCheckpointError(true);
      return false;
    }
  }, [clearLocalRecovery, scope]);

  const reloadLatestRevision = useCallback(async (payload: Payload | null) => {
    if (reloading.current || !scope || payload === null) return false;
    reloading.current = true; setReloadPending(true);
    try {
      const capturedAt=Date.now(),original=committedCapture.current?.(capturedAt);
      if(original===null||original===undefined)throw Error('CONTRACT_DRAFT_CAPTURE_UNAVAILABLE');
      const payloadJson=JSON.stringify(original);
      const lease=await browserSessionContinuation.acquire();
      const assertCurrent=()=>{
        browserSessionContinuation.assertCurrent(lease);
        if(lease.userId!==scope.userId||committedScopeKey.current!==scopeKey||deactivatedRef.current)throw Error('AUTH_CONTEXT_CHANGED');
      };
      assertCurrent();
      const result=await browserBuildHandoff.preserve(lease,assertCurrent);assertCurrent();
      if(result.status!=='PRESERVED'||JSON.stringify(committedCapture.current?.(capturedAt))!==payloadJson)throw Error('CONTRACT_DRAFT_REFRESH_UNPROVEN');
      // Every active registered child/sibling has qualified preservation.
      // Neither archive nor source recovery is merged into a newer revision.
      window.location.reload();
      return true;
    } catch {
      setCheckpointError(true); return false;
    } finally { reloading.current = false; setReloadPending(false); }
  }, [scope,scopeKey]);

  const reportMutationFailure = useCallback((error: any): string | null => {
    if (error?.response?.data?.code === 'DUTY_SALES_EDIT_EXPIRED') {
      setBlockReason('correction-expired');
      return getContractEditRecoveryMessage('correction-expired');
    }
    const status = error?.response?.status;
    if (status !== 409 && status !== 403) return null;
    const conflict = error?.response?.data?.conflict;
    // Business-rule conflicts share HTTP 409 with edit ownership failures.
    // Only the server's edit-session envelope may revoke the current lease.
    if (!conflict || ![
      'edit-session-missing',
      'edit-session-owned-elsewhere',
      'revision-conflict',
      'draft-owner-mismatch'
    ].includes(conflict.code)) return null;
    if (conflict?.code === 'revision-conflict' && (!scope || !isGenuineContractRevisionConflict({
      code: conflict.code,
      currentBaseRevision: conflict.currentBaseRevision,
      expectedBaseRevision: scope.baseRevision
    }))) {
      setCheckpointError(true);
      return null;
    }
    const failure = classifyContractEditRecoveryFailure({
      status,
      code: conflict?.code,
      phase: 'checkpoint',
      currentBaseRevision: conflict?.currentBaseRevision,
      expectedBaseRevision: scope?.baseRevision
    });
    setLeaseToken(null);
    setBlockReason(failure.reason);
    setReady(true);
    return getContractEditRecoveryMessage(failure.reason);
  }, [scope]);

  return {
    ready,
    blocked,
    blockReason,
    checkpointError,
    takeoverPending,
    reloadPending,
    browserSessionId,
    leaseToken,
    activate,
    takeover,
    reloadLatestRevision,
    reportMutationFailure,
    queueRecovery,
    clearLocalRecovery,
    discard,
    release,
    finalizeCommitted
  };
};
