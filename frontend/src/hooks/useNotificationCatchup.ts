'use client';
import { useCallback, useEffect, useRef } from 'react';
import type { RealtimeHints } from './useSocket';
import { NotificationCatchup, subscribeNotificationHints } from '@/lib/notificationCatchup';
export { isPrivateClientScopeFailure as isNotificationScopeFailure } from '@/lib/privateClientScope';

export function useNotificationCatchup(socket: RealtimeHints | null, read: () => Promise<void>, enabled = true) {
  const active = useRef<NotificationCatchup | null>(null);
  const enabledRef = useRef(enabled);
  const refresh = useCallback(() => {
    if (enabledRef.current) void active.current?.refresh().catch(() => undefined);
  }, []);

  // A socket replacement changes the hints, not the in-flight durable read.
  useEffect(() => {
    const catchup = new NotificationCatchup(async () => {
      if (enabledRef.current) await read();
    });
    active.current = catchup;
    return () => {
      active.current = null;
      catchup.stop();
    };
  }, [read]);

  useEffect(() => {
    enabledRef.current = enabled;
    refresh();
  }, [enabled, read, refresh]);

  useEffect(() => {
    if (!enabled) return;
    return subscribeNotificationHints(socket, refresh, window, document);
  }, [enabled, refresh, socket]);

  return refresh;
}

