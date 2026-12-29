"use client";
import { ErpInlineState } from "@/components/erp";
import { ErpField, ErpInput, ErpSearchableSelect, ErpSelect, ErpTextarea } from "@/components/erp";
import { useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import {
  FaBuilding,
  FaBriefcase,
  FaMapMarkerAlt,
  FaPlus,
  FaPowerOff,
  FaEdit,
  FaTrash,
  FaSitemap,
  FaSync,
} from "react-icons/fa";
import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpEmptyState,
  ErpLoading,
  ErpPage,
  ErpSection,
  ErpSegmentedControl,
  ErpSheet,
} from "@/components/erp";
import { hrAPI } from "@/lib/api";
import { normalizeIdentifierDigits } from "@/lib/numberFormat";
import {
  apiError,
  fromIsoDate,
  toIsoDate,
  unitTypeLabel,
} from "@/features/hr/hrUi";
import HrPersianCalendar from "@/features/hr/HrPersianCalendar";
import { foundationDependencyLabel, isFoundationDeleteCredentialError } from "@/features/hr/foundationInteraction";

type Tab = "units" | "jobs" | "positions" | "contexts";
type BlockedDependency = { kind: string; count: number; href: string };
type DeletionPreview = {
  resolvable: BlockedDependency[];
  snapshotEligible: BlockedDependency[];
  eligible: boolean;
};
type FoundationEntityType = "organizational-unit" | "job" | "position" | "workplace" | "cost-center";
const creationLifecycle = () => ({ status: "ACTIVE", effectiveFrom: new Date().toISOString().slice(0, 10) });
const blankUnit = { code: "", name: "", type: "DEPARTMENT", parentId: "", ...creationLifecycle() };
const blankJob = { code: "", title: "", description: "", responsibilities: "", ...creationLifecycle() };
const blankPosition = {
  code: "",
  title: "",
  jobId: "",
  organizationalUnitId: "",
  workplaceId: "",
  costCenterId: "",
  supervisorPositionId: "",
  capacity: 1,
  ...creationLifecycle(),
};

export default function HrStructurePage() {
  const searchParams = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const inactiveOnly = searchParams.get("view") === "inactive";
  const parentId = searchParams.get("parentId") || "";
  const dependencyAt = searchParams.get("dependencyAt") || "";
  const visible = (rows: any[]) =>
    inactiveOnly ? rows.filter((item) => !item.isActive) : rows;
  const [tab, setTab] = useState<Tab>("units");
  const [data, setData] = useState<any>({
    organizationalUnits: [],
    workplaces: [],
    costCenters: [],
    jobs: [],
    positions: [],
    capabilities: { canEditFoundation: false, canPermanentlyDeleteFoundation: false, canPermanentlyDeleteCatalog: false },
  });
  const unitsById = new Map<string, { name: string; parentId?: string }>(
    data.organizationalUnits.map((unit: { id: string; name: string; parentId?: string }) => [unit.id, unit]),
  );
  const unitPath = (id: string) => {
    const names: string[] = [];
    const visited = new Set<string>();
    let current: string | undefined = id;
    while (current && !visited.has(current)) {
      visited.add(current);
      const unit = unitsById.get(current);
      if (!unit) break;
      names.unshift(unit.name);
      current = unit.parentId;
    }
    return names.join(" ‹ ");
  };
  const visibleUnits = visible(data.organizationalUnits).filter((item: any) => !parentId || (dependencyAt ? item.dependencyParentIdsFrom?.includes(parentId) : item.parentId === parentId));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [blockedDependencies, setBlockedDependencies] = useState<BlockedDependency[]>([]);
  const [unit, setUnit] = useState(blankUnit);
  const [job, setJob] = useState(blankJob);
  const [position, setPosition] = useState(blankPosition);
  const [workplace, setWorkplace] = useState({
    code: "",
    name: "",
    description: "",
    ...creationLifecycle(),
  });
  const [costCenter, setCostCenter] = useState({
    code: "",
    name: "",
    description: "",
    ...creationLifecycle(),
  });
  const [editTarget, setEditTarget] = useState<{ entityType: FoundationEntityType; item: any; form: any } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ entityType: FoundationEntityType; item: any } | null>(null);
  const [deletePreview, setDeletePreview] = useState<DeletionPreview | null>(null);
  const [deletePreviewLoading, setDeletePreviewLoading] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteForm, setDeleteForm] = useState({ confirmationCode: "", reason: "", adminPassword: "" });
  const load = useCallback(async () => {
    try {
      setLoading(true);
      setError("");
      setData((await hrAPI.getFoundation(dependencyAt ? { dependencyAt } : undefined)).data.data);
    } catch (err) {
      setError(apiError(err));
    } finally {
      setLoading(false);
    }
  }, [dependencyAt]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (
      requestedTab &&
      ["units", "jobs", "positions", "contexts"].includes(requestedTab)
    )
      setTab(requestedTab as Tab);
  }, [requestedTab]);
  const run = async (
    action: () => Promise<any>,
    message: string,
    reset?: () => void,
  ) => {
    try {
      setSaving(true);
      setError("");
      setSuccess("");
      setBlockedDependencies([]);
      await action();
      reset?.();
      setSuccess(message);
      await load();
    } catch (err) {
      setError(apiError(err));
      const dependencies = (err as any)?.response?.data?.dependencies;
      setBlockedDependencies(Array.isArray(dependencies) ? dependencies : dependencies?.resolvable || dependencies?.live || []);
    } finally {
      setSaving(false);
    }
  };
  const openEdit = (entityType: FoundationEntityType, item: any) => setEditTarget({
    entityType,
    item,
    form: {
      code: item.code || "",
      name: item.name || item.title || "",
      description: item.description || "",
      responsibilities: item.responsibilities || "",
      type: item.type || "DEPARTMENT",
      parentId: item.parentId || "",
      jobId: item.jobId || "",
      organizationalUnitId: item.organizationalUnitId || "",
      workplaceId: item.workplaceId || "",
      costCenterId: item.costCenterId || "",
      supervisorPositionId: item.supervisorPositionId || "",
      capacity: item.capacity ?? 1,
      effectiveFrom: new Date().toISOString().slice(0, 10),
      reason: "",
      expectedUpdatedAt: item.updatedAt,
    },
  });
  const openPermanentDelete = async (entityType: FoundationEntityType, item: any) => {
    setError("");
    setDeleteTarget({ entityType, item });
    setDeletePreview(null);
    setDeletePreviewLoading(true);
    setDeleteError("");
    setDeleteForm({ confirmationCode: "", reason: "", adminPassword: "" });
    try {
      const response = await hrAPI.getFoundationDependencies(entityType, item.id, { purpose: "deletion" });
      setDeletePreview(response.data.data);
    } catch (cause) {
      setDeleteError(apiError(cause));
    } finally {
      setDeletePreviewLoading(false);
    }
  };
  const saveEdit = () => {
    if (!editTarget) return Promise.resolve();
    const { entityType, item, form } = editTarget;
    const action = entityType === "organizational-unit"
      ? () => hrAPI.updateOrganizationalUnit(item.id, { ...form, name: form.name })
      : entityType === "job"
        ? () => hrAPI.updateJob(item.id, { ...form, title: form.name })
        : entityType === "position"
          ? () => {
              const { capacity: _capacity, ...structuralForm } = form;
              return hrAPI.updatePosition(item.id, { ...structuralForm, title: form.name });
            }
          : entityType === "workplace"
            ? () => hrAPI.updateWorkplace(item.id, { ...form, name: form.name })
            : () => hrAPI.updateCostCenter(item.id, { ...form, name: form.name });
    return run(action, "اطلاعات سازمانی به‌روزرسانی شد.", () => setEditTarget(null));
  };
  const saveEditCapacity = () => {
    if (!editTarget || editTarget.entityType !== "position") return Promise.resolve();
    const { item, form } = editTarget;
    return run(
      () => hrAPI.changePositionCapacity(item.id, {
        newCapacity: Number(form.capacity),
        effectiveAt: form.effectiveFrom,
        reason: form.reason,
        expectedUpdatedAt: item.updatedAt,
        idempotencyKey: crypto.randomUUID(),
      }),
      "تغییر ظرفیت جایگاه ثبت شد.",
      () => setEditTarget(null),
    );
  };
  const closePermanentDelete = () => {
    setDeleteTarget(null);
    setDeletePreview(null);
    setDeleteError("");
    setDeleteForm({ confirmationCode: "", reason: "", adminPassword: "" });
  };
  const permanentlyDelete = async () => {
    if (!deleteTarget) return;
    try {
      setSaving(true);
      setDeleteError("");
      setSuccess("");
      await hrAPI.permanentlyDeleteFoundation(deleteTarget.entityType, deleteTarget.item.id, {
        ...deleteForm,
        entityId: deleteTarget.item.id,
        expectedUpdatedAt: deleteTarget.item.updatedAt,
      });
      closePermanentDelete();
      setSuccess("تعریف جاری حذف شد و سوابق تاریخی آن با شناسه نسخه‌دار حفظ شد.");
      await load();
    } catch (cause) {
      setDeleteError(apiError(cause));
      if (isFoundationDeleteCredentialError(cause)) setDeleteForm((current) => ({ ...current, adminPassword: "" }));
    } finally {
      setSaving(false);
    }
  };
  if (loading) return <ErpLoading />;
  return (
    <ErpPage appearance="glass"
      eyebrow="منابع انسانی · پایه سازمان"
      title="ساختار سازمانی و جایگاه‌ها"
      description="شغل ماهیت کار است؛ جایگاه محل آن کار در ساختار و دارای ظرفیت مستقل است."
      metrics={[
        { label: "واحد سازمانی", value: data.organizationalUnits.length.toLocaleString("fa-IR"), tone: "primary" },
        { label: "شغل", value: data.jobs.length.toLocaleString("fa-IR"), tone: "neutral" },
        { label: "جایگاه", value: data.positions.length.toLocaleString("fa-IR"), tone: "neutral" },
      ]}
      actions={[
        { label: "به‌روزرسانی", icon: FaSync, onClick: load, tone: "neutral" },
      ]}
      backHref="/dashboard/hr"
    >
      {error && <ErpInlineState kind="error" title={error} />}
      {success && <ErpInlineState kind="success" title={success} />}
      {blockedDependencies.length > 0 && (
        <ErpCard className="space-y-3 p-4">
          <p className="text-sm font-semibold text-[var(--sds-text-primary)]">وابستگی‌های مانع غیرفعال‌سازی</p>
          <div className="flex flex-wrap gap-2">
            {blockedDependencies.map((dependency) => (
              <ErpButton
                key={`${dependency.kind}:${dependency.href}`}
                label={`${foundationDependencyLabel(dependency.kind)} · ${dependency.count.toLocaleString("fa-IR")}`}
                href={dependency.href}
                tone="warning"
                variant="outline"
              />
            ))}
          </div>
        </ErpCard>
      )}
      {inactiveOnly && (
        <ErpCard className="flex flex-wrap items-center justify-between gap-3 p-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[var(--sds-text-primary)]">
            <span>فیلتر فعال:</span>
            <ErpBadge tone="warning">تعاریف غیرفعال</ErpBadge>
          </div>
          <ErpButton label="حذف فیلتر" href="/dashboard/hr/structure" tone="neutral" variant="ghost" />
        </ErpCard>
      )}
      <ErpSegmentedControl appearance="toolbar"
        value={tab}
        onChange={setTab}
        options={[
          { value: "units", label: "واحدهای سازمانی", icon: FaSitemap },
          { value: "jobs", label: "شغل‌ها", icon: FaBriefcase },
          { value: "positions", label: "جایگاه‌ها", icon: FaBuilding },
          {
            value: "contexts",
            label: "محل و مرکز هزینه",
            icon: FaMapMarkerAlt,
          },
        ]}
      />
      {tab === "units" && (
        <ErpSection
          title="واحدهای سازمانی"
          description="یک سلسله‌مراتب نوع‌دار؛ محل کار و مرکز هزینه جدا می‌مانند."
        >
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(300px,0.55fr)]">
            <div className="space-y-3">
              {visibleUnits.map((item: any) => (
                <ItemCard
                  key={item.id}
                  title={item.name}
                  meta={`${item.code} · ${unitTypeLabel[item.type] || item.type}${item.parentId ? ` · زیرمجموعه ${unitPath(item.parentId) || "—"}` : ""}`}
                  href={`/dashboard/hr/structure/units/${item.id}`}
                  active={item.isActive}
                  onEdit={data.capabilities?.canEditFoundation ? () => openEdit("organizational-unit", item) : undefined}
                  onDelete={data.capabilities?.canPermanentlyDeleteFoundation ? () => void openPermanentDelete("organizational-unit", item) : undefined}
                  onToggle={data.capabilities?.canEditFoundation ? () =>
                    run(
                      () =>
                        hrAPI.changeFoundationLifecycle("organizational-unit", item.id, {
                          status: item.isActive ? "INACTIVE" : "ACTIVE",
                          effectiveFrom: new Date().toISOString().slice(0, 10),
                          reason: item.isActive ? "غیرفعال‌سازی از مدیریت ساختار" : "فعال‌سازی از مدیریت ساختار",
                          expectedUpdatedAt: item.updatedAt,
                          idempotencyKey: crypto.randomUUID(),
                        }),
                      "وضعیت واحد به‌روزرسانی شد.",
                    )
                  : undefined}
                />
              ))}
              {!visibleUnits.length && (
                <ErpEmptyState icon={FaSitemap} title="واحدی تعریف نشده است" />
              )}
            </div>
            {data.capabilities?.canEditFoundation && <ErpCard className="p-4">
              <FormTitle>تعریف واحد</FormTitle>
              <div className="space-y-3">
                <ErpField label="کد" required>
                  <ErpInput

                    value={unit.code}
                    onChange={(e) => setUnit({ ...unit, code: e.target.value })}
                  />
                </ErpField>
                <ErpField label="نام فارسی" required>
                  <ErpInput

                    value={unit.name}
                    onChange={(e) => setUnit({ ...unit, name: e.target.value })}
                  />
                </ErpField>
                <ErpField label="نوع" required>
                  <ErpSelect

                    value={unit.type}
                    onChange={(e) => setUnit({ ...unit, type: e.target.value })}
                  >
                    {Object.entries(unitTypeLabel).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </ErpSelect>
                </ErpField>
                <ErpField label="واحد والد">
                  <ErpSearchableSelect aria-label="واحد والد"

                    value={unit.parentId}
                    onChange={(e) =>
                      setUnit({ ...unit, parentId: e.target.value })
                    }
                  >
                    <option value="">بدون والد</option>
                    {data.organizationalUnits
                      .filter((x: any) => x.isActive)
                      .map((x: any) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </ErpSearchableSelect>
                </ErpField>
                <CreationLifecycleFields form={unit} setForm={setUnit} />
                <ErpButton
                  label="ثبت واحد"
                  icon={FaPlus}
                  disabled={saving || !unit.code.trim() || !unit.name.trim()}
                  onClick={() =>
                    run(
                      () => hrAPI.createOrganizationalUnit(unit),
                      "واحد سازمانی ثبت شد.",
                      () => setUnit(blankUnit),
                    )
                  }
                />
              </div>
            </ErpCard>}
          </div>
        </ErpSection>
      )}
      {tab === "jobs" && (
        <ErpSection
          title="شغل‌ها"
          description="تعریف قابل استفاده مجدد از ماهیت و مسئولیت‌های کار."
        >
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(300px,0.55fr)]">
            <div className="space-y-3">
              {visible(data.jobs).map((item: any) => (
                <ItemCard
                  key={item.id}
                  title={item.title}
                  meta={`${item.code}${item.description ? ` · ${item.description}` : ""}`}
                  href={`/dashboard/hr/structure/jobs/${item.id}`}
                  active={item.isActive}
                  onEdit={data.capabilities?.canEditFoundation ? () => openEdit("job", item) : undefined}
                  onDelete={data.capabilities?.canPermanentlyDeleteFoundation ? () => void openPermanentDelete("job", item) : undefined}
                  onToggle={data.capabilities?.canEditFoundation ? () =>
                    run(
                      () =>
                        hrAPI.changeFoundationLifecycle("job", item.id, {
                          status: item.isActive ? "INACTIVE" : "ACTIVE",
                          effectiveFrom: new Date().toISOString().slice(0, 10),
                          reason: item.isActive ? "غیرفعال‌سازی از مدیریت ساختار" : "فعال‌سازی از مدیریت ساختار",
                          expectedUpdatedAt: item.updatedAt,
                          idempotencyKey: crypto.randomUUID(),
                        }),
                      "وضعیت شغل به‌روزرسانی شد.",
                    )
                  : undefined}
                />
              ))}
              {!visible(data.jobs).length && (
                <ErpEmptyState icon={FaBriefcase} title="شغلی تعریف نشده است" />
              )}
            </div>
            {data.capabilities?.canEditFoundation && <ErpCard className="p-4">
              <FormTitle>تعریف شغل</FormTitle>
              <div className="space-y-3">
                <ErpField label="کد" required>
                  <ErpInput

                    value={job.code}
                    onChange={(e) => setJob({ ...job, code: e.target.value })}
                  />
                </ErpField>
                <ErpField label="عنوان" required>
                  <ErpInput

                    value={job.title}
                    onChange={(e) => setJob({ ...job, title: e.target.value })}
                  />
                </ErpField>
                <ErpField label="شرح">
                  <ErpTextarea

                    value={job.description}
                    onChange={(e) =>
                      setJob({ ...job, description: e.target.value })
                    }
                  />
                </ErpField>
                <ErpField label="مسئولیت‌ها">
                  <ErpTextarea

                    value={job.responsibilities}
                    onChange={(e) =>
                      setJob({ ...job, responsibilities: e.target.value })
                    }
                  />
                </ErpField>
                <CreationLifecycleFields form={job} setForm={setJob} />
                <ErpButton
                  label="ثبت شغل"
                  icon={FaPlus}
                  disabled={saving || !job.code.trim() || !job.title.trim()}
                  onClick={() =>
                    run(
                      () => hrAPI.createJob(job),
                      "شغل ثبت شد.",
                      () => setJob(blankJob),
                    )
                  }
                />
              </div>
            </ErpCard>}
          </div>
        </ErpSection>
      )}
      {tab === "positions" && (
        <ErpSection
          title="جایگاه‌های سازمانی"
          description="ظرفیت فعال و متعهد، سرپرست ساختاری و زمینه پیش‌فرض هر جایگاه."
        >
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(330px,0.65fr)]">
            <div className="space-y-3">
              {visible(data.positions).map((item: any) => (
                <ErpCard key={item.id} className="p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <Link href={`/dashboard/hr/structure/positions/${item.id}?origin=${encodeURIComponent("/dashboard/hr/structure?tab=positions")}`} className="min-w-0 flex-1 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sds-focus-ring)]">
                      <p className="font-bold">{item.title}</p>
                      <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                        {item.code} · {item.job.title} ·{" "}
                        {item.organizationalUnit.name}
                      </p>
                      <p className="mt-2 text-xs text-[var(--sds-text-secondary)]">
                        سرپرست ساختاری:{" "}
                        {item.supervisorPosition?.title || "ندارد"}
                      </p>
                    </Link>
                    <div className="flex items-center gap-2">
                      <ErpBadge tone={item.vacancy ? "warning" : "success"}>
                        {item.occupancy.active.toLocaleString("fa-IR")} فعال ·{" "}
                        {item.occupancy.committed.toLocaleString("fa-IR")} متعهد
                        · {item.vacancy.toLocaleString("fa-IR")} خالی
                      </ErpBadge>
                      {data.capabilities?.canEditFoundation && <ErpButton
                        label="ویرایش"
                        icon={FaEdit}
                        variant="ghost"
                        onClick={() => openEdit("position", item)}
                      />}
                      {data.capabilities?.canPermanentlyDeleteFoundation && <ErpButton
                        label="حذف دائمی"
                        icon={FaTrash}
                        tone="danger"
                        variant="ghost"
                        onClick={() => void openPermanentDelete("position", item)}
                      />}
                      {data.capabilities?.canEditFoundation && <ErpButton
                        label={item.isActive ? "غیرفعال" : "فعال"}
                        icon={FaPowerOff}
                        tone={item.isActive ? "danger" : "success"}
                        variant="ghost"
                        onClick={() =>
                          run(
                            () =>
                              hrAPI.changeFoundationLifecycle("position", item.id, {
                                status: item.isActive ? "INACTIVE" : "ACTIVE",
                                effectiveFrom: new Date().toISOString().slice(0, 10),
                                reason: item.isActive ? "غیرفعال‌سازی از مدیریت ساختار" : "فعال‌سازی از مدیریت ساختار",
                                expectedUpdatedAt: item.updatedAt,
                                idempotencyKey: crypto.randomUUID(),
                              }),
                            "وضعیت جایگاه به‌روزرسانی شد.",
                          )
                        }
                      />}
                    </div>
                  </div>
                </ErpCard>
              ))}
              {!visible(data.positions).length && (
                <ErpEmptyState
                  icon={FaBuilding}
                  title="جایگاهی تعریف نشده است"
                  description="ابتدا شغل و واحد سازمانی را بسازید."
                />
              )}
            </div>
            {data.capabilities?.canEditFoundation && <ErpCard className="p-4">
              <FormTitle>تعریف جایگاه</FormTitle>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <ErpField label="کد" required>
                  <ErpInput

                    value={position.code}
                    onChange={(e) =>
                      setPosition({ ...position, code: e.target.value })
                    }
                  />
                </ErpField>
                <ErpField label="عنوان" required>
                  <ErpInput

                    value={position.title}
                    onChange={(e) =>
                      setPosition({ ...position, title: e.target.value })
                    }
                  />
                </ErpField>
                <ErpField label="شغل" required>
                  <ErpSearchableSelect aria-label="شغل"

                    value={position.jobId}
                    onChange={(e) =>
                      setPosition({ ...position, jobId: e.target.value })
                    }
                  >
                    <option value="">انتخاب شغل</option>
                    {data.jobs
                      .filter((x: any) => x.isActive)
                      .map((x: any) => (
                        <option key={x.id} value={x.id}>
                          {x.title}
                        </option>
                      ))}
                  </ErpSearchableSelect>
                </ErpField>
                <ErpField label="واحد سازمانی" required>
                  <ErpSearchableSelect aria-label="واحد سازمانی"

                    value={position.organizationalUnitId}
                    onChange={(e) =>
                      setPosition({
                        ...position,
                        organizationalUnitId: e.target.value,
                      })
                    }
                  >
                    <option value="">انتخاب واحد</option>
                    {data.organizationalUnits
                      .filter((x: any) => x.isActive)
                      .map((x: any) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </ErpSearchableSelect>
                </ErpField>
                <ErpField label="ظرفیت" required>
                  <ErpInput
                    inputMode="numeric"
                    min={1}

                    value={position.capacity}
                    onChange={(e) =>
                      setPosition({
                        ...position,
                        capacity: Number(normalizeIdentifierDigits(e.target.value)),
                      })
                    }
                  />
                </ErpField>
                <ErpField label="جایگاه سرپرست">
                  <ErpSearchableSelect aria-label="جایگاه سرپرست"

                    value={position.supervisorPositionId}
                    onChange={(e) =>
                      setPosition({
                        ...position,
                        supervisorPositionId: e.target.value,
                      })
                    }
                  >
                    <option value="">بدون سرپرست</option>
                    {data.positions
                      .filter((x: any) => x.isActive)
                      .map((x: any) => (
                        <option key={x.id} value={x.id}>
                          {x.title}
                        </option>
                      ))}
                  </ErpSearchableSelect>
                </ErpField>
                <ErpField label="محل کار">
                  <ErpSearchableSelect aria-label="محل کار"

                    value={position.workplaceId}
                    onChange={(e) =>
                      setPosition({ ...position, workplaceId: e.target.value })
                    }
                  >
                    <option value="">بدون پیش‌فرض</option>
                    {data.workplaces
                      .filter((x: any) => x.isActive)
                      .map((x: any) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </ErpSearchableSelect>
                </ErpField>
                <ErpField label="مرکز هزینه">
                  <ErpSearchableSelect aria-label="مرکز هزینه"

                    value={position.costCenterId}
                    onChange={(e) =>
                      setPosition({ ...position, costCenterId: e.target.value })
                    }
                  >
                    <option value="">بدون پیش‌فرض</option>
                    {data.costCenters
                      .filter((x: any) => x.isActive)
                      .map((x: any) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                  </ErpSearchableSelect>
                </ErpField>
                <CreationLifecycleFields form={position} setForm={setPosition} />
              </div>
              <div className="mt-4">
                <ErpButton
                  label="ثبت جایگاه"
                  icon={FaPlus}
                  disabled={
                    saving ||
                    !position.code.trim() ||
                    !position.title.trim() ||
                    !position.jobId ||
                    !position.organizationalUnitId
                  }
                  onClick={() =>
                    run(
                      () => hrAPI.createPosition(position),
                      "جایگاه ثبت شد.",
                      () => setPosition(blankPosition),
                    )
                  }
                />
              </div>
            </ErpCard>}
          </div>
        </ErpSection>
      )}
      {tab === "contexts" && (
        <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
          <CatalogSection
            title="محل‌های کار"
            canEdit={data.capabilities?.canEditFoundation}
            entityType="workplace"
            rows={visible(data.workplaces)}
            form={workplace}
            setForm={setWorkplace}
            saving={saving}
            onCreate={() =>
              run(
                () => hrAPI.createWorkplace(workplace),
                "محل کار ثبت شد.",
                () => setWorkplace({ code: "", name: "", description: "", ...creationLifecycle() }),
              )
            }
            onToggle={(item: any) =>
              run(
                () =>
                  hrAPI.changeFoundationLifecycle("workplace", item.id, {
                    status: item.isActive ? "INACTIVE" : "ACTIVE",
                    effectiveFrom: new Date().toISOString().slice(0, 10),
                    reason: item.isActive ? "غیرفعال‌سازی از مدیریت ساختار" : "فعال‌سازی از مدیریت ساختار",
                    expectedUpdatedAt: item.updatedAt,
                    idempotencyKey: crypto.randomUUID(),
                  }),
                "وضعیت محل کار به‌روزرسانی شد.",
              )
            }
            onEdit={(item: any) => openEdit("workplace", item)}
            onDelete={data.capabilities?.canPermanentlyDeleteCatalog ? (item: any) => void openPermanentDelete("workplace", item) : undefined}
          />
          <CatalogSection
            title="مراکز هزینه"
            canEdit={data.capabilities?.canEditFoundation}
            entityType="cost-center"
            rows={visible(data.costCenters)}
            form={costCenter}
            setForm={setCostCenter}
            saving={saving}
            onCreate={() =>
              run(
                () => hrAPI.createCostCenter(costCenter),
                "مرکز هزینه ثبت شد.",
                () => setCostCenter({ code: "", name: "", description: "", ...creationLifecycle() }),
              )
            }
            onToggle={(item: any) =>
              run(
                () =>
                  hrAPI.changeFoundationLifecycle("cost-center", item.id, {
                    status: item.isActive ? "INACTIVE" : "ACTIVE",
                    effectiveFrom: new Date().toISOString().slice(0, 10),
                    reason: item.isActive ? "غیرفعال‌سازی از مدیریت ساختار" : "فعال‌سازی از مدیریت ساختار",
                    expectedUpdatedAt: item.updatedAt,
                    idempotencyKey: crypto.randomUUID(),
                  }),
                "وضعیت مرکز هزینه به‌روزرسانی شد.",
              )
            }
            onEdit={(item: any) => openEdit("cost-center", item)}
            onDelete={data.capabilities?.canPermanentlyDeleteCatalog ? (item: any) => void openPermanentDelete("cost-center", item) : undefined}
          />
        </div>
      )}
      <ErpSheet
        open={Boolean(editTarget)}
        onClose={() => { if (!saving) setEditTarget(null); }}
        title="ویرایش تعریف سازمانی"
        presentation="modal"
        dismissible={!saving}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={() => setEditTarget(null)} />
            <ErpButton label="ذخیره تغییرات" icon={FaEdit} disabled={saving || !editTarget?.form.name.trim() || !editTarget?.form.reason.trim() || (["organizational-unit", "job", "position"].includes(editTarget?.entityType || "") && !editTarget?.form.code.trim())} onClick={saveEdit} />
          </div>
        }
      >
        {editTarget && (
          <div className="space-y-3">
            {["organizational-unit", "job", "position"].includes(editTarget.entityType) && (
              <>
                <ErpField label="کد" required>
                  <ErpInput value={editTarget.form.code} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, code: normalizeIdentifierDigits(event.target.value) } })} />
                </ErpField>
                {editTarget.form.code !== editTarget.item.code && (
                  <ErpInlineState kind="stale" title={`کد ${editTarget.item.code} آزاد می‌شود و کد ${editTarget.form.code || "جدید"} با شماره نسخه بعدی ثبت خواهد شد؛ شناسه داخلی تغییر نمی‌کند.`} />
                )}
              </>
            )}
            <ErpField label={editTarget.entityType === "job" || editTarget.entityType === "position" ? "عنوان" : "نام"} required>
              <ErpInput value={editTarget.form.name} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, name: event.target.value } })} />
            </ErpField>
            {editTarget.entityType === "organizational-unit" && (
              <>
                <ErpField label="نوع" required>
                  <ErpSelect value={editTarget.form.type} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, type: event.target.value } })}>
                    {Object.entries(unitTypeLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </ErpSelect>
                </ErpField>
                <ErpField label="واحد والد">
                  <ErpSearchableSelect aria-label="واحد والد" value={editTarget.form.parentId} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, parentId: event.target.value } })}>
                    <option value="">بدون والد</option>
                    {data.organizationalUnits.filter((item: any) => item.id !== editTarget.item.id && item.isActive).map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}
                  </ErpSearchableSelect>
                </ErpField>
              </>
            )}
            {editTarget.entityType === "position" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <ErpField label="شغل" required><ErpSearchableSelect aria-label="شغل" value={editTarget.form.jobId} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, jobId: event.target.value } })}>{data.jobs.filter((item: any) => item.isActive).map((item: any) => <option key={item.id} value={item.id}>{item.title}</option>)}</ErpSearchableSelect></ErpField>
                <ErpField label="واحد سازمانی" required><ErpSearchableSelect aria-label="واحد سازمانی" value={editTarget.form.organizationalUnitId} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, organizationalUnitId: event.target.value } })}>{data.organizationalUnits.filter((item: any) => item.isActive).map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</ErpSearchableSelect></ErpField>
                <ErpField label="جایگاه سرپرست"><ErpSearchableSelect aria-label="جایگاه سرپرست" value={editTarget.form.supervisorPositionId} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, supervisorPositionId: event.target.value } })}><option value="">بدون سرپرست</option>{data.positions.filter((item: any) => item.id !== editTarget.item.id && item.isActive).map((item: any) => <option key={item.id} value={item.id}>{item.title}</option>)}</ErpSearchableSelect></ErpField>
                <ErpField label="محل کار"><ErpSearchableSelect aria-label="محل کار" value={editTarget.form.workplaceId} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, workplaceId: event.target.value } })}><option value="">بدون پیش‌فرض</option>{data.workplaces.filter((item: any) => item.isActive).map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</ErpSearchableSelect></ErpField>
                <ErpField label="مرکز هزینه"><ErpSearchableSelect aria-label="مرکز هزینه" value={editTarget.form.costCenterId} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, costCenterId: event.target.value } })}><option value="">بدون پیش‌فرض</option>{data.costCenters.filter((item: any) => item.isActive).map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}</ErpSearchableSelect></ErpField>
                <ErpField label="ظرفیت جایگاه" required>
                  <div className="flex gap-2">
                    <ErpInput inputMode="numeric" value={editTarget.form.capacity} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, capacity: Number(normalizeIdentifierDigits(event.target.value)) } })} />
                    <ErpButton
                      label="ثبت ظرفیت"
                      variant="outline"
                      disabled={saving || !Number.isInteger(Number(editTarget.form.capacity)) || Number(editTarget.form.capacity) < 1 || Number(editTarget.form.capacity) === Number(editTarget.item.capacity) || !editTarget.form.reason.trim()}
                      onClick={saveEditCapacity}
                    />
                  </div>
                </ErpField>
              </div>
            )}
            {editTarget.entityType !== "position" && (
              <ErpField label="توضیح"><ErpTextarea value={editTarget.form.description} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, description: event.target.value } })} /></ErpField>
            )}
            {editTarget.entityType === "job" && (
              <ErpField label="مسئولیت‌ها"><ErpTextarea value={editTarget.form.responsibilities} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, responsibilities: event.target.value } })} /></ErpField>
            )}
            <ErpField label="تاریخ اثر" required><HrPersianCalendar value={fromIsoDate(editTarget.form.effectiveFrom)} onChange={(value) => setEditTarget({ ...editTarget, form: { ...editTarget.form, effectiveFrom: toIsoDate(value) } })} disablePastDates /></ErpField>
            <ErpField label="دلیل تغییر" required><ErpTextarea value={editTarget.form.reason} onChange={(event) => setEditTarget({ ...editTarget, form: { ...editTarget.form, reason: event.target.value } })} /></ErpField>
          </div>
        )}
      </ErpSheet>
      <ErpSheet
        open={Boolean(deleteTarget)}
        onClose={() => { if (!saving) closePermanentDelete(); }}
        title="پیش‌نمایش حذف دائمی"
        presentation="modal"
        dismissible={!saving}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="انصراف" variant="ghost" disabled={saving} onClick={closePermanentDelete} />
            <ErpButton label="حذف دائمی" icon={FaTrash} tone="danger" disabled={saving || deletePreviewLoading || !deletePreview?.eligible || !deleteForm.reason.trim() || deleteForm.confirmationCode !== deleteTarget?.item.code || !deleteForm.adminPassword} onClick={permanentlyDelete} />
          </div>
        }
      >
        {deleteTarget && (
          <div className="space-y-3">
            {deleteError && <ErpInlineState kind="error" title={deleteError} />}
            {deletePreviewLoading && <ErpLoading />}
            {deletePreview && deletePreview.resolvable.length > 0 && <ErpInlineState kind="stale" title="ابتدا وابستگی‌های جاری را تعیین تکلیف کنید" actions={deletePreview.resolvable.map((dependency) => ({ label: `${foundationDependencyLabel(dependency.kind)} (${dependency.count.toLocaleString("fa-IR")})`, href: dependency.href, variant: "outline" }))} />}
            {deletePreview?.eligible && (
              <>
                <p className="text-sm text-[var(--sds-text-secondary)]">تعریف جاری از پایگاه داده حذف می‌شود؛ کد آن بعداً قابل استفاده مجدد است و سابقه با شماره نسخه متمایز می‌ماند. کد دقیق را وارد کنید: <b>{deleteTarget.item.code}</b></p>
                <ErpField label="کد تأیید" required><ErpInput value={deleteForm.confirmationCode} onChange={(event) => setDeleteForm({ ...deleteForm, confirmationCode: event.target.value })} /></ErpField>
                <ErpField label="دلیل حذف" required><ErpTextarea value={deleteForm.reason} onChange={(event) => setDeleteForm({ ...deleteForm, reason: event.target.value })} /></ErpField>
                <ErpField label="رمز عبور کاربر مجاز" required><ErpInput type="password" value={deleteForm.adminPassword} onChange={(event) => setDeleteForm({ ...deleteForm, adminPassword: event.target.value })} /></ErpField>
              </>
            )}
          </div>
        )}
      </ErpSheet>
    </ErpPage>
  );
}

function FormTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mb-4 font-bold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
      {children}
    </h3>
  );
}
function CreationLifecycleFields({ form, setForm }: { form: any; setForm: (value: any) => void }) {
  return (
    <>
      <ErpField label="وضعیت آغاز" required>
        <ErpSelect value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
          <option value="ACTIVE">فعال</option>
          <option value="INACTIVE">غیرفعال</option>
        </ErpSelect>
      </ErpField>
      <ErpField label={form.status === "ACTIVE" ? "تاریخ فعال‌سازی" : "تاریخ ثبت وضعیت"} required>
        <HrPersianCalendar value={fromIsoDate(form.effectiveFrom)} onChange={(value) => setForm({ ...form, effectiveFrom: toIsoDate(value) })} disablePastDates />
      </ErpField>
    </>
  );
}
function ItemCard({
  title,
  meta,
  active,
  onToggle,
  onEdit,
  onDelete,
  href,
}: {
  title: string;
  meta: string;
  active: boolean;
  onToggle?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  href?: string;
}) {
  return (
    <ErpCard className="p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        {href ? <Link href={href} className="min-h-11 min-w-0 flex-[1_1_10rem] break-words rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--sds-focus-ring)]">
          <p className="font-bold">{title}</p>
          <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
            {meta}
          </p>
        </Link> : <div className="min-w-0 flex-1"><p className="font-bold">{title}</p><p className="mt-1 text-xs text-[var(--sds-text-secondary)]">{meta}</p></div>}
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <ErpBadge tone={active ? "success" : "neutral"}>
            {active ? "فعال" : "غیرفعال"}
          </ErpBadge>
          {onEdit && <ErpButton label="ویرایش" icon={FaEdit} variant="ghost" onClick={onEdit} />}
          {onDelete && <ErpButton label="حذف دائمی" icon={FaTrash} tone="danger" variant="ghost" onClick={onDelete} />}
          {onToggle && <ErpButton
            label={active ? "غیرفعال" : "فعال"}
            icon={FaPowerOff}
            tone={active ? "danger" : "success"}
            variant="ghost"
            onClick={onToggle}
          />}
        </div>
      </div>
    </ErpCard>
  );
}
function CatalogSection({
  title,
  entityType: _entityType,
  rows,
  form,
  setForm,
  saving,
  onCreate,
  onToggle,
  onEdit,
  onDelete,
  canEdit,
}: any) {
  return (
    <ErpSection title={title}>
      <div className="space-y-3">
        {canEdit && <ErpCard className="p-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <ErpField label="کد" required>
              <ErpInput

                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
              />
            </ErpField>
            <ErpField label="نام" required>
              <ErpInput

                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </ErpField>
            <div className="sm:col-span-2">
              <ErpField label="توضیح">
                <ErpInput

                  value={form.description}
                  onChange={(e) =>
                    setForm({ ...form, description: e.target.value })
                  }
                />
              </ErpField>
            </div>
            <CreationLifecycleFields form={form} setForm={setForm} />
          </div>
          <div className="mt-3">
            <ErpButton
              label="ثبت"
              icon={FaPlus}
              disabled={saving || !form.code.trim() || !form.name.trim()}
              onClick={onCreate}
            />
          </div>
        </ErpCard>}
        {rows.map((item: any) => (
          <ItemCard
            key={item.id}
            title={item.name}
            meta={`${item.code}${item.description ? ` · ${item.description}` : ""}`}
            active={item.isActive}
            onToggle={canEdit ? () => onToggle(item) : undefined}
            onEdit={canEdit ? () => onEdit(item) : undefined}
            onDelete={onDelete ? () => onDelete(item) : undefined}
          />
        ))}
      </div>
    </ErpSection>
  );
}
