type LoadingFinalizationPrerequisite = "CANONICAL_ALLOCATION_PRESENT" | "CANONICAL_ALLOCATION_REQUIRED";

export const loadingAllocationRequiredMessage = "برای نهایی‌سازی، ثبت تخصیص بار به راننده لازم است.";

export function loadingFinalizationPrerequisite(loading: {
  sourceKind?: string;
  status?: string;
  finalizationPrerequisite?: LoadingFinalizationPrerequisite | null;
} | null) {
  if (loading?.status !== "DRAFT" || loading.sourceKind === "PARTNER_CASE") return null;
  return loading.finalizationPrerequisite;
}
