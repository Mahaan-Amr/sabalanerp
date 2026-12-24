'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuth } from '@/contexts/AuthContext';
import { resolveSocketUrl, socketConnectionOptionsForProducer } from './socketConnection';
import { browserSessionContinuation } from '@/lib/api';

export type RealtimeHints = Pick<Socket, 'on' | 'off' | 'connected'>;

function activeGeneration(userId: string | undefined) {
  const session = browserSessionContinuation.beginLogin();
  return userId && session.userId === userId && !browserSessionContinuation.snapshot()
    ? session.generation : null;
}

// A tab has one session owner. A same-user login also replaces its generation.
function openConnection(userId: string, generation: number) {
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === 'production' ? '/api' : 'http://localhost:5000');
  const socketUrl = resolveSocketUrl({
    apiUrl,
    browserOrigin: window.location.origin,
    configuredSocketUrl: process.env.NEXT_PUBLIC_SOCKET_URL,
  });
  const socket = io(socketUrl, {
    ...socketConnectionOptionsForProducer(process.env.NEXT_PUBLIC_BROWSER_BUILD_ID || null),
    auth: { expectedUserId: userId },
    forceNew: true,
    autoConnect: false,
    // One retry loop covers transport loss, namespace rejection and server disconnect.
    reconnection: false,
  });

  let disposed = false;
  let timer: number | undefined;
  let delay = 1000;
  let connectedAt: number | undefined;
  const current = () => !disposed && activeGeneration(userId) === generation;

  function retry() {
    window.clearTimeout(timer);
    if (!current()) return;
    if (connectedAt !== undefined && performance.now() - connectedAt >= 30_000) delay = 1000;
    connectedAt = undefined;
    timer = window.setTimeout(connect, delay * (0.75 + Math.random() * 0.25));
    delay = Math.min(delay * 2, 30_000);
  }

  function connect() {
    if (!current()) return;
    // The manager's timeout only covers opening the transport. Bound the
    // namespace handshake as well if a draining server never answers it.
    timer = window.setTimeout(() => {
      socket.disconnect();
      retry();
    }, 30_000);
    // Reauthenticate via the read-only socket handshake. Background retries
    // must not renew idle sessions through HTTP or replay business operations.
    socket.connect();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    unsubscribe();
    window.clearTimeout(timer);
    socket.removeAllListeners();
    socket.disconnect();
  }

  const unsubscribe = browserSessionContinuation.subscribe(() => {
    if (!current()) dispose();
  });
  socket.on('connect', () => {
    window.clearTimeout(timer);
    connectedAt = performance.now();
  });
  socket.on('disconnect', retry);
  socket.on('connect_error', retry);
  connect();
  return { userId, generation, socket, dispose, consumers: 0 };
}

type Connection = ReturnType<typeof openConnection>;
let shared: Connection | undefined;

export const useSocket = () => {
  const { user, isAuthenticated } = useAuth();
  const userId = isAuthenticated ? user?.id : undefined;
  const generation = useSyncExternalStore(browserSessionContinuation.subscribe,
    () => activeGeneration(userId), () => null);
  const [connection, setConnection] = useState<Connection | null>(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    if (!userId || generation === null || activeGeneration(userId) !== generation) return;
    if (!shared || shared.userId !== userId || shared.generation !== generation) {
      shared?.dispose();
      shared = openConnection(userId, generation);
    }
    const entry = shared;
    entry.consumers++;
    const sync = () => setConnected(entry.socket.connected);
    entry.socket.on('connect', sync);
    entry.socket.on('disconnect', sync);
    setConnection(entry);
    sync();
    return () => {
      entry.socket.off('connect', sync);
      entry.socket.off('disconnect', sync);
      if (--entry.consumers === 0) {
        entry.dispose();
        if (shared === entry) shared = undefined;
      }
    };
  }, [userId, generation]);

  const socket: RealtimeHints | null = connection && connection.userId === userId && connection.generation === generation
    ? connection.socket : null;
  return { socket, connected: !!socket && connected, sessionReady: generation !== null };
};
