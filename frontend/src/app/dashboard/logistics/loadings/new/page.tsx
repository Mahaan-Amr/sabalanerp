"use client";
import { useLoadingDrivers } from "@/features/logistics/useLoadingDrivers";
import { LoadingDriverPicker, type LoadingDriver, type LoadingDriverSummary } from "@/features/logistics/LoadingDriverPicker";
import { LoadingVisitPanel, useLoadingVisit, reviewOf } from "@/features/logistics/LoadingVisit";
import { remainingAfterRelatedDrafts, exceedsLoadingQuantity, loadingQuantity, normalizeLoadingMetres, sumLoadingQuantities } from "@/features/logistics/loadingQuantity";
import { loadingQuantityLabel, partnerAreaCalculation, partnerLoadingProject, partnerWizardQuantity, type PartnerLoadingRead } from "@/features/logistics/partnerLoadingWizard";
import {
  ErpCheckboxControl,
  ErpField,
  ErpInput,
  ErpSelectionCard,
  ErpGlassWorkflowProgress,
  ErpNeumorphicWorkflowLayout,
  ErpNeumorphicWorkflowNavigation,
  ErpTextarea,
} from "@/components/erp";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  FaBuilding,
  FaFileContract,
  FaRulerCombined,
  FaArrowLeft,
  FaArrowRight,
  FaCheck,
  FaChevronDown,
  FaChevronUp,
  FaClipboardList,
  FaEye,
  FaPlus,
  FaSave,
  FaSearch,
  FaTrash,
  FaTruck,
  FaUser,
} from "react-icons/fa";
import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpEmptyState,
  ErpInlineState,
  ErpPageHeadingContext,
  ErpLoading,
  ErpSummaryGrid,
  ErpSection,
  ErpSegmentedControl,
  ErpSkeleton,
} from "@/components/erp";
import { logisticsAPI } from "@/lib/api";
import { normalizeDigits } from "@/lib/numberFormat";
import { saveCanonicalLoadingDraft } from "@/features/logistics/canonicalLoadingDraftWorkflow";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { userFacingError } from "@/features/dispatch/userFacingError";
import {
  numberFa,
  unitLabels,
} from "../../logistics-ui";

type WizardStep =
  "customer" | "project" | "contracts" | "driver" | "quantities" | "review";
type QuantityMode = "linear" | "direct";
const isLinearUnit = (unit: string) => unit === "meter" || unit === "m";

type DraftLine = {
  key: string;
  source: any;
  groupKey: string;
  groupDisplayName: string;
  groupSnapshot: any;
  mode: QuantityMode;
  quantity: string;
  khatRas: string;
  pieceCount: string;
  plus: string;
  minus: string;
  notes: string;
};

const emptyDriver = {
  firstName: "",
  lastName: "",
  vehiclePlate: "",
  vehicleType: "",
  phone: "",
  nationalCode: "",
};

const steps: Array<{ id: WizardStep; label: string }> = [
  { id: "customer", label: "مشتری" },
  { id: "project", label: "پروژه" },
  { id: "contracts", label: "قراردادها" },
  { id: "driver", label: "راننده" },
  { id: "quantities", label: "مقدار" },
  { id: "review", label: "بازبینی" },
];

const driverFields = [
  ["firstName", "نام"],
  ["lastName", "نام خانوادگی"],
  ["vehiclePlate", "شماره پلاک"],
  ["vehicleType", "نوع ماشین"],
  ["phone", "شماره تماس"],
  ["nationalCode", "کد ملی"],
] as const;

const compactValue = (value: any) => {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value === "number") return numberFa(value);
  return String(value);
};

const productIdentityParts = (snapshot: any = {}) =>
  [
    snapshot.productType,
    snapshot.width ? `عرض ${compactValue(snapshot.width)}` : "",
    snapshot.thickness ? `ضخامت ${compactValue(snapshot.thickness)}` : "",
    snapshot.length
      ? `طول ${compactValue(snapshot.length)}${snapshot.lengthUnit || ""}`
      : "",
    snapshot.squareMeters
      ? `${compactValue(snapshot.squareMeters)} متر مربع`
      : "",
    snapshot.quantity
      ? `مقدار قراردادی ${compactValue(snapshot.quantity)}`
      : "",
    snapshot.preparedUnit ? `واحد ${snapshot.preparedUnit}` : "",
  ].filter(Boolean);

const asList = (value: any) => Array.isArray(value) ? value : value ? [value] : [];

const detailName = (item: any): string => {
  if (typeof item === "string") return item.trim();
  return item?.namePersian || item?.name || item?.title || item?.serviceName || item?.toolName ||
    item?.subService?.namePersian || item?.subService?.name || "";
};

const namedDetail = (category: string, detail: any) => {
  const name = detailName(detail);
  return name ? `${category}: ${name}` : category;
};

const productDetailBadges = (snapshot: any = {}) => {
  const saved = snapshot.snapshot || {};
  const tools = [...asList(snapshot.tools), ...asList(saved.tools), ...asList(saved.meta?.tools), ...asList(saved.selectedTools)];
  const services = [...asList(snapshot.services), ...asList(saved.services), ...asList(saved.selectedServices), ...asList(saved.appliedSubServices)];
  const finishings = [snapshot.finishing, snapshot.finishingName, saved.finishing, saved.stoneFinishing, saved.finishingName,
    ...asList(saved.finishings)].filter(Boolean);
  const cutNames: Record<string, string> = {
    longitudinal: "برش طولی", cross: "برش عرضی", vertical: "برش عمودی", calibration: "کالیبراسیون",
  };
  const cuts = [...asList(saved.cuttingBreakdown), ...asList(saved.cutDetails), ...asList(snapshot.cuttingBreakdown)];
  const layer = saved.layerTypeName || saved.meta?.layerInfo?.layerTypeName;
  const details = [
    ...tools.map(item => namedDetail("ابزار", item)),
    ...services.map(item => {
      const kind = item?.selectedEdges?.length || item?.edges?.length ? "ابزار" : "خدمات";
      return namedDetail(kind, item);
    }),
    ...finishings.map(item => namedDetail("پرداخت", item)),
    ...cuts.map(item => cutNames[item?.type] || "برش"),
    layer ? `لایه: ${layer}` : "",
    saved.isMandatory && Number(saved.mandatoryPercentage) > 0
      ? `حکمی: ${numberFa(saved.mandatoryPercentage)}٪` : "",
  ].filter(Boolean);
  return Array.from(new Set(details));
};

function LoadingProductDetails({ snapshot }: { snapshot: any }) {
  const details = productDetailBadges(snapshot);
  if (!details.length && !snapshot?.description) return null;
  return (
    <div className="mt-2 space-y-1">
      {details.length > 0 && (
        <div aria-label="خدمات ثبت‌شده" className="flex flex-wrap gap-1">
          {details.map(detail => <ErpBadge key={detail} tone="info">{detail}</ErpBadge>)}
        </div>
      )}
      {snapshot?.description && <p className="text-xs font-normal sds-text-secondary">{snapshot.description}</p>}
    </div>
  );
}

const sourceWithGroup = (source: any, group: any) => ({
  ...source,
  groupKey: group.groupKey,
  groupDisplayName: group.displayName,
  groupSnapshot: group.productSnapshot,
});

const lineFromSource = (source: any): DraftLine => ({
  key: `${source.contractItemId}-${Date.now()}-${Math.random().toString(36).slice(2)}`,
  source,
  groupKey: source.groupKey || `${source.productId}-${source.contractItemId}`,
  groupDisplayName:
    source.groupDisplayName || source.productSnapshot?.name || "محصول",
  groupSnapshot: source.groupSnapshot || source.productSnapshot,
  mode: isLinearUnit(source.unit) ? "linear" : "direct",
  quantity: "",
  khatRas: "",
  pieceCount: "",
  plus: "0",
  minus: "0",
  notes: "",
});

const lineFromLoadingLine = (line: any): DraftLine => {
  const sourceSnapshot = line.sourceSnapshot || {};
  const productSnapshot = line.productSnapshot || {};
  const source = {
    contractId: line.sourceContractId,
    contractNumber:
      sourceSnapshot.contractNumber ||
      line.sourceContract?.contractNumber ||
      "",
    contractItemId: line.sourceContractItemId,
    contractedQuantity:
      sourceSnapshot.contractedQuantity ||
      line.sourceContractItem?.quantity ||
      0,
    remainingQuantity: sourceSnapshot.remainingQuantityExact ?? sourceSnapshot.remainingQuantity ?? line.quantity,
    unit: line.unit,
    unitLabel: unitLabels[line.unit] || "واحد ثبت‌شده",
    productSnapshot,
    groupKey:
      sourceSnapshot.groupKey ||
      `${line.productId}-${line.sourceContractItemId}`,
    groupDisplayName: productSnapshot.name || "محصول",
    groupSnapshot: productSnapshot,
  };

  return {
    key: line.id || `${line.sourceContractItemId}-${Date.now()}`,
    source,
    groupKey: source.groupKey,
    groupDisplayName: source.groupDisplayName,
    groupSnapshot: productSnapshot,
    mode: line.khatRas || line.pieceCount ? "linear" : "direct",
    quantity:
      line.khatRas || line.pieceCount ? "" : String(line.quantity || ""),
    khatRas: line.khatRas ? String(line.khatRas) : "",
    pieceCount: line.pieceCount ? String(line.pieceCount) : "",
    plus: String(line.plus || 0),
    minus: String(line.minus || 0),
    notes: line.notes || "",
  };
};

type CustomerLookup =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; customers: any[] };

type LoadingCustomer = { id: string; customerName: string; companyName?: string; projectId?: string };

const customerLookupError = "دریافت مشتری‌های قابل بارگیری ناموفق بود.";

export default function NewLoadingPage() {
  const mutationLock = useRef(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const draftId = searchParams.get("draftId");
  const partnerCreateKey = useRef<{ selection: string; key: string } | null>(null);
  const partnerProjectLock = useRef(false);
  const partnerOpenedFromProject = useRef<string | null>(null);

  const [activeQuantityDriverId, setActiveQuantityDriverId] = useState("");
  const [step, setStep] = useState<WizardStep>("customer");
  const [customerSearch, setCustomerSearch] = useState("");
  const [customerLookup, setCustomerLookup] = useState<CustomerLookup>({ status: "loading" });
  const customerRequest = useRef(0);
  const [selectedCustomer, setSelectedCustomer] = useState<LoadingCustomer | null>(null);
  const [projects, setProjects] = useState<any[]>([]);
  const [draft, setDraft] = useState<any>(null);
  const addTo = searchParams.get("addTo");
  const { visit, failed: visitFailed } = useLoadingVisit(draft?.id || addTo || undefined, draft?.updatedAt);
  const related = Boolean(draft?.id && (draft.visitTurnId || (visit && visit.rows.length > 1)));
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const attach = async (selection: {projectId?: string; expected?: unknown; deliveryId?: string; idempotencyKey?: string}) => {
    if (!addTo) return;
    if (!visit?.adding) throw new Error("درخواست افزودن بارگیری فعال نیست.");
    const response = await logisticsAPI.changeLoadingVisit(addTo, { action: "create", version: visit.version, ...selection });
    const targetId = response.data.data.loadingId;
    location.replace("/dashboard/logistics/loadings/new?draftId=" + encodeURIComponent(targetId));
  };
  const [remaining, setRemaining] = useState<any>(null);
  const [expandedContracts, setExpandedContracts] = useState<
    Record<string, boolean>
  >({});
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );
  const [lines, setLines] = useState<DraftLine[]>([]);
  const [draftRetry, setDraftRetry] = useState(0);
  const driverScope = draft?.id || draftId || undefined;
  const { list: driverList, loadDrivers, cancel: cancelDrivers } = useLoadingDrivers(driverScope);
  const drivers = driverList.rows;
  const [driverSearch, setDriverSearch] = useState("");
  const [selectedDriverIds, setSelectedDriverIds] = useState<string[]>([]);
  const [driverLineInputs, setDriverLineInputs] = useState<
    Record<string, Record<string, Partial<DraftLine>>>
  >({});
  const [notes, setNotes] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const editVersion = useRef(0);
  const [unsaved, setUnsaved] = useState(false);
  const [finalizationUncertain, setFinalizationUncertain] = useState(false);
  useEffect(() => { setUnsaved(false); setFinalizationUncertain(false); }, [draft?.id]);
  const markEdited = () => {
    editVersion.current++;
    setUnsaved(true);
    setMessage("");
  };
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  const [selectingProjectId, setSelectingProjectId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const partnerDraft: PartnerLoadingRead | undefined = draft?.source?.sourceKind === "PARTNER_CASE" ? draft : undefined;
  const selectedPersonalTurn = (draft?.guardQueueTurns || []).find((turn: any) =>
    turn.driverSource === "PERSONAL_PICKUP" && turn.status === "RESERVED_FOR_LOADING" && selectedDriverIds.includes(turn.id));
  const personalTurnId = partnerDraft?.personalTurnId || selectedPersonalTurn?.id;
  const personalPickup = Boolean(personalTurnId) || drivers.some(driver => driver.source === "PERSONAL_PICKUP" && selectedDriverIds.includes(driver.id));

  const selectedProject = remaining?.project || draft?.project || projects.find(project => project.id === draft?.projectId);

  const selectedSourceIds = useMemo(
    () => new Set(lines.map((line) => line.source.contractItemId)),
    [lines],
  );
  const selectedDrivers = useMemo<LoadingDriverSummary[]>(
    () =>
      selectedDriverIds
        .map((id) => drivers.find((driver) => driver.id === id) ||
          (personalTurnId === id ? { id, source: "PERSONAL_PICKUP", firstName: "راننده شخصی", lastName: "", vehicleType: "سواری" } : null))
        .filter(driver => driver !== null),
    [drivers, selectedDriverIds, personalTurnId],
  );

  const contracts = useMemo(() => {
    const byContract = new Map<string, any>();
    for (const group of remaining?.groups || []) {
      for (const rawSource of group.sources || []) {
        if (Number(rawSource.remainingQuantity || 0) <= 0 &&
            !(partnerDraft && selectedSourceIds.has(rawSource.contractItemId))) continue;
        const source = sourceWithGroup(rawSource, group);
        if (!byContract.has(source.contractId)) {
          byContract.set(source.contractId, {
            id: source.contractId,
            contractNumber: source.contractNumber,
            contractStatus: source.contractStatus,
            rows: [],
          });
        }
        byContract.get(source.contractId).rows.push(source);
      }
    }
    return Array.from(byContract.values()).sort((a, b) =>
      String(a.contractNumber).localeCompare(String(b.contractNumber)),
    );
  }, [remaining, partnerDraft, selectedSourceIds]);

  const groupedLines = useMemo(() => {
    const groups = new Map<
      string,
      {
        key: string;
        displayName: string;
        snapshot: any;
        unit: string;
        unitLabel: string;
        lines: DraftLine[];
      }
    >();
    for (const line of lines) {
      if (!groups.has(line.groupKey)) {
        groups.set(line.groupKey, {
          key: line.groupKey,
          displayName: line.groupDisplayName,
          snapshot: line.groupSnapshot,
          unit: line.source.unit,
          unitLabel: unitLabels[line.source.unit] || "واحد ثبت‌شده",
          lines: [],
        });
      }
      groups.get(line.groupKey)!.lines.push(line);
    }
    return Array.from(groups.values());
  }, [lines]);

  const loadCustomers = useCallback(async (query = "") => {
    const request = ++customerRequest.current;
    setCustomerLookup({ status: "loading" });
    const search = normalizeDigits(query.trim());
    try {
      const { data } = await logisticsAPI.getLoadableCustomers(
        search ? { search } : undefined,
      );
      if (request !== customerRequest.current) return;
      setCustomerLookup(data.success
        ? { status: "ready", customers: data.data }
        : { status: "error", message: customerLookupError });
    } catch (err) {
      if (request !== customerRequest.current) return;
      setCustomerLookup({
        status: "error",
        message: userFacingError(err, customerLookupError),
      });
    }
  }, []);

  const loadCustomerProjects = async (customer: LoadingCustomer) => {
    setError("");
    setSelectedCustomer(customer);
    setProjects([]);
    if (!partnerDraft || customer.id !== partnerDraft.source.recipient.customerId) {
      setDraft(null);
      setRemaining(null);
      setLines([]);
    }
    try {
      const response = await logisticsAPI.getCustomerProjects(customer.id, customer.projectId);
      if (response.data.success) setProjects(response.data.data);
      setStep("project");
    } catch (err: any) {
      setError(
        userFacingError(err, "دریافت پروژه‌های قابل بارگیری ناموفق بود."),
      );
    }
  };

  const loadRemaining = async (projectId: string) => {
    const response = await logisticsAPI.getRemaining(projectId);
    if (response.data.success) setRemaining(response.data.data);
  };

  const syncDriverState = (loadingDraft: any, draftLines: DraftLine[]) => {
    const canonicalIds = (loadingDraft?.guardQueueTurns || [])
      .filter(
        (turn: any) =>
          turn.status === "RESERVED_FOR_LOADING" &&
          turn.loadingId === loadingDraft.id,
      )
      .map((turn: any) => turn.id);
    const canonicalDraftIds = (
      loadingDraft?.canonicalAllocationDrafts || []
    ).map((allocation: any) => allocation.queueTurnId);
    const legacyIds = (loadingDraft?.driverAssignments || [])
      .map((assignment: any) => assignment.queueTurnId)
      .filter(Boolean);
    setSelectedDriverIds(
      Array.from(
        new Set([...canonicalIds, ...canonicalDraftIds, ...legacyIds]),
      ),
    );

    const lineKeyBySourceId = new Map(
      draftLines.map((line) => [line.source.contractItemId, line.key]),
    );
    const restoredInputs: Record<
      string,
      Record<string, Partial<DraftLine>>
    > = {};
    for (const allocation of loadingDraft?.canonicalAllocationDrafts || []) {
      restoredInputs[allocation.queueTurnId] = {};
      for (const line of allocation.lines || []) {
        const lineKey = lineKeyBySourceId.get(line.sourceContractItemId);
        if (!lineKey) continue;
        restoredInputs[allocation.queueTurnId][lineKey] = {
          mode: "direct",
          quantity: isLinearUnit(line.unit) ? normalizeLoadingMetres(String(line.quantity)) : String(line.quantity),
        };
      }
    }
    setDriverLineInputs(restoredInputs);
  };

  useEffect(() => {
    void loadCustomers();
    return () => { customerRequest.current++; };
  }, [loadCustomers]);

  useEffect(() => {
    if (!draftId) void loadDrivers();
    return cancelDrivers;
  }, [draftId, cancelDrivers, loadDrivers]);

  useEffect(() => {
    if (loading || !draft?.id || step !== "driver") return;
    void loadDrivers(draft.id);
    const handle = window.setInterval(() => {
      void loadDrivers(draft.id, true);
    }, 5000);
    return () => window.clearInterval(handle);
  }, [draft?.id, loading, step, loadDrivers]);

  useEffect(() => {
    if (!draftId) return;
    let active = true;
    const loadDraft = async () => {
      setLoading(true);
      setError("");
      try {
        const response = await logisticsAPI.getLoading(draftId);
        if (!active || !response.data.success) return;
        const loadingDraft = response.data.data;
        if (loadingDraft.source?.sourceKind === "PARTNER_CASE") {
          const loading: PartnerLoadingRead = loadingDraft;
          if (loading.status !== "DRAFT") {
            setDraft(loading);
            router.replace(`/dashboard/logistics/loadings/${encodeURIComponent(loading.loadingId)}`);
            return;
          }
          const project = partnerLoadingProject(loading);
          const fromProject = partnerOpenedFromProject.current === loading.loadingId;
          const activeAllocations = loading.allocations.filter(allocation => allocation.reservationActive);
          const chosenRows = new Set(loading.selectedRowIds ?? activeAllocations.flatMap(allocation =>
            allocation.lines.map(line => line.productRowId)));
          const available = new Map(loading.remainingRows?.map(row => [row.productRowId, row.quantity]));
          const groups = loading.source.rows.map(row => {
            const finished = loading.finishedAreas?.[row.productRowId];
            const productSnapshot = { name: row.description, ...(finished && {
              squareMeters: loadingQuantityLabel(finished.planned),
            }) };
            return { groupKey: row.productRowId, displayName: row.description, productSnapshot, sources: [{
              contractId: loading.source.owner.caseId, contractItemId: row.productRowId,
              contractNumber: loading.contractNumber, contractedQuantity: finished?.planned ?? row.plannedQuantity,
              finishedArea: finished,
              remainingQuantity: finished?.remaining ?? (loading.remainingRows ? available.get(row.productRowId) ?? "0" : row.plannedQuantity),
              unit: row.unit, unitLabel: finished ? "متر مربع قطعه آماده" : unitLabels[row.unit] || row.unit, productSnapshot,
              areaWidthMeters: loading.areaWidthsMeters?.[row.productRowId],
            }] };
          });
          const draftLines = groups.flatMap(group => group.sources
            .filter(source => chosenRows.has(source.contractItemId))
            .map(source => lineFromSource(sourceWithGroup(source, group))));
          const keyByRow = new Map(draftLines.map(line => [line.source.contractItemId, line.key]));
          const restored = Object.fromEntries(activeAllocations.map(allocation => [
            allocation.queueTurnId, Object.fromEntries(allocation.lines.flatMap(line => {
              const key = keyByRow.get(line.productRowId);
              return key ? [[key, line.areaCalculation
                ? { mode: "linear" as const, ...line.areaCalculation }
                : { mode: "direct" as const, quantity: line.quantity }]] : [];
            })),
          ]));
          const queueDrivers = await loadDrivers(loading.loadingId);
          // Restoring this draft requires its actual reservations, never an empty fallback.
          if (!active) return;
          if (!queueDrivers) {
            setDraft(null);
            return;
          }
          partnerOpenedFromProject.current = null;
          const selectedIds = loading.personalTurnId ? [loading.personalTurnId] : queueDrivers
            .filter(driver => driver.canonicalQueueStatus === "RESERVED_FOR_LOADING").map(driver => driver.id);
          setDraft({ ...loading, id: loading.loadingId, projectId: project.id, project });
          setSelectedCustomer(current => ({
            ...(current?.id === project.customerId ? current : {}),
            id: project.customerId, customerName: loading.source.recipient.displayName,
          }));
          setProjects(current => fromProject && current.some(item => item.id === project.id) ? current : [project]);
          setRemaining({ project, groups });
          setNotes(loading.notes || "");
          setLines(draftLines);
          setSelectedDriverIds(selectedIds);
          setDriverLineInputs(restored);
          setStep(fromProject || !draftLines.length ? "contracts" : selectedIds.length ? "quantities" : "driver");
          setMessage(fromProject ? "پیش‌نویس بارگیری ساخته شد." : "پیش‌نویس بارگیری برای ویرایش باز شد.");
          return;
        }
        setDraft(loadingDraft);
        setSelectedCustomer({
          id: loadingDraft.customerId,
          customerName:
            `${loadingDraft.customer?.firstName || ""} ${loadingDraft.customer?.lastName || ""}`.trim(),
          companyName: loadingDraft.customer?.companyName,
        });
        setProjects([
          {
            id: loadingDraft.projectId,
            projectName: loadingDraft.project?.projectName,
            address: loadingDraft.project?.address,
            city: loadingDraft.project?.city,
            customerId: loadingDraft.customerId,
          },
        ]);
        setNotes(loadingDraft.notes || "");
        const draftLines = (loadingDraft.lines || []).map(lineFromLoadingLine);
        syncDriverState(loadingDraft, draftLines);
        setLines(draftLines);
        const hasReservedDriver = (loadingDraft.guardQueueTurns || []).some(
          (turn: any) =>
            turn.status === "RESERVED_FOR_LOADING" &&
            turn.loadingId === loadingDraft.id,
        );
        const nextStep = !draftLines.length ? "contracts"
          : hasReservedDriver || loadingDraft.vehiclePairId ? "quantities" : "driver";
        // Opening the driver step already starts a lookup and polling.
        if (nextStep !== "driver") await loadDrivers(loadingDraft.id);
        if (!active) return;
        await loadRemaining(loadingDraft.projectId);
        if (!active) return;
        setMessage("پیش‌نویس بارگیری برای ویرایش باز شد.");
        setStep(nextStep);
      } catch (err: any) {
        if (active) setError(userFacingError(err, "دریافت پیش‌نویس ناموفق بود."));
      } finally {
        if (active) setLoading(false);
      }
    };
    loadDraft();
    return () => { active = false; };
  }, [draftId, draftRetry, loadDrivers, router]);

  const selectPartnerDelivery = async (project: ReturnType<typeof partnerLoadingProject>) => {
    if (partnerProjectLock.current || selectingProjectId) return;
    if (partnerDraft && draft.projectId === project.id) {
      setStep("contracts");
      return;
    }
    partnerProjectLock.current = true;
    setSelectingProjectId(project.id);
    setError("");
    try {
      const selection = `${project.id}:${project.owner.revision}`;
      if (partnerCreateKey.current?.selection !== selection) partnerCreateKey.current = { selection, key: crypto.randomUUID() };
      if (addTo) return await attach({ deliveryId: project.deliveryId, expected: project.owner, idempotencyKey: partnerCreateKey.current.key });
      const { data } = await logisticsAPI.createLoading({
        sourceKind: "PARTNER_CASE", expected: project.owner, deliveryId: project.deliveryId,
        idempotencyKey: partnerCreateKey.current.key, reason: "شروع بارگیری از پروژه مشتری",
      });
      partnerOpenedFromProject.current = data.data.loadingId;
      router.replace(`/dashboard/logistics/loadings/new?draftId=${encodeURIComponent(data.data.loadingId)}`);
    } catch (err) {
      setError(userFacingError(err, "ساخت پیش‌نویس بارگیری ناموفق بود."));
    } finally {
      partnerProjectLock.current = false;
      setSelectingProjectId("");
    }
  };

  const selectProject = async (projectId: string, forceNew = false) => {
    setError("");
    setMessage("");
    setSelectingProjectId(projectId);
    try {
      if (addTo) return await attach({ projectId });
      const response = await logisticsAPI.createOrResumeDraft(projectId, {
        forceNew,
      });
      if (!response.data.success) return;
      const loadingDraft = response.data.data;
      setDraft(loadingDraft);
      setNotes(loadingDraft.notes || "");
      const draftLines = (loadingDraft.lines || []).map(lineFromLoadingLine);
      syncDriverState(loadingDraft, draftLines);
      setLines(draftLines);
      await loadRemaining(projectId);
      setMessage(
        response.data.resumed
          ? "پیش‌نویس فعال این پروژه ادامه داده شد."
          : "پیش‌نویس بارگیری ساخته شد.",
      );
      setStep("contracts");
    } catch (err: any) {
      setError(userFacingError(err, "ساخت پیش‌نویس ناموفق بود."));
    } finally {
      setSelectingProjectId("");
    }
  };

  const updateLine = (key: string, patch: Partial<DraftLine>) => {
    markEdited();
    setLines((current) =>
      current.map((line) => (line.key === key ? { ...line, ...patch } : line)),
    );
  };

  const removeLine = (key: string) => {
    markEdited();
    setLines((current) => current.filter((line) => line.key !== key));
  };

  const toggleSource = (source: any) => {
    markEdited();
    if (selectedSourceIds.has(source.contractItemId)) {
      setLines((current) =>
        current.filter(
          (line) => line.source.contractItemId !== source.contractItemId,
        ),
      );
      return;
    }
    setLines((current) => [...current, lineFromSource(source)]);
  };

  const ordinaryQuantity = (line: DraftLine) => {
    const value = loadingQuantity(line);
    if (value === null || !isLinearUnit(line.source.unit)) return value;
    const rounded = normalizeLoadingMetres(value);
    return value !== "0" && rounded === "0" ? null : rounded;
  };
  const calculateLineQuantity = (line: DraftLine) => Number(ordinaryQuantity(line));

  const liveBalances = useMemo(() => {
    const balances = new Map<string, string>();
    for (const group of remaining?.groups || []) {
      for (const row of group.sources || []) {
        balances.set(row.contractItemId, String(row.remainingQuantityExact ?? row.remainingQuantity));
      }
    }
    return balances;
  }, [remaining]);

  const remainingFor = (line: DraftLine) => {
    const value = liveBalances.get(line.source.contractItemId)
      ?? String(line.source.remainingQuantityExact ?? line.source.remainingQuantity);
    const amounts = visit?.rows.filter(r => r.status === "DRAFT" && r.id !== draft?.id)
      .flatMap(r => r.lines.filter(l => l.unit === line.source.unit && (partnerDraft
        ? r.partnerCaseId === partnerDraft.source.owner.caseId && l.productRowId === line.source.contractItemId
        : l.sourceContractItemId === line.source.contractItemId)).map(l => String(l.quantity))) || [];
    const net = amounts.length ? remainingAfterRelatedDrafts(value, amounts) : value;
    return !partnerDraft && isLinearUnit(line.source.unit) ? normalizeLoadingMetres(net) : net;
  };

  const lineWithDriverInput = (
    driverIdValue: string,
    line: DraftLine,
  ): DraftLine => ({
    ...line,
    ...(driverLineInputs[driverIdValue]?.[line.key] || {}),
  });

  const calculateDriverLineQuantity = (
    driverIdValue: string,
    line: DraftLine,
  ) => {
    const input = lineWithDriverInput(driverIdValue, line);
    return partnerDraft ? Number(partnerWizardQuantity(input, line.source.areaWidthMeters)) : calculateLineQuantity(input);
  };

  const driverAmounts = (line: DraftLine) => selectedDriverIds.map(id =>
    partnerDraft ? partnerWizardQuantity(lineWithDriverInput(id, line), line.source.areaWidthMeters)
      : ordinaryQuantity(lineWithDriverInput(id, line)));

  const totalQuantityText = (line: DraftLine) =>
    sumLoadingQuantities(driverAmounts(line).map(amount => amount ?? "0"));

  const calculateTotalLineQuantity = (line: DraftLine) => Number(totalQuantityText(line));

  const driverQuantityLabel = (id: string, line: DraftLine) => line.source.finishedArea
    ? loadingQuantityLabel(partnerWizardQuantity(lineWithDriverInput(id, line), line.source.areaWidthMeters) ?? "—")
    : numberFa(calculateDriverLineQuantity(id, line));

  const totalQuantityLabel = (line: DraftLine) => line.source.finishedArea
    ? loadingQuantityLabel(totalQuantityText(line)) : numberFa(calculateTotalLineQuantity(line));

  const driverCarriesAny = (driverIdValue: string) =>
    lines.some((line) => calculateDriverLineQuantity(driverIdValue, line) > 0);

  const updateDriverLineInput = (
    driverIdValue: string,
    lineKey: string,
    patch: Partial<DraftLine>,
  ) => {
    markEdited();
    setDriverLineInputs((current) => ({
      ...current,
      [driverIdValue]: {
        ...(current[driverIdValue] || {}),
        [lineKey]: { ...(current[driverIdValue]?.[lineKey] || {}), ...patch },
      },
    }));
  };

  const fillLineWithRemaining = (line: DraftLine) => {
    updateLine(line.key, {
      mode: "direct",
      quantity: remainingFor(line),
      khatRas: "",
      pieceCount: "",
      plus: "0",
      minus: "0",
    });
  };

  const buildLoadingPayload = () => ({
    projectId: draft?.projectId,
    notes,
    lines: lines.map((line) => {
      const quantity = selectedDriverIds.length
        ? totalQuantityText(line)
        : ordinaryQuantity(line) ?? "0";
      return {
        sourceContractItemId: line.source.contractItemId,
        unit: line.source.unit,
        quantity,
        khatRas: null,
        pieceCount: null,
        plus: 0,
        minus: 0,
        productSnapshot: line.source.productSnapshot,
        sourceSnapshot: {
          contractId: line.source.contractId,
          contractNumber: line.source.contractNumber,
          contractItemId: line.source.contractItemId,
          contractedQuantity: line.source.contractedQuantity,
          remainingQuantity: line.source.remainingQuantity,
          groupKey: line.groupKey,
        },
        notes: line.notes,
      };
    }),
  });

  const buildCanonicalAllocations = () =>
    selectedDriverIds.map((queueTurnId) => ({
      queueTurnId,
      lines: lines.map((line) => {
        const driverLine = lineWithDriverInput(queueTurnId, line);
        return {
          sourceContractItemId: line.source.contractItemId,
          unit: line.source.unit,
          quantity: ordinaryQuantity(driverLine),
          khatRas: driverLine.mode === "linear" ? driverLine.khatRas : null,
          pieceCount:
            driverLine.mode === "linear" ? driverLine.pieceCount : null,
          plus: driverLine.mode === "linear" ? driverLine.plus : 0,
          minus: driverLine.mode === "linear" ? driverLine.minus : 0,
          productSnapshot: line.source.productSnapshot,
          sourceSnapshot: {
            contractId: line.source.contractId,
            contractNumber: line.source.contractNumber,
            contractItemId: line.source.contractItemId,
            contractedQuantity: line.source.contractedQuantity,
            remainingQuantity: line.source.remainingQuantity,
            groupKey: line.groupKey,
          },
          notes: driverLine.notes,
        };
      }).filter(line => Number(line.quantity) > 0),
    }));

  const lastSaved = useRef<{id:string; updatedAt:string}>();
  const saveDraft = async (lockOwned = false) => {
    if (!partnerDraft && invalidQuantities) {
      setError("مقدار بارگیری را به‌صورت عدد معتبر وارد کنید.");
      return false;
    }
    const savingVersion = editVersion.current;
    if (!draft?.id) return false;
    if (!lockOwned && mutationLock.current) return false;
    if (!lockOwned) mutationLock.current = true;
    setError("");
    setSaving(true);
    try {
      if (partnerDraft) {
        const allocations = selectedDriverIds.map(queueTurnId => ({
          queueTurnId,
          lines: lines.flatMap(line => {
            const input = lineWithDriverInput(queueTurnId, line);
            const width = line.source.areaWidthMeters;
            const quantity = partnerWizardQuantity(input, width);
            if (quantity === null) throw new Error("مقدار بارگیری را به‌صورت عدد معتبر وارد کنید.");
            const pieceCount = normalizeDigits(input.pieceCount).trim().replace(/^0+|\.0+$/g, "");
            return quantity === "0" ? [] : [{
              sourceKind: "PARTNER_CASE" as const, productRowId: line.source.contractItemId as string,
              quantity, unit: line.source.unit as string,
              ...(input.mode === "linear" && width ? { areaCalculation: partnerAreaCalculation(input) }
                : input.mode === "linear" && /^[1-9]\d{0,14}$/.test(pieceCount) ? { pieceCount } : {}),
            }];
          }),
        }));
        const saved = await logisticsAPI.savePartnerLoadingDraft(draft.id, {
          expectedUpdatedAt: draft.updatedAt,
          expected: partnerDraft.source.owner, notes, allocations,
          rowIds: lines.map(line => line.source.contractItemId),
        });
        lastSaved.current = { id: draft.id, updatedAt: saved.data.data.updatedAt };
        setDraft({ ...draft, updatedAt: saved.data.data.updatedAt });
        if (savingVersion === editVersion.current) {
          setUnsaved(false);
          setMessage("پیش‌نویس ذخیره شد.");
        }
        return true;
      }
      const reservedTurnIds = (draft.guardQueueTurns || [])
        .filter(
          (turn: any) =>
            turn.status === "RESERVED_FOR_LOADING" &&
            turn.loadingId === draft.id,
        )
        .map((turn: any) => turn.id);
      const response = await saveCanonicalLoadingDraft({
        api: logisticsAPI,
        loadingId: draft.id,
        loadingPayload: { ...buildLoadingPayload(), expectedUpdatedAt: draft.updatedAt },
        selectedTurnIds: selectedDriverIds,
        reservedTurnIds,
        allocations: hasValidLineQuantities ? buildCanonicalAllocations() : [],
      });
      if (response.data.success) {
        lastSaved.current = { id: draft.id, updatedAt: (response.data.data as { updatedAt: string }).updatedAt };
        setDraft(response.data.data);
        await loadDrivers(draft.id);
        if (savingVersion === editVersion.current) {
          setUnsaved(false);
          setMessage("پیش‌نویس ذخیره شد.");
        }
        return true;
      }
    } catch (err: any) {
      setError(userFacingError(err, "ذخیره پیش‌نویس ناموفق بود."));
      try {
        if (err.response?.status === 409) {
          setError("این پیش‌نویس تغییر کرده است. پیش از ادامه، صفحه را تازه کنید و تغییرات جدید را بررسی کنید.");
          return false;
        }
        const refreshed = await logisticsAPI.getLoading(draft.id);
        if (refreshed.data.success && !partnerDraft && refreshed.data.data.updatedAt === draft.updatedAt) setDraft(refreshed.data.data);
        await loadDrivers(draft.id);
      } catch {
        // Keep the original actionable save error when recovery refresh also fails.
      }
    } finally {
      if (!lockOwned) {
        mutationLock.current = false;
        setSaving(false);
      }
    }
    return false;
  };

  const changeTransport = async (mode: "PERSONAL" | "DRIVERS") => {
    if (!draft?.id || mutationLock.current) return false;
    mutationLock.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await logisticsAPI.selectLoadingTransport(draft.id, mode, partnerDraft?.source.owner);
      if (!response.data.success) throw new Error("تغییر نوع بارگیری ناموفق بود.");
      if (partnerDraft) {
        setDraft({ ...draft, personalTurnId: response.data.data.turn?.id ?? null });
      } else {
        const refreshed = await logisticsAPI.getLoading(draft.id);
        if (!refreshed.data.success) throw new Error("تغییر نوع بارگیری ناموفق بود.");
        setDraft(refreshed.data.data);
      }
      setSelectedDriverIds(response.data.data.turn ? [response.data.data.turn.id] : []);
      setDriverLineInputs({});
      setLines(current => current.map(line => ({ ...line, quantity: "", khatRas: "", pieceCount: "", plus: "0", minus: "0" })));
      await loadDrivers(draft.id);
      return true;
    } catch (err) {
      setError(userFacingError(err, "تغییر نوع بارگیری ناموفق بود."));
      return false;
    } finally {
      mutationLock.current = false;
      setSaving(false);
    }
  };

  const toggleSelectedDriver = async (driver: LoadingDriver) => {
    const selected = selectedDriverIds.includes(driver.id);
    if (!personalPickup && selectedDriverIds.length && !selected) return;
    if (selectedDriverIds.length > 1) {
      setError("برای حفظ سهم رانندگان، پیش‌نویس را در مرحله بازبینی تفکیک کنید.");
      return;
    }
    if (
      !selected &&
      driver.queueStatus === "RESERVED" &&
      driver.reservedLoading?.id !== draft?.id
    )
      return;
    if (personalPickup && !await changeTransport("DRIVERS")) return;
    if (partnerDraft) {
      if (mutationLock.current) return;
      mutationLock.current = true;
      setSaving(true);
      setError("");
      try {
        if (selected) {
          await logisticsAPI.releaseCanonicalDriver(driver.id, draft.id, "تغییر راننده بارگیری");
        } else {
          await logisticsAPI.reserveCanonicalDriver(driver.id, draft.id, { expected: partnerDraft.source.owner, reason: "انتخاب راننده بارگیری" });
        }
      } catch (err) {
        setError(userFacingError(err, "تغییر راننده بارگیری ناموفق بود."));
        return;
      } finally {
        mutationLock.current = false;
        setSaving(false);
      }
    }
    markEdited();
    if (personalPickup) {
      setSelectedDriverIds([driver.id]);
    } else {
      setSelectedDriverIds((current) =>
        selected
          ? current.filter((id) => id !== driver.id)
          : [driver.id],
      );
    }
    if (selected) {
      setDriverLineInputs((current) => {
        const next = { ...current };
        delete next[driver.id];
        return next;
      });
    }
  };

  const invalidQuantities = lines.some(line => driverAmounts(line).includes(null));
  const overLimit = lines.find(line => exceedsLoadingQuantity(
    driverAmounts(line).map(amount => amount ?? "0"), remainingFor(line),
  ));
  const balanceError = overLimit &&
    `${partnerDraft ? "بارگیری " + partnerDraft.loadingNumber + " — " : ""}قرارداد ${overLimit.source.contractNumber}، محصول ${overLimit.groupDisplayName} — مقدار درخواستی ${totalQuantityText(overLimit)} از ماندهٔ قابل بارگیری ${remainingFor(overLimit)} ${overLimit.source.unitLabel} بیشتر است.`;
  const hasValidLineQuantities =
    lines.length > 0 &&
    selectedDriverIds.length > 0 &&
    !(partnerDraft && balanceError) &&
    !invalidQuantities &&
    lines.every((line) => calculateTotalLineQuantity(line) > 0) &&
    selectedDriverIds.every((id) => driverCarriesAny(id));
  const blockers = useMemo(() => {
    const items: string[] = [];
    if (!draft?.projectId) items.push("پروژه انتخاب نشده است.");
    if (!lines.length) items.push("حداقل یک ردیف بارگیری لازم است.");
    if (!selectedDriverIds.length)
      items.push("حداقل یک راننده وارد محوطه بارگیری باید انتخاب شود.");
    if (
      selectedDriverIds.length &&
      lines.some((line) => calculateTotalLineQuantity(line) <= 0)
    )
      items.push("مقدار هر ردیف باید بیشتر از صفر باشد.");
    if (selectedDriverIds.some((id) => !driverCarriesAny(id)))
      items.push("هر راننده انتخاب‌شده باید حداقل یک مقدار مثبت حمل کند.");
    if (balanceError) items.push(balanceError);
    if (invalidQuantities) items.push("مقدار بارگیری را به‌صورت عدد معتبر وارد کنید.");
    return items;
  }, [draft, lines, selectedDriverIds, driverLineInputs, balanceError, invalidQuantities]);

  const canEnterStep = (target: WizardStep) => {
    if (related && ["driver","customer","project"].includes(target)) return false;
    if (target === "customer") return true;
    if (target === "project") return Boolean(selectedCustomer);
    if (target === "contracts") return Boolean(draft?.id);
    if (target === "driver") return Boolean(draft?.id && lines.length);
    if (target === "quantities")
      return Boolean(draft?.id && lines.length && selectedDriverIds.length);
    return Boolean(draft?.id);
  };

  const blockedStepReason = (target: WizardStep) => {
    if (canEnterStep(target)) return undefined;
    if (target === "project") return "ابتدا مشتری را انتخاب کنید.";
    if (target === "contracts")
      return "ابتدا پروژه را انتخاب و پیش‌نویس را ایجاد کنید.";
    if (target === "driver")
      return "ابتدا حداقل یک ردیف قرارداد را انتخاب کنید.";
    if (target === "quantities") return "ابتدا راننده را انتخاب کنید.";
    return "ابتدا اطلاعات مراحل قبل را کامل کنید.";
  };

  const finalize = async () => {
    if (blockers.length) {
      setError("موارد لازم برای نهایی‌سازی را تکمیل کنید.");
      return;
    }
    if (mutationLock.current) return;
    mutationLock.current = true;
    setSaving(true);
    try {
      const saved = await saveDraft(true);
      if (!saved) return;
      if (selectedDriverIds.length > 1) {
        await logisticsAPI.splitLoadingDrivers(draft.id, selectedDriverIds, partnerDraft?.source.owner);
        router.push("/dashboard/logistics/loadings?status=DRAFT");
        return;
      }
      const response = await logisticsAPI.finalizeLoading(draft.id, partnerDraft &&
        { expected: partnerDraft.source.owner, reason: "نهایی‌سازی بارگیری" }, reviewOf(visit, lastSaved.current));
      if (response.data.success) {
        router.push(`/dashboard/logistics/loadings/${draft.id}`);
      }
    } catch (err: any) {
      {
        const refreshed = await logisticsAPI.getLoading(draft.id).catch(() => null);
        if (refreshed?.data.data?.status === "FINALIZED") {
          router.push(`/dashboard/logistics/loadings/${draft.id}`);
          return;
        }
        if (!refreshed) {
          setFinalizationUncertain(true);
          setError("نتیجهٔ نهایی‌سازی مشخص نیست. وضعیت بارگیری را از پرونده بررسی کنید.");
          return;
        }
      }
      setMessage("");
      if (!partnerDraft) await loadRemaining(draft.projectId).catch(() => undefined);
      setError(userFacingError(err, "نهایی‌سازی ناموفق بود."));
    } finally {
      mutationLock.current = false;
      setSaving(false);
    }
  };

  const goNext = async () => {
    if (step === "customer" && !selectedCustomer) {
      setError("ابتدا مشتری دارای مانده بارگیری را انتخاب کنید.");
      return;
    }
    if (step === "project" && !draft?.id) {
      setError("ابتدا پروژه را انتخاب کنید.");
      return;
    }
    if (step === "contracts" && !lines.length) {
      setError("حداقل یک ردیف از قراردادها را انتخاب کنید.");
      return;
    }
    if (step === "quantities" && (!hasValidLineQuantities || balanceError)) {
      setError(balanceError || (invalidQuantities ? "مقدار بارگیری را به‌صورت عدد معتبر وارد کنید."
          : "مقدار همه ردیف‌ها باید بیشتر از صفر باشد."));
      return;
    }
    if (step === "driver" && !selectedDriverIds.length) {
      setError("حداقل یک راننده وارد محوطه بارگیری را انتخاب کنید.");
      return;
    }
    setError("");
    if (draft?.id && step !== "customer" && step !== "project") {
      const saved = await saveDraft();
      if (!saved) return;
    }
    const index = steps.findIndex((item) => item.id === step);
    setStep(related && step === "contracts" ? "quantities" : steps[Math.min(index + 1, steps.length - 1)].id);
  };

  const navigateToStep = async (target: WizardStep) => {
    if (target === step || !canEnterStep(target)) return;
    if (draft?.id && step !== "customer" && step !== "project") {
      const saved = await saveDraft();
      if (!saved) return;
    }
    setStep(target);
  };

  const goBack = async () => {
    if (draft?.id && step !== "customer" && step !== "project") {
      if (!await saveDraft()) return;
    }
    const index = steps.findIndex((item) => item.id === step);
    if (related && step === "contracts") return;
    setStep(related && step === "quantities" ? "contracts" : steps[Math.max(index - 1, 0)].id);
  };

  const renderStepNav = () => (
    <ErpGlassWorkflowProgress
      ariaLabel="مراحل بارگیری"
      currentStep={steps.findIndex(item => item.id === step)}
      disabled={saving}
      steps={steps.map((item, index) => ({
        id: index, label: item.label,
        icon: [FaUser, FaBuilding, FaFileContract, FaTruck, FaRulerCombined, FaCheck][index],
        disabled: saving || !canEnterStep(item.id), disabledReason: blockedStepReason(item.id),
      }))}
      onStepClick={index => { void navigateToStep(steps[index].id); }}
    />
  );

  const renderCustomerStep = () => (
    <ErpSection
      title="انتخاب مشتری"
      description="فقط مشتری‌هایی نمایش داده می‌شوند که حداقل یک پروژه با مانده مثبت بارگیری دارند."
    >
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <ErpField label="جستجوی مشتری">
          <ErpInput
            value={customerSearch}
            onChange={(event) => setCustomerSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && customerLookup.status !== "loading") {
                void loadCustomers(customerSearch);
              }
            }}
          />
        </ErpField>
        <ErpButton
          label="جستجو"
          icon={FaSearch}
          disabled={customerLookup.status === "loading"}
          onClick={() => loadCustomers(customerSearch)}
        />
      </div>
      <div className="mt-4 flex flex-col gap-2">
        {customerLookup.status === "loading" && (
          <ErpSkeleton label="در حال دریافت مشتری‌های قابل بارگیری" />
        )}
        {customerLookup.status === "error" && (
          <ErpInlineState
            kind="error"
            title={customerLookup.message}
            action={{ label: "تلاش دوباره", onClick: () => loadCustomers(customerSearch) }}
          />
        )}
        {customerLookup.status === "ready" && customerLookup.customers.map((customer) => (
          <ErpSelectionCard
            key={customer.projectId ?? customer.id}
            type="button"
            onClick={() => loadCustomerProjects(customer)}
            aria-pressed={selectedCustomer?.id === customer.id && selectedCustomer?.projectId === customer.projectId}
            selected={selectedCustomer?.id === customer.id && selectedCustomer?.projectId === customer.projectId}
            className="min-w-0 p-4 text-right"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                  {customer.customerName}
                </p>
                <p className="mt-1 text-xs leading-5 text-[var(--sds-text-secondary)]">
                  {[
                    customer.companyName,
                    customer.brandName,
                    customer.primaryPhone,
                  ]
                    .filter(Boolean)
                    .join(" · ") || "بدون اطلاعات تکمیلی"}
                </p>
                {customer.projectManagerName && (
                  <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                    مدیر پروژه: {customer.projectManagerName}{" "}
                    {customer.projectManagerNumber
                      ? `· ${customer.projectManagerNumber}`
                      : ""}
                  </p>
                )}
              </div>
              <ErpBadge tone="success">
                {numberFa(customer.loadableProjectCount, 0)} پروژه قابل بارگیری
              </ErpBadge>
            </div>
          </ErpSelectionCard>
        ))}
        {customerLookup.status === "ready" && customerLookup.customers.length === 0 && (
          <ErpEmptyState icon={FaUser} title="مشتری قابل بارگیری پیدا نشد" />
        )}
      </div>
    </ErpSection>
  );

  const renderProjectStep = () => (
    <ErpSection
      title="انتخاب پروژه"
      description="فقط پروژه‌هایی که مانده مثبت بارگیری دارند قابل انتخاب هستند."
    >
      {selectedCustomer && (
        <ErpInlineState
          kind="success"
          className="mb-4"
          title={`مشتری انتخاب‌شده: ${selectedCustomer.customerName || selectedCustomer.companyName}`}
        />
      )}
      <div className="flex flex-col gap-2">
        {projects.map((project) => (
          <ErpSelectionCard key={project.id} onClick={() => project.sourceKind === "PARTNER_CASE" ? void selectPartnerDelivery(project) : void selectProject(project.id)} disabled={Boolean(selectingProjectId)} selected={draft?.projectId === project.id} aria-pressed={draft?.projectId === project.id} className="p-4 text-right disabled:opacity-60">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div>
                <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                  {project.projectName || project.address}
                </p>
                <p className="mt-1 text-xs leading-5 text-[var(--sds-text-secondary)]">
                  {project.sourceKind === "PARTNER_CASE"
                    ? [`قرارداد ${project.contractNumber}`, project.date && new Date(`${project.date}T12:00:00`).toLocaleDateString("fa-IR")].filter(Boolean).join(" · ")
                    : [project.city, project.address].filter(Boolean).join(" · ")}
                </p>
                {(project.projectManagerName ||
                  project.projectManagerNumber) && (
                  <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                    مدیر پروژه:{" "}
                    {[project.projectManagerName, project.projectManagerNumber]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-2 sm:justify-end">
                <ErpBadge tone="success">
                  {numberFa(project.remainingCount, 0)} گروه مانده
                </ErpBadge>
                <ErpBadge tone="primary">{selectingProjectId === project.id ? "در حال انتخاب..." : "انتخاب"}</ErpBadge>
              </div>
            </div>
          </ErpSelectionCard>
        ))}
        {!projects.length && (
          <ErpEmptyState
            icon={FaTruck}
            title="این مشتری پروژه قابل بارگیری ندارد"
          />
        )}
      </div>
    </ErpSection>
  );

  const renderContractsStep = () => (
    <ErpSection
      title="انتخاب ردیف‌های قرارداد"
      description="فقط ردیف‌های دارای مانده قابل انتخاب‌اند."
    >
      {!remaining ? (
        <ErpEmptyState
          icon={FaClipboardList}
          title="ابتدا پروژه را انتخاب کنید"
        />
      ) : contracts.length === 0 ? (
        <ErpEmptyState
          icon={FaClipboardList}
          title="قرارداد قابل بارگیری برای این پروژه وجود ندارد"
        />
      ) : (
        <div className="space-y-3">
          {contracts.map((contract) => {
            const isOpen = expandedContracts[contract.id] ?? true;
            const selectedCount = contract.rows.filter((row: any) =>
              selectedSourceIds.has(row.contractItemId),
            ).length;
            return (
              <ErpCard key={contract.id} className="p-4">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                      قرارداد {contract.contractNumber}
                    </p>
                    <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                      {numberFa(contract.rows.length, 0)} ردیف قابل بارگیری ·{" "}
                      {numberFa(selectedCount, 0)} انتخاب‌شده
                    </p>
                  </div>
                  <ErpButton
                    label={isOpen ? "بستن جزئیات" : "مشاهده محصولات"}
                    icon={isOpen ? FaChevronUp : FaEye}
                    onClick={() =>
                      setExpandedContracts((current) => ({
                        ...current,
                        [contract.id]: !isOpen,
                      }))
                    }
                    tone="neutral"
                  />
                </div>
                {isOpen && (
                  <div className="mt-4 overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-b border-[var(--sds-border-default)] text-xs text-[var(--sds-text-secondary)] dark:border-[var(--sds-border-strong)]">
                          <th className="px-3 py-3 text-right">محصول</th>
                          <th className="px-3 py-3 text-center">مانده</th>
                          <th className="px-3 py-3 text-left">انتخاب</th>
                        </tr>
                      </thead>
                      <tbody>
                        {contract.rows.map((source: any) => {
                          const selected = selectedSourceIds.has(
                            source.contractItemId,
                          );
                          return (
                            <tr
                              key={source.contractItemId}
                              className="border-b border-[var(--sds-border-default)] align-top dark:border-[var(--sds-border-strong)]"
                            >
                              <td className="px-3 py-4 font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                                {source.productSnapshot?.name ||
                                  source.groupDisplayName}
                                <p className="mt-1 text-xs font-normal leading-6 sds-text-secondary">{productIdentityParts(
                                  source.productSnapshot,
                                ).join(" · ") || "بدون مشخصات"}</p>
                                <LoadingProductDetails snapshot={source.productSnapshot} />
                              </td>
                              <td className="px-3 py-4 text-center">
                                <ErpBadge tone="success">
                                  <span className="whitespace-nowrap">
                                    {source.finishedArea ? loadingQuantityLabel(source.remainingQuantity) : numberFa(source.remainingQuantity, !partnerDraft && isLinearUnit(source.unit) ? 2 : 3)}{" "}{source.unitLabel}
                                  </span>
                                </ErpBadge>
                              </td>
                              <td className="px-3 py-4 text-left">
                                <label className="inline-flex min-h-11 min-w-11 items-center justify-center">
                                  <ErpCheckboxControl aria-label={`انتخاب ${source.productSnapshot?.name || source.groupDisplayName} از قرارداد ${contract.contractNumber}`} checked={selected} onChange={() => toggleSource(source)} />
                                </label>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </ErpCard>
            );
          })}
        </div>
      )}
    </ErpSection>
  );

  const renderLineQuantityInputs = (line: DraftLine) => (
    <ErpCard className="mt-3 min-w-0 p-4">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <p className="text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
            قرارداد {line.source.contractNumber}
          </p>
          <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
            مانده قابل بارگیری: {line.source.finishedArea ? loadingQuantityLabel(remainingFor(line)) : numberFa(remainingFor(line))}{" "}
            {line.source.unitLabel}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ErpButton
            label="پر کردن با کل مانده"
            onClick={() => fillLineWithRemaining(line)}
            tone="neutral"
            variant="soft"
          />
          <ErpButton
            label="حذف"
            icon={FaTrash}
            onClick={() => removeLine(line.key)}
            tone="danger"
            variant="soft"
          />
        </div>
      </div>
      {line.source.unit === "meter" && (
        <div className="mt-3">
          <ErpSegmentedControl<QuantityMode>
            value={line.mode}
            onChange={(value) => updateLine(line.key, { mode: value })}
            options={[
              { value: "linear", label: "خط راس" },
              { value: "direct", label: "مقدار مستقیم" },
            ]}
          />
        </div>
      )}
      <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-4">
        {line.mode === "linear" ? (
          <>
            <ErpField label="خط راس">
              <ErpInput
                inputMode="decimal"
                value={line.khatRas}
                onChange={(event) =>
                  updateLine(line.key, { khatRas: event.target.value })
                }
              />
            </ErpField>
            <ErpField label="تعداد">
              <ErpInput
                inputMode="numeric"
                value={line.pieceCount}
                onChange={(event) =>
                  updateLine(line.key, { pieceCount: event.target.value })
                }
              />
            </ErpField>
            <ErpField label="اضافه">
              <ErpInput
                inputMode="decimal"
                value={line.plus}
                onChange={(event) =>
                  updateLine(line.key, { plus: event.target.value })
                }
              />
            </ErpField>
            <ErpField label="کسر">
              <ErpInput
                inputMode="decimal"
                value={line.minus}
                onChange={(event) =>
                  updateLine(line.key, { minus: event.target.value })
                }
              />
            </ErpField>
          </>
        ) : (
          <ErpField label="مقدار مستقیم">
            <ErpInput
              inputMode="decimal"
              value={line.quantity}
              onChange={(event) =>
                updateLine(line.key, { quantity: event.target.value })
              }
            />
          </ErpField>
        )}
      </div>
      <p className="mt-2 text-xs font-semibold text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">
        مقدار محاسبه‌شده: {numberFa(calculateLineQuantity(line))}{" "}
        {unitLabels[line.source.unit] || "واحد ثبت‌شده"}
      </p>
    </ErpCard>
  );

  const renderDriverLineQuantityInputs = (driver: any, line: DraftLine) => {
    const driverLine = lineWithDriverInput(driver.id, line);
    const areaWidthMeters = line.source.areaWidthMeters;
    const update = (patch: Partial<DraftLine>) =>
      updateDriverLineInput(driver.id, line.key, patch);
    return (
      <ErpCard className="mt-3 min-w-0 p-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <p className="text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
              قرارداد {line.source.contractNumber}
            </p>
            <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
              مانده قابل بارگیری: {line.source.finishedArea ? loadingQuantityLabel(remainingFor(line)) : numberFa(remainingFor(line))}{" "}
              {line.source.unitLabel}
            </p>
          </div>
          <ErpBadge
            tone={
              calculateDriverLineQuantity(driver.id, line) > 0
                ? "success"
                : "neutral"
            }
          >
            مقدار این راننده:{" "}
            {driverQuantityLabel(driver.id, line)}{" "}
            {unitLabels[line.source.unit] || "واحد ثبت‌شده"}
          </ErpBadge>
        </div>
        <LoadingProductDetails snapshot={line.source.productSnapshot} />
        {!partnerDraft && overLimit === line && (
          <ErpInlineState kind="stale" title={balanceError || ""}
            action={selectedDriverIds.length === 1 && Number(remainingFor(line)) > 0 ? {
              label: "استفاده از کل مانده",
              onClick: () => {
                update({ mode: "direct", quantity: remainingFor(line) });
                setError("");
              },
            } : undefined} />
        )}
        {(isLinearUnit(line.source.unit) || areaWidthMeters) && (
          <div className="mt-3">
            <ErpSegmentedControl<QuantityMode>
              value={driverLine.mode}
              onChange={(value) => update({ mode: value })}
              options={[
                { value: "linear", label: "خط راس" },
                { value: "direct", label: "مقدار مستقیم" },
              ]}
            />
          </div>
        )}
        <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-4">
          {driverLine.mode === "linear" ? (
            <>
              <ErpField label={areaWidthMeters ? "خط راس (متر)" : "خط راس"}>
                <ErpInput
                  inputMode="decimal"
                  value={driverLine.khatRas}
                  onChange={(event) => update({ khatRas: event.target.value })}
                />
              </ErpField>
              <ErpField label="تعداد">
                <ErpInput
                  inputMode="numeric"
                  value={driverLine.pieceCount}
                  onChange={(event) =>
                    update({ pieceCount: event.target.value })
                  }
                />
              </ErpField>
              <ErpField label={areaWidthMeters ? "اضافه (متر)" : "اضافه"}>
                <ErpInput
                  inputMode="decimal"
                  value={driverLine.plus}
                  onChange={(event) => update({ plus: event.target.value })}
                />
              </ErpField>
              <ErpField label={areaWidthMeters ? "کسر (متر)" : "کسر"}>
                <ErpInput
                  inputMode="decimal"
                  value={driverLine.minus}
                  onChange={(event) => update({ minus: event.target.value })}
                />
              </ErpField>
            </>
          ) : (
            <ErpField label={line.source.finishedArea ? "متراژ قطعه آماده (متر مربع)" : "مقدار مستقیم"}>
              <ErpInput
                inputMode="decimal"
                value={driverLine.quantity}
                onBlur={() => {
                  if (!partnerDraft && isLinearUnit(line.source.unit) && driverLine.quantity.trim()) {
                    const value = ordinaryQuantity(driverLine);
                    if (value !== null && value !== driverLine.quantity) update({ quantity: value });
                  }
                }}
                onChange={(event) => update({ quantity: event.target.value })}
              />
            </ErpField>
          )}
        </div>
        {areaWidthMeters && driverLine.mode === "linear" && (
          <p className="mt-2 text-xs sds-text-secondary">عرض قراردادی {numberFa(Number(areaWidthMeters) * 100)} سانتی‌متر</p>
        )}
      </ErpCard>
    );
  };

  const renderQuantitiesStep = () => (
    <ErpSection
      title="مقداردهی بر اساس راننده"
      description={selectedDrivers.length > 1 ? "سهم هر راننده از هر ردیف را وارد کنید." : "مقدار هر ردیف را تا سقف ماندهٔ قابل بارگیری وارد کنید."}
    >
      {groupedLines.length === 0 ? (
        <ErpEmptyState
          icon={FaClipboardList}
          title="هنوز ردیفی انتخاب نشده است"
          action={{
            label: "رفتن به قراردادها",
            onClick: () => setStep("contracts"),
            icon: FaPlus,
          }}
        />
      ) : selectedDrivers.length === 0 ? (
        <ErpEmptyState
          icon={FaTruck}
          title="راننده‌ای انتخاب نشده است"
          action={{
            label: related ? "بازیابی رانندهٔ این مراجعه" : "رفتن به راننده",
            onClick: () => related ? void loadDrivers(draft.id) : setStep("driver"),
            icon: FaTruck,
          }}
        />
      ) : (
        <div className="space-y-4">
          {selectedDrivers.length > 1 && <ErpSegmentedControl
            value={selectedDrivers.some(driver => driver.id === activeQuantityDriverId) ? activeQuantityDriverId : selectedDrivers[0]?.id || ""}
            onChange={setActiveQuantityDriverId}
            options={selectedDrivers.map(driver => ({ value: driver.id, label: [driver.firstName, driver.lastName].filter(Boolean).join(" ") }))}
          />}
          {selectedDrivers.filter(driver => driver.id === (selectedDrivers.some(candidate => candidate.id === activeQuantityDriverId) ? activeQuantityDriverId : selectedDrivers[0]?.id)).map((driver) => (
            <ErpCard key={driver.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                    {driver.firstName} {driver.lastName}
                  </p>
                  <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                    {driver.vehiclePlate} · {driver.vehicleType}
                  </p>
                </div>
                <ErpBadge
                  tone={driverCarriesAny(driver.id) ? "success" : "warning"}
                >
                  {driverCarriesAny(driver.id) ? "دارای مقدار" : "بدون مقدار"}
                </ErpBadge>
              </div>
              <div className="mt-3 space-y-3">
                {groupedLines.map((group) => (
                  <div
                    key={`${driver.id}-${group.key}`}
                    className="rounded-xl border border-[var(--sds-border-default)] p-3 dark:border-[var(--sds-border-strong)]"
                  >
                    <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                      {group.displayName}
                    </p>
                    <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                      {productIdentityParts(group.snapshot).join(" · ") ||
                        "بدون مشخصات"}
                    </p>
                    {group.lines.map((line) => (
                      <div key={`${driver.id}-${line.key}`}>
                        {renderDriverLineQuantityInputs(driver, line)}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </ErpCard>
          ))}
          <ErpCard className="p-4" tone="info">
            <p className="mb-3 font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
              جمع ردیف‌ها
            </p>
            <div className="space-y-2">
              {lines.map((line) => (
                <div
                  key={line.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[var(--sds-surface-raised)] p-3 text-sm dark:bg-[var(--sds-surface-raised)]"
                >
                  <span>
                    قرارداد {line.source.contractNumber} ·{" "}
                    {line.groupDisplayName}
                  </span>
                  <span className="font-semibold text-[var(--sds-accent)] dark:text-[var(--sds-accent)]">
                    {totalQuantityLabel(line)}{" "}
                    {unitLabels[line.source.unit] || "واحد ثبت‌شده"}
                  </span>
                </div>
              ))}
            </div>
          </ErpCard>
        </div>
      )}
    </ErpSection>
  );

  const refreshDrivers = () => {
    if (draftId && !draft?.id) setDraftRetry(value => value + 1);
    else void loadDrivers(driverScope);
  };
  const driverFailure = driverList.failed && (
    <ErpInlineState kind="error"
      title={driverList.receivedAt
        ? `فهرست رانندگان به‌روز نشد. آخرین دریافت موفق در ${driverList.receivedAt.toLocaleString("fa-IR", { timeZone: "Asia/Tehran" })} به وقت تهران بود.`
        : "دریافت فهرست رانندگان انجام نشد."}
      action={{ label: "تلاش مجدد", onClick: refreshDrivers, disabled: driverList.pending || saving }}
    />
  );

  const renderDriverStep = () => (
    <LoadingDriverPicker
      drivers={drivers}
      selectedIds={selectedDriverIds}
      selectedDrivers={selectedDrivers}
      loadingId={draft?.id}
      personalPickup={personalPickup}
      pending={saving}
      driverSearch={driverSearch}
      onSearchChange={setDriverSearch}
      onRefresh={refreshDrivers}
      failure={driverFailure}
      refreshing={driverList.pending}
      hasSnapshot={!!driverList.receivedAt}
      onTogglePersonal={() => void changeTransport(personalPickup ? "DRIVERS" : "PERSONAL")}
      onToggleDriver={(driver) => void toggleSelectedDriver(driver)}
    />
  );

  const renderReviewStep = () => (
    <ErpSection title="بازبینی و نهایی‌سازی">
      <div className="space-y-4">
        <div className="space-y-3">
          <ErpSummaryGrid columns={4} items={[
            ...(partnerDraft ? [{ label: "همکار", value: partnerDraft.partnerName || "نام ثبت نشده" }] : []),
            { label: partnerDraft ? "مشتری نهایی" : "مشتری", value: selectedCustomer?.customerName || remaining?.project?.customerName || "انتخاب نشده" },
            { label: "پروژه", value: selectedProject?.projectName || selectedProject?.address || "—" },
            { label: selectedDrivers.length > 1 ? "رانندگان" : "راننده", value: selectedDrivers.length ? selectedDrivers.map(driver => [driver.firstName, driver.lastName, driver.vehiclePlate, driver.vehicleType].filter(Boolean).join(" · ")).join("، ") : "انتخاب نشده" },
            { label: "اقلام بار", value: `${numberFa(lines.length, 0)} ردیف` },
          ]} />
          <div className="overflow-x-auto"><table className="w-full text-right text-sm">
            <thead><tr className="sds-text-secondary"><th className="p-3">محصول / قرارداد</th>{selectedDrivers.map(driver => <th key={driver.id} className="p-3">{driver.firstName} {driver.lastName}</th>)}<th className="p-3">جمع</th></tr></thead>
            <tbody>{lines.map(line => <tr key={line.key} className="border-t border-[var(--sds-border-subtle)]"><td className="p-3">{line.groupDisplayName}<p className="text-xs sds-text-secondary">قرارداد {line.source.contractNumber}</p></td>{selectedDrivers.map(driver => <td key={driver.id} className="p-3">{driverQuantityLabel(driver.id, line)}</td>)}<td className="p-3">{totalQuantityLabel(line)} {unitLabels[line.source.unit] || "واحد ثبت‌شده"}</td></tr>)}</tbody>
          </table></div>
          <ErpField label="یادداشت">
            <ErpTextarea
              className="min-h-28"
              value={notes}
              onChange={(event) => { markEdited(); setNotes(event.target.value); }}
            />
          </ErpField>
        </div>
        <ErpCard className="p-4">
          <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
            آمادگی نهایی‌سازی
          </p>
          <div className="mt-3 space-y-2">
            {blockers.length === 0 ? (
              <ErpInlineState kind="success" title="همه موارد تکمیل است." />
            ) : (
              blockers.map((blocker) => (
                <ErpInlineState key={blocker} kind="stale" title={blocker} />
              ))
            )}
          </div>
        </ErpCard>
      </div>
    </ErpSection>
  );

  if (addTo && !draft && !visit && !visitFailed) return <ErpLoading />;
  if (addTo && !draft && !visit?.adding) return <ErpInlineState kind="error" title="درخواست افزودن بارگیری در دسترس نیست." action={{ label: "بازگشت به بارگیری‌ها", href: "/dashboard/logistics/loadings" }} />;
  if (loading || (partnerDraft && partnerDraft.status !== "DRAFT")) return <ErpLoading />;

  if (draftId && !draft?.id && driverFailure) {
    return (
      <ErpPageHeadingContext.Provider value={false}>
        <ErpNeumorphicWorkflowLayout appearance="glass" title="باز کردن پیش‌نویس بارگیری" backHref="/dashboard/logistics/loadings">
          {driverFailure}
          {error && <ErpInlineState kind="error" title={error} />}
        </ErpNeumorphicWorkflowLayout>
      </ErpPageHeadingContext.Provider>
    );
  }

  return (
    <ErpNeumorphicWorkflowLayout appearance="glass" title="بارگیری جدید" backHref="/dashboard/logistics/loadings"
      context={<ErpButton label={saving ? "در حال ذخیره…" : "ذخیره پیش‌نویس"} icon={FaSave}
        disabled={saving || !draft?.id} onClick={() => void saveDraft()} variant="outline" />}>
      {renderStepNav()}
      {(addTo || related) && visit && <ErpSection title="راننده و خودرو">
        <p>{visit.driver}</p>
        {draft?.id && visit.rows.length > 1 && <ErpButton variant="outline" disabled={saving}
          label={confirmDiscard ? "تأیید انصراف و حذف همین پیش‌نویس" : "انصراف از این بارگیری"} onClick={async () => {
            if (!confirmDiscard) { setConfirmDiscard(true); return; }
            if (mutationLock.current) return;
            mutationLock.current = true;
            setSaving(true);
            try {
              const { data } = await logisticsAPI.changeLoadingVisit(draft.id, {action:"discard", targetId:draft.id, version:visit.version});
              location.replace("/dashboard/logistics/loadings/" + data.data.primary);
            } catch (e) { setError(userFacingError(e, "انصراف ثبت نشد.")); }
            finally { mutationLock.current = false; setSaving(false); }
          }} />}
        {addTo && !draft && <ErpButton label="انصراف از این بارگیری" variant="outline" disabled={saving || !!selectingProjectId}
          onClick={() => void logisticsAPI.changeLoadingVisit(addTo,{action:"abort",version:visit.version})
            .then(() => location.replace("/dashboard/logistics/loadings/" + addTo))
            .catch(e => setError(userFacingError(e,"انصراف ثبت نشد.")))} />}
      </ErpSection>}
      {selectedDriverIds.length > 1 && <ErpInlineState kind="stale"
        title="این پیش‌نویس چند راننده دارد. سهم هر راننده را در مقادیر مشخص کنید و در مرحلهٔ بازبینی تفکیک به پیش‌نویس‌های تک‌راننده را تأیید کنید. هیچ بارگیری در این مرحله نهایی نمی‌شود." />}
      {partnerDraft?.source.rows.filter(row => partnerDraft.finishedAreas?.[row.productRowId]?.conflict).map(row =>
        <ErpInlineState key={row.productRowId} kind="stale"
          title={`ماندهٔ ${row.description} به بررسی حسابداری نیاز دارد. متراژ قطعه و سنگ مصرفی در بارگیری قبلی قابل تطبیق نیست.`} />
      )}
      {unsaved && <ErpInlineState kind="stale" title="تغییرات پیش‌نویس هنوز ذخیره نشده است." />}
      {message && <ErpInlineState kind="success" title={message} />}
      {error && <ErpInlineState kind="error" title={error} action={finalizationUncertain && draft?.id
        ? { label: "بررسی وضعیت بارگیری", href: `/dashboard/logistics/loadings/${encodeURIComponent(draft.id)}` } : undefined} />}

      {selectedCustomer && selectedProject && !["customer", "project"].includes(step) && (
        <div className="flex flex-wrap gap-6 text-sm sds-text-secondary">
          {partnerDraft && <div>همکار: <strong>{partnerDraft.partnerName || "نام ثبت نشده"}</strong></div>}
          <div>{partnerDraft ? "مشتری نهایی" : "مشتری"}: <strong className="sds-text-primary">{selectedCustomer.customerName || selectedCustomer.companyName}</strong></div>
          <div>پروژه: <strong className="sds-text-primary">{selectedProject.projectName || selectedProject.address}</strong></div>
          {draft?.loadingNumber && <div>{dispatchCaseReference(draft.loadingNumber)}</div>}
        </div>
      )}
      {step !== "driver" && driverFailure}
      {step === "customer" && renderCustomerStep()}
      {step === "project" && renderProjectStep()}
      {step === "contracts" && renderContractsStep()}
      {step === "quantities" && renderQuantitiesStep()}
      {step === "driver" && renderDriverStep()}
      {step === "review" && renderReviewStep()}
      {step === "review" && draft?.id && !personalPickup && selectedDriverIds.length === 1 &&
        <LoadingVisitPanel id={draft.id} review beforeAdd={() => saveDraft()} />}

      <ErpNeumorphicWorkflowNavigation
        primaryLabel={step === "review" ? (selectedDriverIds.length > 1 ? "تأیید و تفکیک پیش‌نویس‌ها" : "نهایی‌سازی و ارسال به حسابداری") : "بعدی"}
        primaryIcon={step === "review" ? FaCheck : FaArrowLeft}
        previousLabel="قبلی" previousIcon={FaArrowRight}
        counterLabel={`مرحله ${(steps.findIndex(item => item.id === step) + 1).toLocaleString("fa-IR")} از ۶`}
        onPrimary={() => { void (step === "review" ? finalize() : goNext()); }}
        onPrevious={() => { void goBack(); }}
        primaryDisabled={step === "review" && (blockers.length > 0 || visitFailed || (related && !visit) || visit?.adding === true || finalizationUncertain)}
        previousDisabled={step === "customer" || saving}
        pending={saving}
      />
    </ErpNeumorphicWorkflowLayout>
  );
}
