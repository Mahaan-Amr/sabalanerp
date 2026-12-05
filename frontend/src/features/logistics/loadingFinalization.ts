type LoadingFinalizationPrerequisite = "CANONICAL_ALLOCATION_PRESENT" | "CANONICAL_ALLOCATION_REQUIRED";

export const loadingAllocationRequiredMessage = "برای نهایی‌سازی، تخصیص بار به راننده را ثبت کنید.";

export function loadingFinalizationPrerequisite(loading: {
  sourceKind?: string;
  status?: string;
  finalizationPrerequisite?: LoadingFinalizationPrerequisite | null;
} | null, permitted: boolean) {
  if (!permitted || loading?.status !== "DRAFT" || loading.sourceKind === "PARTNER_CASE") return null;
  return loading.finalizationPrerequisite;
}
