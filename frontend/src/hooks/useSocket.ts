'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { io, Socket } from 'socket.io-client';
import { useAuth } from '@/contexts/AuthContext';
import { resolveSocketUrl, socketConnectionOptionsForProducer } from './socketConnection';
import { browserSessionContinuation } from '@/lib/api';

export type RealtimeHints = Pick<Socket, 'on' | 'off' | 'connected'>;

export const useSocket = () => {
  const [socket, setSocket] = useState<RealtimeHints | null>(null);
  const [connected, setConnected] = useState(false);
  const { user, isAuthenticated } = useAuth();
  const blockedOwner = useSyncExternalStore(browserSessionContinuation.subscribe, browserSessionContinuation.snapshot, () => null);

  useEffect(() => {
    if (isAuthenticated && user && !blockedOwner) {
      const apiUrl = process.env.NEXT_PUBLIC_API_URL || (process.env.NODE_ENV === 'production' ? '/api' : 'http://localhost:5000');
      const socketUrl = resolveSocketUrl({
        apiUrl,
        browserOrigin: window.location.origin,
        configuredSocketUrl: process.env.NEXT_PUBLIC_SOCKET_URL,
      });

      // Initialize socket connection
      const newSocket = io(socketUrl, { ...socketConnectionOptionsForProducer(process.env.NEXT_PUBLIC_BROWSER_BUILD_ID || null),
        auth: { expectedUserId: user.id } });

      newSocket.on('connect', () => {
        console.log('Socket connected:', newSocket.id);
        setConnected(true);
        
      });

      newSocket.on('disconnect', () => {
        console.log('Socket disconnected');
        setConnected(false);
      });

      newSocket.on('connect_error', (error) => {
        if (process.env.NODE_ENV !== 'production') {
          console.warn('Realtime connection unavailable; retrying.', error.message);
        }
        setConnected(false);
      });

      setSocket(newSocket);

      return () => {
        newSocket.disconnect();
        setSocket(null);
        setConnected(false);
      };
    }
  }, [isAuthenticated, user, blockedOwner]);

  return { socket, connected };
};
