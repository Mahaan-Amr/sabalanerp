"use client";
import { ErpEmptyState, ErpListContent, ErpCheckbox, ErpField, ErpInput, ErpPressable, ErpSegmentedControl, ErpSearchableSelect } from "@/components/erp";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  FaArchive,
  FaClipboardList,
  FaFilter,
  FaPlus,
  FaSearch,
  FaSync,
  FaUndo,
} from "react-icons/fa";
import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpInlineState,
  ErpLoading,
  ErpPage,
  ErpSection,
  ErpSheet,
} from "@/components/erp";
import { hrAPI, hrAuthorizationAPI } from "@/lib/api";
import { hiringAPI, hiringError } from "@/lib/hiringApi";
import { normalizeIdentifierDigits } from "@/lib/numberFormat";
import { dateTimeFa } from "@/features/hr/hrUi";
import { hrDisplayLabel } from "@/features/hr/hrDisplay";
import {
  hiringLifecyclePhaseOptions,
  hiringLifecycleStatusLabel,
  type HiringLifecycleStatus,
} from "@/features/hr-hiring/hiringLifecycleViewModel";
import {
  buildHiringQueueParams,
  buildHiringCaseHref,
  buildHiringQueueHref,
  parseHiringQueueContext,
  type HiringQueueFilters,
} from "@/features/hr-hiring/hiringQueueViewModel";
import {useUnarchivedDraftGuard} from '@/lib/useUnarchivedDraftGuard';
import {useModelDraftRecovery} from '@/lib/useModelDraftRecovery';
import {ModelDraftRecovery} from '@/components/ModelDraftRecovery';
import {parseHiringCreateDraft} from '@/features/hr-hiring/hiringCreateDraft';
import { HR_HIRING_METRIC_VIEWS } from "@/features/hr-hiring/hrHiringMetricViews";

type HiringCreateForm = {
  firstName: string;
  lastName: string;
  mobile: string;
  nationalCode: string;
  positionId: string;
};
type FormalAssessmentKind = "DISC" | "EQ" | "BIG_FIVE";
type FormalAssessmentDecision = "" | "SELECT" | "NONE";
type FormalAssessmentExecutionMethod = "APPLICANT" | "COMPANY";
type CreateOutcome = { kind: "success" | "error" | "stale"; title: string } | null;
const formalAssessmentOptions: Array<{ value: FormalAssessmentKind; label: string }> = [
  { value: "DISC", label: "DISC (ارزیابی الگوی رفتاری دیسک)" },
  { value: "EQ", label: "EQ (ارزیابی هوش هیجانی)" },
  { value: "BIG_FIVE", label: "BIG FIVE (ارزیابی پنج عامل بزرگ شخصیت)" },
];
const blank: HiringCreateForm = {
  firstName: "",
  lastName: "",
  mobile: "",
  nationalCode: "",
  positionId: "",
};
const blankFilters: HiringQueueFilters = {
  attention: "",
  phase: "",
  outcome: "",
  search: "",
  positionId: "",
  disposition: "",
  sortBy: "priority",
  sortDirection: "asc",
  page: 1,
};
const badgeTone = (status: HiringLifecycleStatus) => {
  if (status === "COMPLETED") return "success";
  if (status === "ACTION_REQUIRED") return "info";
  if (status === "WAITING") return "warning";
  if (status === "BLOCKED") return "danger";
  return "neutral";
};

export default function HiringCasesPage() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const initialContext = parseHiringQueueContext(searchParams);
  const representedView = searchParams.get("view") === HR_HIRING_METRIC_VIEWS.actionableCollateralOrContracts
    ? HR_HIRING_METRIC_VIEWS.actionableCollateralOrContracts
    : "";
  const [rows, setRows] = useState<any[]>([]);
  const [positions, setPositions] = useState<any[]>([]);
  const [form, setForm] = useState<HiringCreateForm>(blank);
  const [filters, setFilters] = useState<HiringQueueFilters>(initialContext.filters);
  const [filterDraft, setFilterDraft] = useState<HiringQueueFilters | null>(null);
  const [searchDraft, setSearchDraft] = useState(initialContext.filters.search || "");
  const [loading, setLoading] = useState(true);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [createUncertain,setCreateUncertain]=useState(false);
  const [error, setError] = useState("");
  const [referenceIssue, setReferenceIssue] = useState("");
  const [createOutcome, setCreateOutcome] = useState<CreateOutcome>(null);
  const [actionPermissions, setActionPermissions] = useState<string[]>([]);
  const [assessmentDecision, setAssessmentDecision] = useState<FormalAssessmentDecision>("");
  const [assessmentKinds, setAssessmentKinds] = useState<FormalAssessmentKind[]>([]);
  const [assessmentExecutionMethod, setAssessmentExecutionMethod] = useState<FormalAssessmentExecutionMethod>("APPLICANT");
  const [meta, setMeta] = useState({ page: 1, totalPages: 1, total: 0 });
  const [decisionDetail, setDecisionDetail] = useState<any>(null);
  const [archiveView, setArchiveView] = useState(initialContext.archived);
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createDiscardOpen, setCreateDiscardOpen] = useState(false);
  const [inviteTarget, setInviteTarget] = useState<any>(null);
  const [evaluationSettingsOpen, setEvaluationSettingsOpen] = useState(false);
  const [evaluationSettings, setEvaluationSettings] = useState<{ positions: any[]; selected: Record<string, string[]> }>({ positions: [], selected: {} });
  useUnarchivedDraftGuard('hr-evaluator-settings',evaluationSettingsOpen);
  const requestSequence = useRef(0);
  const foundationLoaded = useRef(false);
  const programmaticHref = useRef("");
  const canManageFormalAssessmentPlan = actionPermissions.includes("MANAGE_COMPANY_EVALUATION_PLAN");
  const canManageRecruitmentCases = actionPermissions.includes("MANAGE_RECRUITMENT_CASE");
  const canViewInterviewCriteria = actionPermissions.includes("VIEW_INITIAL_INTERVIEW_CRITERIA");
  const canManageEvaluatorSettings = actionPermissions.includes("MANAGE_RECRUITMENT_EVALUATOR_SETTINGS");
  const createDirty = Boolean(form.firstName || form.lastName || form.mobile || form.nationalCode || form.positionId || assessmentDecision || assessmentKinds.length || assessmentExecutionMethod !== "APPLICANT");
  const draftRecovery=useModelDraftRecovery({workflow:'hr-hiring-create',route:'/dashboard/hr/hiring',record:'new-applicant',baseVersion:'new',
    model:{form,assessmentDecision,assessmentExecutionMethod,assessmentKinds},empty:!createDirty,active:createOpen||createDirty,busy,submissionUncertain:createUncertain,
    parse:parseHiringCreateDraft,restore:value=>{setForm(value.form);setAssessmentDecision(value.assessmentDecision);setAssessmentKinds(value.assessmentKinds);setAssessmentExecutionMethod(value.assessmentExecutionMethod);setCreateOpen(true);}});
  const openEvaluationSettings = async () => {
    try {
      setBusy(true); setError("");
      const response = await hiringAPI.companyEvaluationSettings();
      const selected: Record<string, string[]> = { MANAGEMENT_INTERVIEW: [], HR_MANAGER_INTERVIEW: [] };
      for (const item of response.data.data.eligibilities || []) selected[item.evaluationType] = [...(selected[item.evaluationType] || []), item.positionId];
      setEvaluationSettings({ positions: response.data.data.positions || [], selected });
      setEvaluationSettingsOpen(true);
    } catch (cause) { setError(hiringError(cause)); } finally { setBusy(false); }
  };

  const load = async (nextFilters: HiringQueueFilters = filters, nextArchiveView = archiveView) => {
    const sequence = ++requestSequence.current;
    const needsReference = !foundationLoaded.current;
    try {
      setLoading(true);
      setError("");
      setReferenceIssue("");
      const [casesResult, referenceResult, permissionsResult] = await Promise.allSettled([
        hiringAPI.list({
          ...buildHiringQueueParams(nextFilters),
          archived: String(nextArchiveView),
          ...(representedView ? { view: representedView } : {}),
        }),
        needsReference ? hrAPI.getOperationalReference("recruitment") : Promise.resolve(null),
        needsReference ? hrAuthorizationAPI.getMe() : Promise.resolve(null),
      ]);
      if (sequence !== requestSequence.current) return;
      if (casesResult.status === "rejected") throw casesResult.reason;
      const cases = casesResult.value;
      setRows(cases.data.data);
      setMeta(
        cases.data.meta || {
          page: 1,
          totalPages: 1,
          total: cases.data.data.length,
        },
      );
      if (referenceResult.status === "fulfilled" && referenceResult.value) {
        const reference = referenceResult.value;
        setPositions(reference.data.data.positions || []);
      } else if (needsReference) {
        setPositions([]);
        setReferenceIssue("اطلاعات جایگاه‌ها موقتاً در دسترس نیست؛ صف جذب همچنان قابل استفاده است.");
      }
      if (permissionsResult.status === "fulfilled" && permissionsResult.value) {
        const permissions = permissionsResult.value;
        setActionPermissions(permissions.data.data.actionPermissionCodes || []);
      } else if (needsReference) {
        setActionPermissions([]);
      }
      if (
        needsReference
        && referenceResult.status === "fulfilled"
        && Boolean(referenceResult.value)
        && permissionsResult.status === "fulfilled"
        && Boolean(permissionsResult.value)
      ) {
        foundationLoaded.current = true;
      }
    } catch (cause) {
      setError(hiringError(cause));
    } finally {
      if (sequence === requestSequence.current) {
        setLoading(false);
        setHasLoaded(true);
      }
    }
  };

  useEffect(() => {
    const restored = parseHiringQueueContext(searchParams);
    setFilters(restored.filters);
    setSearchDraft(restored.filters.search || "");
    setArchiveView(restored.archived);
    const currentHref = buildHiringQueueHref(restored.filters, restored.archived, representedView);
    if (programmaticHref.current === currentHref) {
      programmaticHref.current = "";
      return;
    }
    programmaticHref.current = "";
    void load(restored.filters, restored.archived).then(() => {
      const focus = searchParams.get("focus");
      const storedScroll = sessionStorage.getItem("hrHiringQueueScroll");
      window.setTimeout(() => {
        if (focus) Array.from(document.querySelectorAll<HTMLAnchorElement>(`[data-hiring-case="${CSS.escape(focus)}"]`)).find(link => link.getClientRects().length)?.focus();
        else if (storedScroll) window.scrollTo({ top: Number(storedScroll), behavior: "auto" });
      }, 50);
    });
    // URL-owned state is intentionally reloaded after browser Back or in-app return.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams, representedView]);

  const commitContext = (nextFilters: HiringQueueFilters, nextArchiveView = archiveView) => {
    const href = buildHiringQueueHref(nextFilters, nextArchiveView, representedView);
    setFilters(nextFilters);
    setSearchDraft(nextFilters.search || "");
    setArchiveView(nextArchiveView);
    programmaticHref.current = href;
    router.replace(href);
    void load(nextFilters, nextArchiveView);
  };

  useEffect(() => {
    const committedSearch = (filters.search || "").trim();
    const nextSearch = searchDraft.trim();
    if (nextSearch === committedSearch) return;
    const timeout = window.setTimeout(() => {
      commitContext({ ...filters, search: nextSearch, page: 1 });
    }, 250);
    return () => window.clearTimeout(timeout);
    // Only text entry owns this debounce; the remaining filters keep their explicit apply action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchDraft]);

  const hasQueueFilters = Boolean(filters.positionId || filters.disposition || filters.attention
    || filters.phase || filters.outcome || filters.sortBy !== blankFilters.sortBy
    || filters.sortDirection !== blankFilters.sortDirection);
  const applyQueueFilters = (nextFilters: HiringQueueFilters | null) => {
    if (!nextFilters) return;
    commitContext({ ...nextFilters, search: searchDraft.trim(), page: 1 });
    setFilterDraft(null);
  };

  const queueHref = buildHiringQueueHref(filters, archiveView, representedView);
  const rememberQueuePosition = () => sessionStorage.setItem("hrHiringQueueScroll", String(window.scrollY));

  const create = async () => {
    if(createUncertain)return;
    try {
      setBusy(true);
      setError("");
      setCreateError("");
      const response = await hiringAPI.create({
        ...form,
        ...(canManageFormalAssessmentPlan ? {
          formalAssessmentPlan: {
            explicitlyNoAssessment: assessmentDecision === "NONE",
            executionMethod: assessmentDecision === "SELECT" ? assessmentExecutionMethod : null,
            selections: assessmentDecision === "SELECT"
              ? assessmentKinds.map((assessmentKind) => ({ assessmentKind, executionMethod: assessmentExecutionMethod }))
              : [],
          },
        } : {}),
      });
      const createdCandidate = response.data.data.candidate;
      const delivery = response.data.data.invitationDelivery;
      if (delivery?.status === "SENT") {
        setCreateOutcome({ kind: "success", title: `پرونده ${createdCandidate.firstName} ${createdCandidate.lastName} ساخته شد و پیامک دعوت با موفقیت ارسال شد.${delivery.debugOtp ? ` کد محیط آزمایشی: ${delivery.debugOtp}` : ""}` });
      } else if (delivery?.status === "QUEUED") {
        setCreateOutcome({ kind: "success", title: "پرونده و برنامه ارزیابی ثبت شد. پیامک دعوت در صف ارسال است." });
      } else if (delivery?.status === "FAILED") {
        setCreateOutcome({ kind: "error", title: `پرونده و برنامه ارزیابی ثبت شد، اما ارسال پیامک ناموفق بود. از داخل پرونده دوباره ارسال کنید.${delivery.error ? ` ${delivery.error}` : ""}` });
      } else if (delivery?.status === "UNKNOWN") {
        setCreateOutcome({ kind: "stale", title: "پرونده و برنامه ارزیابی ثبت شد، اما نتیجه ارسال پیامک مشخص نیست. وضعیت ارسال را بررسی کنید و پیش از ارسال مجدد از تحویل نشدن آن مطمئن شوید." });
      } else {
        setCreateOutcome({ kind: "success", title: `پرونده ${createdCandidate.firstName} ${createdCandidate.lastName} ساخته شد. کاربر دارای مجوز مدیریت برنامه ارزیابی باید برنامه را نهایی کند تا دعوت ارسال شود.` });
      }
      setForm(blank);
      setAssessmentDecision("");
      setAssessmentKinds([]);
      setAssessmentExecutionMethod("APPLICANT");
      setCreateOpen(false);
      await load();
    } catch (cause) {
      const failure=cause as {response?:{status?:number}};if(!failure?.response||(failure.response.status??0)>=500)setCreateUncertain(true);
      setCreateError(hiringError(cause));
    } finally {
      setBusy(false);
    }
  };

  const invite = async (id: string) => {
    try {
      setBusy(true);
      const result = await hiringAPI.invite(id);
      setCreateOutcome({ kind: "success", title: `دعوت‌نامه ارسال شد.${result.data.data.debugOtp ? ` کد محیط آزمایشی: ${result.data.data.debugOtp}` : ""}` });
      return true;
    } catch (cause) {
      setError(hiringError(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };


  if (loading && !hasLoaded) return <ErpLoading />;

  return (
    <ErpPage appearance="glass"
      eyebrow="منابع انسانی · جذب"
      title="جذب و پرونده‌های متقاضیان"
      description="جریان یکپارچه متقاضی، بررسی، پیشنهاد همکاری، تبدیل به پرسنل و فعال‌سازی"
      backHref="/dashboard/hr"
      metrics={[
        { label: archiveView ? "پرونده بایگانی" : "پرونده در صف", value: meta.total.toLocaleString("fa-IR"), tone: archiveView ? "warning" : "primary" },
        { label: "جایگاه فعال", value: positions.filter((item: any) => item.isActive).length.toLocaleString("fa-IR"), tone: "neutral" },
      ]}
      actions={[
        ...(canManageRecruitmentCases ? [{
          label: "ایجاد متقاضی",
          icon: FaPlus,
          onClick: () => {
            setCreateError("");
            setCreateOpen(true);
          },
          tone: "success",
        } as const] : []),
        {
          label: archiveView ? "فهرست فعال" : "بایگانی متقاضیان",
          icon: archiveView ? FaUndo : FaArchive,
          onClick: () => commitContext({ ...filters, page: 1 }, !archiveView),
        },
        ...(canViewInterviewCriteria ? [{
          label: "معیارهای مصاحبه اولیه",
          icon: FaClipboardList,
          href: "/dashboard/hr/interview-criteria",
        } as const] : []),
        ...(canManageEvaluatorSettings ? [{ label: "تنظیم جایگاه‌های ارزیاب", icon: FaClipboardList, onClick: openEvaluationSettings } as const] : []),
        { label: "به‌روزرسانی", icon: FaSync, onClick: () => load() },
      ]}
    >
      {error && <ErpInlineState kind="error" title={error} />}
      {referenceIssue && <ErpInlineState kind="stale" title={referenceIssue} />}
      {createOutcome && <ErpInlineState kind={createOutcome.kind} title={createOutcome.title} />}

      <ErpSheet open={evaluationSettingsOpen} onClose={() => setEvaluationSettingsOpen(false)} title="جایگاه‌های مجاز ارزیاب جذب" presentation="modal" dismissible={!busy}>
        <div className="space-y-4 p-4">
          {[["MANAGEMENT_INTERVIEW", "مصاحبه مدیریت"], ["HR_MANAGER_INTERVIEW", "مصاحبه مدیر منابع انسانی"]].map(([type, label]) => (
            <ErpCard key={type} className="space-y-3 p-4">
              <b>{label}</b>
              <p className="text-xs text-[var(--sds-text-secondary)]">Personnel فعالِ جایگاه‌های انتخاب‌شده در فهرست ارزیابان این نوع نمایش داده می‌شوند.</p>
              <div className="grid gap-2 sm:grid-cols-2">
                {evaluationSettings.positions.map((position) => <ErpCheckbox key={position.id} label={`${position.title} · ${position.code}`} checked={(evaluationSettings.selected[type] || []).includes(position.id)} onChange={(event) => setEvaluationSettings((current) => ({ ...current, selected: { ...current.selected, [type]: event.target.checked ? [...(current.selected[type] || []), position.id] : (current.selected[type] || []).filter((id) => id !== position.id) } }))} />)}
              </div>
              <ErpButton label="ذخیره جایگاه‌های مجاز" disabled={busy} onClick={async () => {
                try { setBusy(true); setError(""); await hiringAPI.saveCompanyEvaluationSettings(type, evaluationSettings.selected[type] || []); setCreateOutcome({ kind: "success", title: "تنظیمات ارزیابان ذخیره شد." }); } catch (cause) { setError(hiringError(cause)); } finally { setBusy(false); }
              }} />
            </ErpCard>
          ))}
        </div>
      </ErpSheet>

      <ErpSheet
        open={createOpen}
        onClose={() => {
          if (createDirty) setCreateDiscardOpen(true);
          else setCreateOpen(false);
        }}
        title="ایجاد متقاضی و ارسال دعوت"
        presentation="modal"
        dismissible={!busy}
      >
        <ErpCard className="grid gap-3 p-4 sm:grid-cols-2">
          <div className="sm:col-span-2"><ModelDraftRecovery recovery={draftRecovery} empty={!createDirty}/></div>
          {createUncertain&&<div className="sm:col-span-2"><ErpInlineState kind="stale" title="نتیجهٔ ایجاد نامشخص است؛ پیش از ارسال دوباره فهرست متقاضیان را بررسی کنید. نوشته‌ها قابل حفظ و دریافت هستند."/></div>}
          {createError && <div className="sm:col-span-2"><ErpInlineState kind="error" title={createError} /></div>}
          <ErpInput

            placeholder="نام"
            value={form.firstName}
            onChange={(event) =>
              setForm({ ...form, firstName: event.target.value })
            }
          />
          <ErpInput

            placeholder="نام خانوادگی"
            value={form.lastName}
            onChange={(event) =>
              setForm({ ...form, lastName: event.target.value })
            }
          />
          <ErpInput

            placeholder="شماره همراه"
            value={form.mobile}
            onChange={(event) =>
              setForm({ ...form, mobile: normalizeIdentifierDigits(event.target.value) })
            }
          />
          <ErpInput

            placeholder="کد ملی (اختیاری در دعوت)"
            value={form.nationalCode}
            onChange={(event) =>
              setForm({ ...form, nationalCode: normalizeIdentifierDigits(event.target.value) })
            }
          />
          <ErpSearchableSelect aria-label="انتخاب جایگاه"
            value={form.positionId}
            onChange={(event) =>
              setForm({ ...form, positionId: event.target.value })
            }
          >
            <option value="">انتخاب جایگاه</option>
            {positions
              .filter((position: any) => position.isActive)
              .map((position: any) => (
                <option key={position.id} value={position.id}>
                  {position.title}
                </option>
              ))}
          </ErpSearchableSelect>
          {canManageFormalAssessmentPlan && (
            <ErpCard className="grid gap-4 p-4 sm:col-span-2">
              <div>
                <p className="font-semibold text-[var(--sds-text-primary)]">تصمیم ارزیابی رسمی شرکت</p>
                <p className="mt-1 text-sm text-[var(--sds-text-secondary)]">پیش از ساخت پرونده باید آزمون‌ها یا گزینهٔ «بدون ارزیابی رسمی» را صریحاً تعیین کنید.</p>
              </div>
              <ErpSegmentedControl
                appearance="toolbar"
                mobileColumns={2}
                value={assessmentDecision}
                onChange={(value) => {
                  setAssessmentDecision(value);
                  if (value === "NONE") setAssessmentKinds([]);
                }}
                options={[
                  { value: "", label: "هنوز تصمیم نگرفته‌ام" },
                  { value: "SELECT", label: "انتخاب آزمون‌ها" },
                  { value: "NONE", label: "بدون ارزیابی رسمی" },
                ]}
              />
              {assessmentDecision === "SELECT" && (
                <div className="grid gap-3">
                  <div className="grid gap-2 sm:grid-cols-3">
                    {formalAssessmentOptions.map((option) => (
                      <ErpCheckbox
                        key={option.value}
                        label={option.label}
                        checked={assessmentKinds.includes(option.value)}
                        onChange={(event) => setAssessmentKinds((current) => event.target.checked
                          ? [...current, option.value]
                          : current.filter((kind) => kind !== option.value))}
                      />
                    ))}
                  </div>
                  <div>
                    <p className="mb-2 text-sm font-semibold text-[var(--sds-text-primary)]">روش اجرای مشترک برای همهٔ آزمون‌های انتخاب‌شده</p>
                    <ErpSegmentedControl
                      appearance="toolbar"
                      mobileColumns={2}
                      value={assessmentExecutionMethod}
                      onChange={setAssessmentExecutionMethod}
                      options={[
                        { value: "APPLICANT", label: "توسط متقاضی در فرم /apply" },
                        { value: "COMPANY", label: "حضوری در شرکت" },
                      ]}
                    />
                  </div>
                </div>
              )}
            </ErpCard>
          )}
          <div className="sm:col-span-2">
            <ErpButton
              label="ساخت پرونده"
              icon={FaPlus}
              disabled={
                busy ||
                createUncertain ||
                !form.firstName ||
                !form.lastName ||
                !form.mobile ||
                !form.positionId ||
                (canManageFormalAssessmentPlan && (
                  !assessmentDecision ||
                  (assessmentDecision === "SELECT" && assessmentKinds.length === 0)
                ))
              }
              onClick={create}
              tone="success"
            />
          </div>
        </ErpCard>
      </ErpSheet>
      <ErpSheet
        open={createDiscardOpen}
        onClose={() => setCreateDiscardOpen(false)}
        title="صرف‌نظر از اطلاعات واردشده؟"
        presentation="modal"
        dismissible={!busy}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="ادامه ویرایش" variant="ghost" disabled={busy} onClick={() => setCreateDiscardOpen(false)} />
            <ErpButton
              label="حذف اطلاعات"
              tone="danger"
              disabled={busy}
              onClick={() => {
                setForm(blank);
                setAssessmentDecision("");
                setAssessmentKinds([]);
                setAssessmentExecutionMethod("APPLICANT");
                setCreateDiscardOpen(false);
                setCreateOpen(false);
              }}
            />
          </div>
        }
      >
        <ErpInlineState kind="stale" title="اطلاعات این فرم هنوز ذخیره نشده است." />
      </ErpSheet>

      <ErpSection title="صف جذب" className="min-w-0">
        <div className="mb-4 flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <FaSearch className="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--sds-text-muted)]" />
            <ErpInput
              type="search"
              aria-label="جست‌وجوی پرونده‌های متقاضیان"
              placeholder="جست‌وجوی متقاضی"
              className="w-full min-w-0 pr-10"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") commitContext({ ...filters, search: searchDraft.trim(), page: 1 });
              }}
            />
          </div>
          <ErpButton className="shrink-0" label="فیلترها" icon={FaFilter} opensDialog
            variant={hasQueueFilters ? "soft" : "outline"} onClick={() => setFilterDraft(filters)} />
        </div>

        <ErpSheet open={filterDraft !== null} onClose={() => setFilterDraft(null)}
          title="فیلترهای صف جذب" presentation="modal"
          footer={<div className="flex flex-wrap gap-2">
            <ErpButton label="اعمال فیلتر" onClick={() => applyQueueFilters(filterDraft)} />
            <ErpButton label="پاک‌کردن فیلترها" variant="ghost" onClick={() => applyQueueFilters(blankFilters)} />
          </div>}
        >
          {filterDraft && <div className="grid min-w-0 gap-3 sm:grid-cols-2 [&>*]:min-w-0">
            <ErpField label="شغل و جایگاه">
              <ErpSearchableSelect aria-label="شغل و جایگاه" value={filterDraft.positionId || ""}
                onChange={(event) => setFilterDraft({ ...filterDraft, positionId: event.target.value })}>
                <option value="">همه جایگاه‌ها</option>
                {positions.map((position: any) => <option key={position.id} value={position.id}>{position.title}</option>)}
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="برچسب پرونده">
              <ErpSearchableSelect searchable={false} aria-label="برچسب پرونده" value={filterDraft.disposition || ""}
                onChange={(event) => setFilterDraft({ ...filterDraft, disposition: event.target.value })}>
                <option value="">همه برچسب‌ها</option>
                <option value="INITIAL_REJECTED">رد اولیه</option>
                <option value="RESERVE">رد/ذخیره</option>
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="نیاز به اقدام">
              <ErpSearchableSelect searchable={false} aria-label="نیاز به اقدام" value={filterDraft.attention}
                onChange={(event) => setFilterDraft({ ...filterDraft, attention: event.target.value as HiringQueueFilters["attention"] })}>
                <option value="">همه وضعیت‌ها</option>
                <option value="MY_ACTIONS">اقدام‌های من</option>
                <option value="BLOCKED">مسدود</option>
                <option value="WAITING">در انتظار</option>
                <option value="PAUSED">متوقف</option>
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="مرحلهٔ پرونده">
              <ErpSearchableSelect searchable={false} aria-label="مرحلهٔ پرونده" value={filterDraft.phase}
                onChange={(event) => setFilterDraft({ ...filterDraft, phase: event.target.value })}>
                <option value="">همه مراحل</option>
                {hiringLifecyclePhaseOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="نتیجهٔ پرونده" className="sm:col-span-2">
              <ErpSearchableSelect searchable={false} aria-label="نتیجهٔ پرونده" value={filterDraft.outcome}
                onChange={(event) => setFilterDraft({ ...filterDraft, outcome: event.target.value })}>
                <option value="">بدون پرونده‌های استخدام‌شده</option>
                <option value="ALL">همه با پرونده‌های استخدام‌شده</option>
                <option value="HIRED">استخدام‌شده</option>
                <option value="REJECTED">رد شده</option>
                <option value="WITHDRAWN">انصراف متقاضی</option>
                <option value="REQUEST_CANCELLED">لغو درخواست</option>
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="مرتب‌سازی">
              <ErpSearchableSelect searchable={false} aria-label="مرتب‌سازی" value={filterDraft.sortBy || "priority"}
                onChange={(event) => setFilterDraft({ ...filterDraft, sortBy: event.target.value as HiringQueueFilters["sortBy"] })}>
                <option value="priority">اولویت رسیدگی</option>
                <option value="updatedAt">آخرین تغییر</option>
                <option value="candidateName">نام متقاضی</option>
                <option value="position">شغل و جایگاه</option>
                <option value="status">وضعیت پرونده</option>
              </ErpSearchableSelect>
            </ErpField>
            <ErpField label="جهت مرتب‌سازی">
              <ErpSearchableSelect searchable={false} aria-label="جهت مرتب‌سازی" value={filterDraft.sortDirection || "asc"}
                onChange={(event) => setFilterDraft({ ...filterDraft, sortDirection: event.target.value as HiringQueueFilters["sortDirection"] })}>
                <option value="desc">نزولی</option>
                <option value="asc">صعودی</option>
              </ErpSearchableSelect>
            </ErpField>
          </div>}
        </ErpSheet>

        <div aria-busy={loading}>
          <ErpListContent rows={rows} rowKey={row => row.id} density="compact"
            columns={[
              { id: 'candidate', header: 'متقاضی و موبایل', mobilePlacement: 'header', cell: row => <>
                <Link className="sds-text-primary inline-flex min-h-11 items-center font-bold" data-hiring-case={row.id}
                  href={buildHiringCaseHref(row.id, queueHref)} onClick={rememberQueuePosition}>
                  {row.candidate.firstName} {row.candidate.lastName}
                </Link>
                <p className="sds-text-secondary text-xs"><bdi dir="ltr">{row.candidate.mobile}</bdi></p>
              </> },
              { id: 'position', header: 'شغل / جایگاه', cell: row => <>{row.position.job?.title || "—"} · {row.position.title}</> },
              { id: 'phase', header: 'مرحله', cell: row => row.lifecycleSummary
                ? `${row.lifecycleSummary.phaseNumber.toLocaleString('fa-IR')}. ${row.lifecycleSummary.phaseTitle}`
                : hrDisplayLabel(row.stage) },
              { id: 'state', header: 'وضعیت و برچسب', mobilePlacement: 'header', cell: row => <div className="space-y-1">
                {row.lifecycleSummary && <ErpBadge tone={badgeTone(row.lifecycleSummary.status)}>{hiringLifecycleStatusLabel[row.lifecycleSummary.status as HiringLifecycleStatus]}</ErpBadge>}
                <p>{row.disposition || row.outcome ? hrDisplayLabel(row.disposition || row.outcome) : "فعال"}</p>
                {row.archivedAt && <p className="sds-text-secondary text-xs">بایگانی‌شده در {dateTimeFa(row.archivedAt)} توسط {row.archivedByDisplayName || "کاربر نامشخص"} · دلیل {row.archiveReason || "ثبت نشده"}</p>}
              </div> },
              ...[
                ['HR_INTERVIEW', 'مصاحبه اولیه با HR'],
                ['HR_PRELIMINARY_APPROVAL', 'تأیید اولیه HR'],
                ['COMPANY_APPROVAL', 'تأیید مدیریت'],
              ].map(([kind, header]) => ({
                id: kind, header, cell: (row: typeof rows[number]) => {
                  const decision = row.decisions?.[kind];
                  const positive = decision?.outcome === 'POSITIVE';
                  const negative = decision?.outcome === 'NEGATIVE';
                  return <ErpButton size="compact" variant="soft"
                    tone={positive ? 'success' : negative ? 'danger' : 'neutral'}
                    label={positive ? 'مثبت' : negative ? 'منفی' : 'ثبت نشده'}
                    disabled={!decision || !row.decisionDetailsVisible}
                    title={!decision ? 'تصمیم ثبت نشده' : row.decisionDetailsVisible ? 'نمایش شرح و سابقه تصمیم' : 'جزئیات فقط برای نقش‌های مجاز قابل مشاهده است'}
                    onClick={() => setDecisionDetail({ ...decision, kind, history: row.decisionHistory?.[kind] || [], applicant: `${row.candidate.firstName} ${row.candidate.lastName}` })} />;
                },
              })),
              { id: 'next', header: 'اقدام بعدی / مسئول', cell: row => row.lifecycleSummary?.actionLabel || "—" },
              { id: 'updated', header: 'آخرین تغییر', cell: row => dateTimeFa(row.updatedAt) },
            ]}
            rowActionMode="menu"
            rowActions={row => [
              { label: 'بازکردن پرونده', href: buildHiringCaseHref(row.id, queueHref), onClick: rememberQueuePosition },
              ...(!row.archivedAt && canManageRecruitmentCases ? [{ label: 'ارسال مجدد دعوت', disabled: busy || row.stage === 'CLOSED', onClick: () => setInviteTarget(row) }] : []),
            ]}
            emptyState={<ErpEmptyState icon={FaSearch} title="پرونده‌ای مطابق فیلترها وجود ندارد" />}
          />
        </div>
        <div className="mt-3 flex items-center justify-between gap-3">
          <span className="text-xs text-[var(--sds-text-secondary)]">
            {meta.total.toLocaleString("fa-IR")} پرونده · صفحه{" "}
            {meta.page.toLocaleString("fa-IR")} از{" "}
            {meta.totalPages.toLocaleString("fa-IR")}
          </span>
          <div className="flex gap-2">
            <ErpPressable
              type="submit"
              className="rounded-lg border px-3 py-2 text-xs disabled:opacity-50"
              disabled={loading || meta.page <= 1}
              onClick={() => {
                const next = { ...filters, page: meta.page - 1 };
                commitContext(next);
              }}
            >
              صفحه قبل
            </ErpPressable>
            <ErpPressable
              type="submit"
              className="rounded-lg border px-3 py-2 text-xs disabled:opacity-50"
              disabled={loading || meta.page >= meta.totalPages}
              onClick={() => {
                const next = { ...filters, page: meta.page + 1 };
                commitContext(next);
              }}
            >
              صفحه بعد
            </ErpPressable>
          </div>
        </div>
      </ErpSection>
      <ErpSheet
        open={Boolean(decisionDetail)}
        onClose={() => setDecisionDetail(null)}
        title="شرح تصمیم پرونده"
        presentation="modal"
      >
        {decisionDetail && (
          <>
            <p className="text-sm text-[var(--sds-text-secondary)]">
              {decisionDetail.applicant} · نسخه {decisionDetail.version?.toLocaleString("fa-IR")}
            </p>
            <dl className="mt-4 space-y-3 text-sm">
              <div>
                <dt className="text-xs text-[var(--sds-text-secondary)]">
                  نتیجه
                </dt>
                <dd className="font-bold">
                  {decisionDetail.outcome === "POSITIVE" ? "تأیید" : "رد"}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-[var(--sds-text-secondary)]">
                  توضیح
                </dt>
                <dd>{decisionDetail.explanation || "بدون توضیح"}</dd>
              </div>
              {decisionDetail.changeReason && (
                <div>
                  <dt className="text-xs text-[var(--sds-text-secondary)]">
                    دلیل تغییر نسخه
                  </dt>
                  <dd>{decisionDetail.changeReason}</dd>
                </div>
              )}
              {decisionDetail.decidedAt && (
                <div>
                  <dt className="text-xs text-[var(--sds-text-secondary)]">
                    زمان ثبت
                  </dt>
                  <dd>{dateTimeFa(decisionDetail.decidedAt)}</dd>
                </div>
              )}
            </dl>
            {decisionDetail.history?.length > 1 && (
              <div className="mt-4 border-t border-[var(--sds-border-subtle)] pt-4">
                <b className="text-sm">سابقه نسخه‌ها</b>
                <div className="mt-2 max-h-52 space-y-2 overflow-y-auto">
                  {decisionDetail.history.map((item: any) => (
                    <div
                      key={`${item.kind}-${item.version}`}
                      className="rounded-lg bg-[var(--sds-surface-subtle)] p-3 text-xs dark:bg-[var(--sds-surface-raised)]"
                    >
                      <b>
                        نسخه {item.version.toLocaleString("fa-IR")} ·{" "}
                        {item.outcome === "POSITIVE" ? "تأیید" : "رد"}
                      </b>
                      <p className="mt-1">{item.explanation || "بدون توضیح"}</p>
                      {item.changeReason && (
                        <p className="mt-1 text-[var(--sds-text-secondary)]">
                          دلیل تغییر: {item.changeReason}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </ErpSheet>
      <ErpSheet
        open={Boolean(inviteTarget)}
        onClose={() => setInviteTarget(null)}
        title="ارسال دوباره دعوت‌نامه"
        presentation="modal"
        dismissible={!busy}
        footer={
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="انصراف" variant="ghost" disabled={busy} onClick={() => setInviteTarget(null)} />
            <ErpButton
              label="ارسال دعوت‌نامه جدید"
              tone="primary"
              disabled={busy}
              onClick={async () => {
                if (await invite(inviteTarget.id)) setInviteTarget(null);
              }}
            />
          </div>
        }
      >
        <ErpInlineState
          kind="stale"
          title={`کد ورود جدید برای ${inviteTarget?.candidate?.firstName || "متقاضی"} صادر می‌شود و کدهای قبلی دیگر مبنای ورود نخواهند بود.`}
        />
      </ErpSheet>
    </ErpPage>
  );
}
