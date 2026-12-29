"use client";

import { useMemo } from "react";
import { ErpPageHeading } from "@/components/erp";
import { useAuth } from "@/contexts/AuthContext";
import { useActorScopedHttp } from "@/hooks/useActorScopedHttp";
import { createSecurityAPI } from "@/lib/api";
import CanonicalQueueHistory from "../security/vehicles/CanonicalQueueHistory";

export default function DeliveryReceiptManagementPage() {
  const { user } = useAuth();
  const api = useActorScopedHttp(user?.id ?? "");
  const securityAPI = useMemo(() => createSecurityAPI(api), [api]);
  // The server also recognizes effective company management assignments.
  if (!user) return null;
  return <section aria-labelledby="delivery-receipt-management-heading" className="space-y-4">
    <ErpPageHeading id="delivery-receipt-management-heading" backHref="/dashboard">پیگیری مدیریتی رسیدهای تحویل</ErpPageHeading>
    <CanonicalQueueHistory key={user.id} refresh={0} securityAPI={securityAPI} receiptManagement />
  </section>;
}
