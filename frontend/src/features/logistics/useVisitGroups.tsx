"use client";
import { useState } from "react";
import { ErpBadge, ErpButton } from "@/components/erp";

export function useVisitGroups<T extends { id: string }>(rows: T[], keyOf: (row: T) => string | undefined,
  match: (row: T) => boolean, approved: (row: T) => boolean, searching: boolean, dateOf?: (row: T) => string) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const groups = new Map<string,T[]>();
  const byRow = new Map<string,T[]>();
  for (const row of rows) {
    const key = keyOf(row) || "single:" + row.id;
    const items = groups.get(key) || [];
    items.push(row);
    groups.set(key,items);
    byRow.set(row.id,items);
  }
  const visible: T[] = [];
  const collapsed = new Set<string>();
  for (const [key,items] of Array.from(groups)) {
    if (!items.some(match)) continue;
    if (dateOf) items.sort((a,b) => dateOf(a).localeCompare(dateOf(b)));
    if (items.length > 1 && !searching && !expanded.has(key)) {
      visible.push(items[0]);
      collapsed.add(items[0].id);
    } else visible.push(...items);
  }
  function toggle(row: T) {
    const items = byRow.get(row.id);
    const key = keyOf(row);
    if (!key || !items || items.length < 2 || row.id !== items[0].id) return null;
    if (searching) return <ErpBadge tone="info"><span className="whitespace-nowrap">{items.length.toLocaleString("fa-IR")} بارگیری</span></ErpBadge>;
    return <ErpButton variant="ghost"
      label={`${collapsed.has(row.id) ? "◀" : "▼"} ${items.length.toLocaleString("fa-IR")} بارگیری`}
      onClick={() => setExpanded(current => {
        const next = new Set(current);
        if (next.has(key)) next.delete(key); else next.add(key);
        return next;
      })} />;
  }
  function progress(row: T) {
    const items = byRow.get(row.id);
    return items && collapsed.has(row.id)
      ? `${items.filter(approved).length.toLocaleString("fa-IR")} از ${items.length.toLocaleString("fa-IR")}` : null;
  }
  return { visible, toggle, progress, first: (row: T) => byRow.get(row.id)?.[0] ?? row, selection: (row: T) => collapsed.has(row.id) ? byRow.get(row.id)! : [row] };
}
