"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { logisticsAPI } from "@/lib/api";
import type { LoadingDriver } from "./LoadingDriverPicker";

type DriverList = {
  loadingId?: string;
  rows: LoadingDriver[];
  receivedAt?: Date;
  pending: boolean;
  failed: boolean;
};

const empty: DriverList = { rows: [], pending: false, failed: false };

export function useLoadingDrivers(loadingId?: string) {
  const [snapshot, setSnapshot] = useState<DriverList>(empty);
  const current = useRef<AbortController | null>(null);
  const cancel = useCallback(() => {
    current.current?.abort();
    current.current = null;
  }, []);
  useEffect(() => cancel, [cancel]);

  const loadDrivers = useCallback(async (id?: string, polling = false) => {
    // A slow but valid request must be allowed to finish between polling ticks.
    if (polling && current.current) return;
    cancel();
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    setSnapshot(previous => ({
      ...(previous.loadingId === id ? previous : empty), loadingId: id, pending: true,
    }));
    try {
      const { data } = await logisticsAPI.getDrivers(id ? { loadingId: id } : undefined, signal);
      if (signal.aborted) return;
      if (data?.success !== true || !Array.isArray(data.data)
        || !data.data.every((row: LoadingDriver) => row?.id && typeof row.queueStatus === "string")) {
        throw new Error("Invalid driver list");
      }
      const rows: LoadingDriver[] = data.data;
      setSnapshot({ loadingId: id, rows, receivedAt: new Date(), pending: false, failed: false });
      return rows;
    } catch (error) {
      if (signal.aborted) return;
      const denied = isAxiosError(error) && [401, 403].includes(error.response?.status ?? 0);
      setSnapshot(previous => ({
        ...(denied || previous.loadingId !== id ? empty : previous),
        loadingId: id, pending: false, failed: true,
      }));
    } finally {
      if (current.current === controller) current.current = null;
    }
  }, [cancel]);

  return { list: snapshot.loadingId === loadingId ? snapshot : empty, loadDrivers, cancel };
}
