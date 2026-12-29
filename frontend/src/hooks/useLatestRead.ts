'use client';

import { useEffect, useMemo, useState } from 'react';
import { isAxiosError } from 'axios';

type Result<T> = { state: 'ready'; data: T } | { state: 'failed'; message?: string };

// A new filter or explicit retry owns a fresh result, even if the user goes A → B → A.
// Callers memoize read with every input affecting the response.
export function useLatestRead<T>(read: (signal: AbortSignal) => Promise<T>, enabled = true) {
  const [revision, setRevision] = useState(0);
  const request = useMemo(() => ({ read, enabled, revision }), [read, enabled, revision]);
  const [settled, setSettled] = useState<{ request: typeof request; result: Result<T> }>();

  useEffect(() => {
    if (!request.enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      try {
        const data = await request.read(signal);
        if (!signal.aborted) setSettled({ request, result: { state: 'ready', data } });
      } catch (error) {
        if (signal.aborted) return;
        const message = isAxiosError(error) ? error.response?.data?.error : undefined;
        setSettled({ request, result: { state: 'failed', message: typeof message === 'string' ? message : undefined } });
      }
    };
    void run();
    return () => controller.abort();
  }, [request]);

  // Hide old rows during render, including while a search is being debounced.
  const result = settled?.request === request ? settled.result : undefined;
  return { result, retry: () => setRevision(value => value + 1) };
}
