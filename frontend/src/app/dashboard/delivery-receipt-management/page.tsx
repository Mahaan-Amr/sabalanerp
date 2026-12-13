"use client";

import { useMemo } from "react";
import { ErpInlineState, ErpPageHeading } from "@/components/erp";
import { useAuth } from "@/contexts/AuthContext";
import { useActorScopedHttp } from "@/hooks/useActorScopedHttp";
import { createSecurityAPI } from "@/lib/api";
import CanonicalQueueHistory from "../security/vehicles/CanonicalQueueHistory";

export default function DeliveryReceiptManagementPage() {
  const { user } = useAuth();
  const api = useActorScopedHttp(user?.id ?? "");
  const securityAPI = useMemo(() => createSecurityAPI(api), [api]);
  if (user?.role !== "MANAGER" && user?.role !== "ADMIN") {
    return <ErpInlineState kind="error" title="پیگیری مدیریتی رسیدهای تحویل در اختیار مدیر یا ادمین است." />;
  }
  return <main className="space-y-4">
    <ErpPageHeading backHref="/dashboard">پیگیری مدیریتی رسیدهای تحویل</ErpPageHeading>
    <CanonicalQueueHistory key={user.id} refresh={0} securityAPI={securityAPI} receiptManagement />
  </main>;
}
