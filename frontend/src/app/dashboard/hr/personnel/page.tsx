"use client";
import AttendanceRestManager from "@/features/attendance-device/AttendanceRestManager";
import PersonnelIdentityPanel from "@/features/hr/PersonnelIdentityPanel";
import { ErpInlineState } from "@/components/erp";
import {
  ErpInput,
  ErpCheckbox,
  ErpField,
  ErpPressable,
  ErpSearchableSelect,
  ErpSheet,
  ErpTextarea,
  ErpListContent,
  ErpSegmentedControl,
} from "@/components/erp";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import moment from "moment-jalaali";
import { normalizeIdentifierDigits } from "@/lib/numberFormat";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  FaArchive,
  FaArrowRight,
  FaBriefcase,
  FaPause,
  FaPlay,
  FaPlus,
  FaSearch,
  FaStop,
  FaSync,
  FaTrash,
  FaUndo,
  FaUserPlus,
  FaUsers,
} from "react-icons/fa";
import HrPersianCalendar from "@/features/hr/HrPersianCalendar";
import WorkScheduleEditor, {
  workScheduleFromApi,
  workSchedulePayload,
  type WorkScheduleValue,
} from "@/components/WorkScheduleEditor";
import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpEmptyState,
  ErpLoading,
  ErpPage,
  ErpSection,
} from "@/components/erp";
import { hrAPI, hrAuthorizationAPI, personnelPerformanceAPI, usersAPI } from "@/lib/api";
import { FloatingPerformanceStone, PerformanceBadgeBanner, performanceStoneIndex } from '@/features/hr/performance-badge/FloatingPerformanceStone';
import { PERFORMANCE_BADGE_ROADMAP } from '@/features/hr/performance-badge/performanceBadgeModel';
import { PerformanceBadgeRoadmap } from '@/features/hr/performance-badge/PerformanceBadgeRoadmap';
import { PersonnelPerformanceHistory } from '@/features/hr/performance-badge/PersonnelPerformanceHistory';
import profileStyles from '@/features/hr/performance-badge/FloatingPerformanceStone.module.css';
import { PerformanceBadge } from '@/features/hr/performance-badge/PerformanceBadge';
import PermanentDeletionDialog from "@/features/hr/PermanentDeletionDialog";
import RetentionAction from "@/features/hr/RetentionActionSheet";
import {
  exceptionalPersonnelDraftKey,
  parsePersonnelListState,
  personnelScheduleDraftPrefix,
  personnelScheduleDraftKey,
  personnelListSearch,
  type PersonnelListState,
} from "@/features/hr/personnelListState";
import { type PersonnelHint, personnelHintAction, watchPersonnelCatchUp } from "@/features/hr/personnelCatchUp";
import { useSocket } from "@/hooks/useSocket";
import { useAuth } from "@/contexts/AuthContext";
import {
  apiError,
  assignmentTypeLabel,
  dateFa,
  dateTimeFa,
  employmentStatusLabel,
  fromIsoDate,
  toIsoDate,
} from "@/features/hr/hrUi";

const today = () => moment().format("jYYYY/jMM/jDD");
const blankPerson = () => ({
  firstName: "",
  lastName: "",
  nationalCode: "",
  employeeNumber: "",
  userId: "",
  status: "ACTIVE",
  effectiveFrom: today(),
  positionId: "",
  confirmDuplicate: false,
  sourceCategory: "",
  reason: "",
});
const blankAssignment = () => ({
  positionId: "",
  type: "SECONDARY",
  effectiveFrom: today(),
  effectiveTo: "",
  scheduleContributing: false,
});
const clearPersonnelScheduleDrafts = (userId: string) => {
  const prefix = personnelScheduleDraftPrefix(userId);
  for (let index = window.sessionStorage.length - 1; index >= 0; index -= 1) {
    const key = window.sessionStorage.key(index);
    if (key?.startsWith(prefix)) window.sessionStorage.removeItem(key);
  }
};

export default function HrPersonnelPage() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { socket, sessionReady } = useSocket();
  const { user } = useAuth();
  const currentUserId = user?.id || "";
  const listState = useMemo(
    () => parsePersonnelListState(new URLSearchParams(searchParams.toString())),
    [searchParams],
  );
  const {
    relationshipStatus,
    attention,
    organizationalUnitId,
    workplaceId,
    costCenterId,
    dependencyAt,
  } = listState;
  const replaceListState = useCallback(
    (patch: Partial<PersonnelListState>, options: { preserveScroll?: boolean } = {}) => {
      const nextState = { ...listState, ...patch };
      const resetsCollectionScroll = ([
        "view", "search", "page", "relationshipStatus", "attention",
        "organizationalUnitId", "workplaceId", "costCenterId", "dependencyAt",
      ] as const).some((key) => patch[key] !== undefined && nextState[key] !== listState[key]);
      const query = personnelListSearch(nextState);
      if (resetsCollectionScroll) {
        const scrollKey = `hr-personnel-scroll:${pathname}?${personnelListSearch({ ...nextState, focus: "", panel: "" })}`;
        if (options.preserveScroll) window.sessionStorage.setItem(scrollKey, String(window.scrollY));
        else window.sessionStorage.removeItem(scrollKey);
      }
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
      if (resetsCollectionScroll && !options.preserveScroll) window.requestAnimationFrame(() => window.scrollTo({ top: 0 }));
    },
    [listState, pathname, router],
  );
  const [rows, setRows] = useState<any[]>([]);
  const [unitTabs, setUnitTabs] = useState<Array<{ id: string; name: string }>>([]);
  const [foundation, setFoundation] = useState<any>({
    positions: [],
    availableUsers: [],
  });
  const [loading, setLoading] = useState(true);
  const [resultsLoading, setResultsLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [referenceIssue, setReferenceIssue] = useState("");
  const [success, setSuccess] = useState("");
  const [searchDraft, setSearchDraft] = useState(listState.search);
  const [form, setForm] = useState(blankPerson);
  const [assignmentRelationship, setAssignmentRelationship] = useState<
    string | null
  >(null);
  const [assignment, setAssignment] = useState(blankAssignment);
  const [evaluablePersonnelIds, setEvaluablePersonnelIds] = useState<string[]>([]);
  const [endDates, setEndDates] = useState<Record<string, string>>({});
  // Unknown authority disables actions without treating a failed read as revocation.
  const [resolvedPermissions, setActionPermissions] = useState<string[] | null>(null);
  const actionPermissions = resolvedPermissions ?? [];
  const [canEditPersonnel, setCanEditPersonnel] = useState(false);
  const [canLinkUserAccounts, setCanLinkUserAccounts] = useState(false);
  const [meta, setMeta] = useState({ page: 1, total: 0, totalPages: 1 });
  const [deletionTarget, setDeletionTarget] = useState<any>(null);
  const [retentionTarget, setRetentionTarget] = useState<any>(null);
  const [scheduleData, setScheduleData] = useState<any>(null);
  const [scheduleLoading, setScheduleLoading] = useState(false);
  const [scheduleDirty, setScheduleDirty] = useState(false);
  const [confirmDiscardSchedule, setConfirmDiscardSchedule] = useState(false);
  const [closeProfileAfterSchedule, setCloseProfileAfterSchedule] = useState(false);
  const [exceptionalOpenedHere, setExceptionalOpenedHere] = useState(false);
  const [confirmDiscardExceptional, setConfirmDiscardExceptional] = useState(false);
  const [originHref, setOriginHref] = useState("/dashboard/hr");
  const lastSuccessfulView = useRef(false);
  const referenceLoaded = useRef(false);
  const loadSequence = useRef(0);
  const scheduleSequence = useRef(0);
  const editingSchedule = useRef(false);
  const [hint, setHint] = useState<PersonnelHint>("idle");
  const restoredFocus = useRef<string | null>(null);
  const expanded = listState.focus || null;
  const archiveView = listState.view === "archived";
  const page = listState.page;
  const search = listState.search;
  const showExceptionalForm = listState.panel === "exceptional";
  const canCreateExceptionalPersonnel = actionPermissions.includes("ARCHIVE_RECRUITMENT_CASE");
  const permissionSignature = actionPermissions.join("|");
  const scheduleTarget = rows.find((person) => person.id === expanded) || null;

  const load = useCallback(async (mode: "full" | "check-access" = "full") => {
    const sequence = ++loadSequence.current;
    const needsReference = mode === "full" && !referenceLoaded.current;
    function disableActions(status?: number) {
      setActionPermissions(status === 403 || status === 404 ? [] : null);
      setEvaluablePersonnelIds([]);
      setCanEditPersonnel(false);
      setCanLinkUserAccounts(false);
    }
    function applyAccess(authority: any) {
      setActionPermissions(authority.actionPermissionCodes || []);
      const personnelAccess = (authority.effectiveAccess?.features || [])
        .find((feature: any) => feature.feature === "PERSONNEL");
      const userAdministrationAccess = (authority.effectiveAccess?.features || [])
        .find((feature: any) => feature.feature === "USER_ADMINISTRATION");
      setCanEditPersonnel(["edit", "admin"].includes(personnelAccess?.permission));
      const mayLinkUserAccounts = ["ADMIN", "MANAGER"].includes(user?.role || "")
        && userAdministrationAccess?.permission === "admin";
      setCanLinkUserAccounts(mayLinkUserAccounts);
      if (!mayLinkUserAccounts) setFoundation((current: any) => ({ ...current, availableUsers: [] }));
      return mayLinkUserAccounts;
    }
    try {
      if (needsReference) setLoading(true);
      setResultsLoading(true);
      if (mode === "check-access") {
        const authority = await hrAuthorizationAPI.getMe();
        if (sequence === loadSequence.current) {
          applyAccess(authority.data.data);
        }
        return;
      }
      setError("");
      setReferenceIssue("");
      const [peopleResult, referenceResult, authorityResult] = await Promise.allSettled([
        hrAPI.getPersonnel({
          ...(search ? { search } : {}),
          archived: archiveView,
          unitAssignmentScope: "current",
          ...(relationshipStatus ? { relationshipStatus } : {}),
          ...(attention ? { attention } : {}),
          ...(organizationalUnitId ? { organizationalUnitId } : {}),
          ...(workplaceId ? { workplaceId } : {}),
          ...(costCenterId ? { costCenterId } : {}),
          ...(dependencyAt ? { dependencyAt } : {}),
          page,
          ...(expanded ? { focus: expanded } : {}),
        }),
        needsReference ? hrAPI.getOperationalReference("personnel") : Promise.resolve(null),
        hrAuthorizationAPI.getMe(),
      ]);
      if (sequence !== loadSequence.current) return;
      if (peopleResult.status === "rejected") throw peopleResult.reason;
      const people = peopleResult.value;
      const nextMeta = people.data.meta || {
          page: 1,
          total: people.data.data.length,
          totalPages: 1,
      };
      setRows((current) => people.data.data.map((person: any) => ({
        ...person,
        performanceBadge: current.find((row: any) => row.id === person.id)?.performanceBadge,
      })));
      setMeta(nextMeta);
      setUnitTabs(nextMeta.organizationalUnits || []);
      if (referenceResult.status === "fulfilled" && referenceResult.value) {
        const reference = referenceResult.value;
        setFoundation((current: any) => ({ ...current, positions: reference.data.data.positions || [] }));
      } else if (needsReference) {
        setFoundation((current: any) => ({ ...current, positions: [] }));
        setReferenceIssue("اطلاعات جایگاه‌ها موقتاً در دسترس نیست؛ فهرست پرسنل همچنان قابل استفاده است.");
        referenceLoaded.current = false;
      }
      if (authorityResult.status === "fulfilled" && authorityResult.value) {
        const authority = authorityResult.value;
        const permissions = authority.data.data.actionPermissionCodes || [];
        const mayLinkUserAccounts = applyAccess(authority.data.data);
        if (permissions.includes('VIEW_PERFORMANCE_BADGE_LIST') && people.data.data.length) {
          try {
            const badgeResponse = await personnelPerformanceAPI.badges(people.data.data.map((person: any) => person.id));
            const badgeByPersonnel = new Map((badgeResponse.data.badges || []).map((item: any) => [item.personnelId, item.badge]));
            if (sequence === loadSequence.current) setRows(people.data.data.map((person: any) => ({ ...person, performanceBadge: badgeByPersonnel.get(person.id) || null })));
          } catch {
            if (sequence === loadSequence.current) setReferenceIssue("به‌روزرسانی نشان‌ها انجام نشد.");
          }
        } else if (!permissions.includes('VIEW_PERFORMANCE_BADGE_LIST')) {
          setRows(people.data.data.map((person: any) => ({ ...person, performanceBadge: null })));
        }
        if (permissions.includes('EVALUATE_ALL_PERSONNEL') || permissions.includes('EVALUATE_DIRECT_REPORTS')) {
          try {
            const workspaceResponse = await personnelPerformanceAPI.simpleWorkspace();
            if (sequence === loadSequence.current) setEvaluablePersonnelIds(workspaceResponse.data.evaluablePersonnelIds || []);
          } catch {
            if (sequence === loadSequence.current) setEvaluablePersonnelIds([]);
          }
        } else {
          setEvaluablePersonnelIds([]);
        }
        if (mayLinkUserAccounts) {
          try {
            const usersResponse = await usersAPI.getUsers(1, 500, { status: "active" });
            const availableUsers = (usersResponse.data.data || []).filter((candidate: any) => !candidate.personnel);
            if (sequence === loadSequence.current) setFoundation((current: any) => ({ ...current, availableUsers }));
          } catch {
            if (sequence === loadSequence.current) setFoundation((current: any) => ({ ...current, availableUsers: [] }));
          }
        }
      } else {
        disableActions(authorityResult.status === "rejected" ? authorityResult.reason?.response?.status : undefined);
        setRows(people.data.data.map((person: any) => ({ ...person, performanceBadge: null })));
      }
      if (
        needsReference
        && referenceResult.status === "fulfilled"
        && referenceResult.value
        && authorityResult.status === "fulfilled"
        && authorityResult.value
      ) {
        referenceLoaded.current = true;
      }
      lastSuccessfulView.current = true;
      if (nextMeta.page !== page || nextMeta.focus === "removed") {
        replaceListState({
          page: nextMeta.page,
          ...(nextMeta.focus === "removed" ? { focus: "", panel: "" } : {}),
        });
      }
    } catch (err) {
      if (sequence !== loadSequence.current) return;
      const status = Number((err as any)?.response?.status);
      if (status === 401 || status === 403) {
        setRows([]);
        setFoundation({ positions: [], availableUsers: [] });
        disableActions();
        scheduleSequence.current++;
        setScheduleLoading(false);
        setScheduleData(null);
        setScheduleDirty(false);
        setForm(blankPerson());
        // Session continuation restores owner-scoped drafts after reauthentication.
        if (status === 403 && currentUserId) {
          window.sessionStorage.removeItem(exceptionalPersonnelDraftKey(currentUserId));
          clearPersonnelScheduleDrafts(currentUserId);
        }
        lastSuccessfulView.current = false;
        referenceLoaded.current = false;
        if (status === 403) replaceListState({ focus: "", panel: "" });
      } else if (mode === "check-access") {
        disableActions(status);
      }
      setError(apiError(err));
    } finally {
      if (sequence !== loadSequence.current) return;
      setLoading(false);
      setResultsLoading(false);
    }
  }, [search, archiveView, page, relationshipStatus, attention, organizationalUnitId, workplaceId, costCenterId, dependencyAt, expanded, replaceListState, currentUserId, user?.role]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    let active = true;
    if (!listState.origin) {
      setOriginHref("/dashboard/hr");
      return () => { active = false; };
    }
    void hrAPI.resolvePersonnelOrigin(listState.origin)
      .then((response) => { if (active) setOriginHref(response.data.data.origin || "/dashboard/hr"); })
      .catch(() => { if (active) setOriginHref("/dashboard/hr"); });
    return () => { active = false; };
  }, [listState.origin]);
  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const nextSearch = searchDraft.trim();
      if (nextSearch !== listState.search) {
        replaceListState({ search: nextSearch, page: 1, focus: "", panel: "" });
      }
    }, 250);
    return () => window.clearTimeout(timeout);
  }, [listState.search, replaceListState, searchDraft]);
  useEffect(() => {
    setSearchDraft(listState.search);
  }, [listState.search]);
  useEffect(() => {
    if (!expanded) {
      restoredFocus.current = null;
      return;
    }
    if (loading || restoredFocus.current === expanded) return;
    const control = Array.from(document.querySelectorAll<HTMLElement>(`[data-personnel-id="${CSS.escape(expanded)}"] button`)).find(button => button.getClientRects().length > 0);
    if (!control) return;
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: "center" });
    restoredFocus.current = expanded;
  }, [expanded, loading, rows]);
  useEffect(() => {
    const key = `hr-personnel-scroll:${pathname}?${personnelListSearch({ ...listState, focus: "", panel: "" })}`;
    const restore = sessionStorage.getItem(key);
    if (restore && !expanded) window.requestAnimationFrame(() => window.scrollTo({ top: Number(restore) || 0 }));
    const remember = () => sessionStorage.setItem(key, String(window.scrollY));
    window.addEventListener("scroll", remember, { passive: true });
    return () => {
      remember();
      window.removeEventListener("scroll", remember);
    };
  }, [expanded, listState, pathname]);

  const loadSchedule = useCallback(async () => {
    const sequence = ++scheduleSequence.current;
    if (!expanded || listState.panel !== "schedule") {
      setScheduleLoading(false);
      setScheduleData(null);
      return;
    }
    try {
      setScheduleLoading(true);
      const response = await hrAPI.getPersonnelWorkSchedule(expanded);
      if (sequence !== scheduleSequence.current) return;
      // A newer server version remounts the editor. Keep edits started during the read.
      if (!editingSchedule.current || !response.data.data.workScheduleCapabilities?.canEdit) {
        setScheduleData(response.data.data);
      }
    } catch (err) {
      if (sequence !== scheduleSequence.current) return;
      const status = Number((err as any)?.response?.status);
      const revoked = status === 403 || status === 404;
      if (status === 401 || revoked || !editingSchedule.current) setScheduleData(null);
      if (status === 401 || revoked) setScheduleDirty(false);
      setError(apiError(err));
      if (revoked) {
        if (currentUserId) window.sessionStorage.removeItem(personnelScheduleDraftKey(currentUserId, expanded));
        replaceListState({ panel: "", focus: "" });
      }
    } finally {
      if (sequence === scheduleSequence.current) setScheduleLoading(false);
    }
  }, [currentUserId, expanded, listState.panel, replaceListState]);

  useEffect(() => {
    void loadSchedule();
  }, [permissionSignature, loadSchedule]);
  useEffect(() => {
    const refresh = () => setHint("pending");
    // Invalidation hints may have been missed while the transport was down.
    socket?.on("connect", refresh);
    socket?.on("hr.personnel.changed", refresh);
    if (socket?.connected) refresh();
    window.addEventListener("hr.personnel.changed", refresh);
    return () => {
      socket?.off("connect", refresh);
      socket?.off("hr.personnel.changed", refresh);
      window.removeEventListener("hr.personnel.changed", refresh);
    };
  }, [socket]);
  useEffect(() => {
    editingSchedule.current = scheduleDirty;
  }, [scheduleDirty]);

  const exceptionalDirty = JSON.stringify(form) !== JSON.stringify(blankPerson());
  const refreshing = resultsLoading || scheduleLoading || saving;
  const refreshPersonnel = useCallback(async () => {
    await Promise.all([load(), listState.panel === "schedule" && loadSchedule()]);
  }, [listState.panel, load, loadSchedule]);
  useEffect(() => {
    if (refreshing || !currentUserId) return;
    const action = personnelHintAction(hint, scheduleDirty || exceptionalDirty);
    if (action === "check-access") {
      setHint("deferred");
      void load("check-access");
      if (scheduleDirty) void loadSchedule();
    } else if (action === "reload") {
      setHint("idle");
      void refreshPersonnel();
    }
  }, [currentUserId, hint, refreshing, scheduleDirty, exceptionalDirty, load, loadSchedule, refreshPersonnel]);
  useEffect(() => {
    if (resolvedPermissions === null || !showExceptionalForm || canCreateExceptionalPersonnel) return;
    setForm(blankPerson());
    if (currentUserId) window.sessionStorage.removeItem(exceptionalPersonnelDraftKey(currentUserId));
    replaceListState({ panel: "" });
  }, [canCreateExceptionalPersonnel, currentUserId, replaceListState, resolvedPermissions, showExceptionalForm]);
  useEffect(() => {
    if (!showExceptionalForm || !canCreateExceptionalPersonnel) return;
    if (!currentUserId) return;
    const saved = window.sessionStorage.getItem(exceptionalPersonnelDraftKey(currentUserId));
    if (!saved) return;
    try { setForm({ ...blankPerson(), ...JSON.parse(saved) }); }
    catch { window.sessionStorage.removeItem(exceptionalPersonnelDraftKey(currentUserId)); }
  }, [canCreateExceptionalPersonnel, currentUserId, showExceptionalForm]);

  const run = async (
    action: () => Promise<any>,
    message: string,
    reset?: (response?: any) => void,
  ) => {
    try {
      setSaving(true);
      setError("");
      setSuccess("");
      const response = await action();
      reset?.(response);
      setSuccess(message);
      await load();
      if (listState.panel === "schedule") await loadSchedule();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  const changeArchiveState = async (person: any) => {
    setRetentionTarget(person);
  };

  const confirmRetentionAction = async ({
    reason,
    effectiveDate,
  }: {
    reason: string;
    effectiveDate?: string;
  }) => {
    if (!retentionTarget) return;
    if (retentionTarget.archivedAt) {
      await run(
        () => hrAPI.restorePersonnel(retentionTarget.id, reason),
        "پرسنل از بایگانی بازیابی شد.",
        () => setRetentionTarget(null),
      );
      return;
    }
    await run(
      () =>
        hrAPI.archivePersonnel(retentionTarget.id, {
          reason,
          effectiveDate: toIsoDate(effectiveDate || ""),
        }),
      "پرسنل بایگانی و دسترسی‌های مرتبط غیرفعال شد.",
      () => setRetentionTarget(null),
    );
  };

  const permanentlyDelete = async (person: any) => {
    try {
      setSaving(true);
      setError("");
      setSuccess("");
      const preview = (await hrAPI.getPersonnelDeletionPreview(person.id)).data
        .data;
      setDeletionTarget({ person, preview });
    } catch (err) {
      setError(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  const submitSearch = () => {
    const nextSearch = searchDraft.trim();
    if (nextSearch === search) void load();
    else replaceListState({ search: nextSearch, page: 1, focus: "", panel: "" });
  };

  const openExceptionalRegistration = () => {
    const query = personnelListSearch({ ...listState, panel: "exceptional" });
    setExceptionalOpenedHere(true);
    router.push(`${pathname}?${query}`, { scroll: false });
  };
  useEffect(() => {
    if (!sessionReady || !currentUserId || refreshing) return;
    if (scheduleDirty || exceptionalDirty) {
      if (resolvedPermissions === null) return watchPersonnelCatchUp(() => load("check-access"));
      return;
    }
    if (hint !== "idle") return;
    return watchPersonnelCatchUp(refreshPersonnel);
  }, [sessionReady, currentUserId, refreshing, hint, scheduleDirty, exceptionalDirty, resolvedPermissions, load, refreshPersonnel]);
  useEffect(() => {
    if (!exceptionalDirty) return;
    if (currentUserId) window.sessionStorage.setItem(exceptionalPersonnelDraftKey(currentUserId), JSON.stringify(form));
  }, [currentUserId, exceptionalDirty, form]);
  useEffect(() => {
    if (!saving && !exceptionalDirty && !scheduleDirty) return;
    const protectPendingWork = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", protectPendingWork);
    return () => window.removeEventListener("beforeunload", protectPendingWork);
  }, [exceptionalDirty, saving, scheduleDirty]);
  const closeExceptionalRegistration = () => {
    if (saving) return;
    if (exceptionalDirty) {
      setConfirmDiscardExceptional(true);
      return;
    }
    if (exceptionalOpenedHere) router.back();
    else replaceListState({ panel: "" });
  };
  const discardExceptionalRegistration = () => {
    setForm(blankPerson());
    if (currentUserId) window.sessionStorage.removeItem(exceptionalPersonnelDraftKey(currentUserId));
    setConfirmDiscardExceptional(false);
    if (exceptionalOpenedHere) router.back();
    else replaceListState({ panel: "" });
  };
  const openSchedule = (person: any) => {
    setScheduleDirty(false);
    replaceListState({ focus: person.id, panel: "schedule" });
  };
  const closeSchedule = (closeProfile = false) => {
    if (saving) return;
    setCloseProfileAfterSchedule(closeProfile);
    if (scheduleDirty) {
      setConfirmDiscardSchedule(true);
      return;
    }
    setScheduleData(null);
    replaceListState({ panel: "", ...(closeProfile ? { focus: "" } : {}) });
  };
  const discardSchedule = () => {
    if (currentUserId && expanded) window.sessionStorage.removeItem(personnelScheduleDraftKey(currentUserId, expanded));
    setScheduleDirty(false);
    setConfirmDiscardSchedule(false);
    setScheduleData(null);
    replaceListState({ panel: "", ...(closeProfileAfterSchedule ? { focus: "" } : {}) });
  };

  const confirmPermanentDeletion = async (payload: any) => {
    if (!deletionTarget) return;
    try {
      setSaving(true);
      setError("");
      setSuccess("");
      await hrAPI.permanentlyDeletePersonnel(deletionTarget.person.id, payload);
      setDeletionTarget(null);
      setSuccess("پرسنل و همه سوابق مرتبط به‌صورت دائمی حذف شد.");
      await load();
    } catch (err) {
      setError(apiError(err));
    } finally {
      setSaving(false);
    }
  };

  if (loading && !rows.length) return <ErpLoading />;
  if (!loading && error && !lastSuccessfulView.current) {
    return (
      <ErpPage appearance="glass"
        eyebrow="منابع انسانی · پرسنل"
        title="فهرست پرسنل"
        actions={[{ label: "بازگشت", href: originHref, icon: FaArrowRight, tone: "neutral" }]}
      >
        <ErpEmptyState
          icon={FaUsers}
          title="فهرست پرسنل در دسترس نیست"
          description={error}
          action={{ label: "تلاش دوباره", onClick: () => load() }}
        />
      </ErpPage>
    );
  }

  return (
    <ErpPage appearance="glass"
      eyebrow="منابع انسانی · پرسنل"
      title="پرسنل و روابط استخدامی"
      description="هویت فرد از دسترسی سامانه جداست؛ رابطه استخدامی و تخصیص جایگاه تاریخ خود را حفظ می‌کنند."
      metrics={[
        { label: archiveView ? "پرسنل بایگانی" : "پرسنل فهرست", value: meta.total.toLocaleString("fa-IR"), tone: archiveView ? "warning" : "primary" },
        { label: "جایگاه فعال", value: foundation.positions.filter((item: any) => item.isActive).length.toLocaleString("fa-IR"), tone: "neutral" },
      ]}
      actions={[
        { label: "استراحت پرسنل و تکمیل روزهای ناقص", href: "/dashboard/hr/personnel/attendance-rest", tone: "neutral" },
        {
          label: "بازگشت",
          href: originHref,
          icon: FaArrowRight,
          tone: "neutral",
        },
        ...(canCreateExceptionalPersonnel
          ? [{
              label: "ثبت استثنایی پرسنل",
              icon: FaUserPlus,
              onClick: openExceptionalRegistration,
              tone: "success" as const,
            }]
          : []),
        {
          label: archiveView ? "فهرست فعال" : "بایگانی پرسنل",
          icon: archiveView ? FaUndo : FaArchive,
          onClick: () => replaceListState({
            view: archiveView ? "active" : "archived",
            page: 1,
            focus: "",
            panel: "",
          }),
          tone: "neutral",
        },
        { label: "به‌روزرسانی", icon: FaSync, onClick: () => load(), tone: "neutral" },
      ]}
    >
      {error && <ErpInlineState kind="error" title={error} />}
      {referenceIssue && <ErpInlineState kind="stale" title={referenceIssue} />}
      {success && <ErpInlineState kind="success" title={success} />}

      {canCreateExceptionalPersonnel ? (
        <ErpSheet
          open={showExceptionalForm}
          onClose={closeExceptionalRegistration}
          dismissible={!saving}
          title="ثبت استثنایی پرسنل"
          size="wide"
          presentation="modal"
        >
          <p className="mb-4 text-sm text-[var(--sds-text-secondary)]">
            فقط برای مهاجرت داده، اصلاح سابقه یا انتقال سازمانی؛ جذب عادی باید از پرونده متقاضی انجام شود.
          </p>
          <ErpCard className="p-4 sm:p-5">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
              <ErpField label="نام" required>
                <ErpInput

                  value={form.firstName}
                  onChange={(e) =>
                    setForm({ ...form, firstName: e.target.value })
                  }
                />
              </ErpField>
              <ErpField label="نام خانوادگی" required>
                <ErpInput

                  value={form.lastName}
                  onChange={(e) =>
                    setForm({ ...form, lastName: e.target.value })
                  }
                />
              </ErpField>
              <ErpField label="کد ملی" hint="در ثبت اولیه می‌تواند خالی بماند.">
                <ErpInput

                  inputMode="numeric"
                  value={form.nationalCode}
                  onChange={(e) =>
                    setForm({ ...form, nationalCode: normalizeIdentifierDigits(e.target.value) })
                  }
                />
              </ErpField>
              <ErpField label="شماره پرسنلی">
                <ErpInput

                  value={form.employeeNumber}
                  onChange={(e) =>
                    setForm({ ...form, employeeNumber: normalizeIdentifierDigits(e.target.value) })
                  }
                />
              </ErpField>
              <ErpField label="وضعیت شروع" required>
                <ErpSearchableSelect aria-label="وضعیت شروع" searchable={false}
                  value={form.status}
                  onChange={(e) => setForm({ ...form, status: e.target.value })}
                >
                  <option value="ACTIVE">فعال</option>
                  <option value="PLANNED">برنامه‌ریزی‌شده</option>
                </ErpSearchableSelect>
              </ErpField>
              <ErpField label="تاریخ شروع" required>
                <HrPersianCalendar
                  value={form.effectiveFrom}
                  onChange={(effectiveFrom) =>
                    setForm({ ...form, effectiveFrom })
                  }
                />
              </ErpField>
              <ErpField label="جایگاه اصلی" required className={canLinkUserAccounts ? undefined : "md:col-span-2"}>
                <ErpSearchableSelect aria-label="جایگاه اصلی"

                  value={form.positionId}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      positionId: e.target.value,
                    })
                  }
                >
                  <option value="">انتخاب جایگاه</option>
                  {foundation.positions
                    .filter((item: any) => item.isActive && item.availableCapacity > 0)
                    .map((item: any) => (
                      <option key={item.id} value={item.id}>
                        {item.title} · {item.availableCapacity.toLocaleString("fa-IR")}{" "}
                        جای خالی
                      </option>
                    ))}
                </ErpSearchableSelect>
              </ErpField>
              {canLinkUserAccounts && <ErpField
                label="کاربر سامانه"
                hint="اختیاری؛ تنها برای دسترسی ERP."
              >
                <ErpSearchableSelect aria-label="کاربر سامانه"

                  value={form.userId}
                  onChange={(e) => setForm({ ...form, userId: e.target.value })}
                >
                  <option value="">بدون حساب کاربری</option>
                  {foundation.availableUsers.map((item: any) => (
                    <option key={item.id} value={item.id}>
                      {item.firstName} {item.lastName} · {item.username}
                    </option>
                  ))}
                </ErpSearchableSelect>
              </ErpField>}
              <ErpCheckbox
                  className="self-end rounded-xl border border-[var(--sds-border-default)] px-3 py-2.5 xl:col-span-2 dark:border-[var(--sds-border-strong)]"
                  label="نام‌های مشابه را بررسی کرده‌ام"
                  checked={form.confirmDuplicate}
                  onChange={(e) =>
                    setForm({ ...form, confirmDuplicate: e.target.checked })
                  }
              />
              <ErpField label="منبع ثبت استثنایی" required className="xl:col-span-2">
                <ErpSearchableSelect aria-label="منبع ثبت استثنایی" searchable={false}
                  value={form.sourceCategory}
                  onChange={(e) =>
                    setForm({ ...form, sourceCategory: e.target.value })
                  }
                >
                  <option value="">انتخاب منبع</option>
                  <option value="DATA_MIGRATION">مهاجرت داده</option>
                  <option value="HISTORICAL_CORRECTION">اصلاح سابقه</option>
                  <option value="ORGANIZATIONAL_TRANSFER">
                    انتقال سازمانی
                  </option>
                </ErpSearchableSelect>
              </ErpField>
              <div className="md:col-span-2 xl:col-span-4">
                <ErpField
                  label="دلیل ثبت استثنایی"
                  required
                  hint="این توضیح به‌صورت دائمی در رویداد ممیزی نگهداری می‌شود."
                >
                  <ErpTextarea

                    rows={2}
                    value={form.reason}
                    onChange={(e) =>
                      setForm({ ...form, reason: e.target.value })
                    }
                  />
                </ErpField>
              </div>
            </div>
            <div className="mt-4">
              <ErpButton
                label="ثبت استثنایی پرسنل"
                icon={FaUserPlus}
                disabled={
                  saving ||
                  !form.firstName.trim() ||
                  !form.lastName.trim() ||
                  !form.positionId ||
                  !form.effectiveFrom ||
                  !form.sourceCategory ||
                  form.reason.trim().length < 10
                }
                onClick={() =>
                  run(
                    () =>
                      hrAPI.createExceptionalPersonnel({
                        ...form,
                        userId: canLinkUserAccounts ? form.userId : "",
                        effectiveFrom: toIsoDate(form.effectiveFrom),
                      }),
                    "پرسنل استثنایی، رابطه استخدامی، تخصیص اصلی و رویداد ممیزی ثبت شد.",
                    (response) => {
                      setForm(blankPerson());
                      if (currentUserId) window.sessionStorage.removeItem(exceptionalPersonnelDraftKey(currentUserId));
                      setExceptionalOpenedHere(false);
                      replaceListState({
                        view: "active",
                        page: 1,
                        focus: response?.data?.data?.id || "",
                        panel: "",
                      });
                    },
                  )
                }
              />
            </div>
          </ErpCard>
        </ErpSheet>
      ) : (
        <ErpSection
          title="ایجاد پرسنل جدید"
          description="مسیر عادی ایجاد پرسنل از پرونده جذب و پس از تکمیل کنترل‌های استخدام انجام می‌شود."
        >
          <ErpCard className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-sm text-[var(--sds-text-secondary)]">
              برای نیروی جدید، ابتدا پرونده متقاضی را ایجاد و چرخه جذب را کامل
              کنید.
            </p>
            <Link
              className="rounded-xl bg-[var(--sds-success)] px-4 py-2 text-sm font-bold text-[var(--sds-text-inverse)]"
              href="/dashboard/hr/hiring"
            >
              رفتن به جذب و پرونده‌های متقاضیان
            </Link>
          </ErpCard>
        </ErpSection>
      )}

      {actionPermissions.includes('VIEW_PERFORMANCE_BADGE_LIST') && <ErpCard className="p-4"><PerformanceBadgeBanner /></ErpCard>}
      <div className="min-w-0" data-testid="personnel-list-toolbar">
        <div className="grid min-w-0 grid-cols-1 items-end gap-3 lg:grid-cols-[minmax(16rem,1fr)_minmax(0,max-content)]">
          <ErpField label="جست‌وجوی پرسنل" className="min-w-0">
            <ErpInput
              aria-label="جستجوی پرسنل"
              placeholder="نام پرسنل…"
              value={searchDraft}
              onChange={(event) => setSearchDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") submitSearch(); }}
            />
          </ErpField>
        <div className="min-w-0 max-w-full overflow-x-auto" aria-label="فیلتر واحدهای پرسنل" data-testid="personnel-unit-tabs">
          <div className="w-max min-w-full">
            <ErpSegmentedControl
              appearance="toolbar"
              value={organizationalUnitId}
              options={[
                { value: "", label: "همهٔ واحدها" },
                ...unitTabs.map((unit) => ({ value: unit.id, label: unit.name })),
                ...(organizationalUnitId && !unitTabs.some((unit) => unit.id === organizationalUnitId)
                  ? [{ value: organizationalUnitId, label: "واحد انتخاب‌شده (بدون پرسنل)" }] : []),
              ]}
              onChange={(unitId) => replaceListState({ organizationalUnitId: unitId, page: 1, focus: "", panel: "" }, { preserveScroll: true })}
            />
          </div>
        </div>
        </div>
        <div className="mt-2 min-h-5 text-xs text-[var(--sds-text-muted)]" role="status" aria-live="polite">
          {resultsLoading ? "در حال به‌روزرسانی نتایج…" : null}
        </div>
      </div>

      <ErpSection
        title={archiveView ? "بایگانی پرسنل" : "فهرست پرسنل"}
        description={`${meta.total.toLocaleString("fa-IR")} پرونده`}
      >
        {(relationshipStatus || attention) && (
          <ErpCard className="mb-4 flex flex-wrap items-center justify-between gap-3 p-3">
            <div className="flex items-center gap-2 text-sm font-semibold text-[var(--sds-text-primary)]">
              <span>فیلتر فعال:</span>
              <ErpBadge tone="info">
                {attention === "missing-primary"
                  ? "فاقد تخصیص اصلی"
                  : employmentStatusLabel[relationshipStatus] || relationshipStatus}
              </ErpBadge>
            </div>
            <ErpButton label="حذف فیلتر" href="/dashboard/hr/personnel" tone="neutral" variant="ghost" />
          </ErpCard>
        )}
        <ErpListContent
          rows={rows}
          rowKey={person => person.id}
          density="compact"
          focusedRowKey={expanded ?? undefined}
          columns={[
            { id: 'identity', header: 'نام و شمارهٔ پرسنلی', mobilePlacement: 'header', cell: person => (
              <div data-personnel-id={person.id}>
                <ErpPressable variant="ghost" aria-label={`مشاهده پروندهٔ ${person.firstName} ${person.lastName}`}
                  onClick={() => replaceListState({ focus: person.id, panel: '' })}>
                  {person.firstName} {person.lastName}
                </ErpPressable>
                <p className="sds-text-secondary text-xs">{person.employeeNumber || 'بدون شماره پرسنلی'}</p>
              </div>
            ) },
            { id: 'assignment', header: 'سمت و واحد', cell: person => {
              const primary = primaryAssignment(person);
              return primary ? `${primary.position.title} · ${primary.position.organizationalUnit.name}` : 'فاقد تخصیص اصلی جاری';
            } },
            { id: 'status', header: 'وضعیت', mobilePlacement: 'header', cell: person => {
              const relationship = person.hrEmploymentRelationships?.[0];
              return <ErpBadge tone={relationship?.status === 'ACTIVE' ? 'success' : relationship?.status === 'SUSPENDED' ? 'warning' : 'neutral'}>
                {person.archivedAt ? 'بایگانی‌شده' : relationship ? employmentStatusLabel[relationship.status] : 'فاقد رابطه استخدامی'}
              </ErpBadge>;
            } },
            { id: 'badge', header: 'نشان رشد', cell: person => person.performanceBadge ? <PerformanceBadge badge={person.performanceBadge} compact={false} /> : '—' },
          ]}
          emptyState={<ErpEmptyState icon={FaUsers} title="پرسنلی برای نمایش وجود ندارد" />}
        />
        {rows.map(person => (
            <PersonnelProfile
              key={person.id}
              person={person}
              open={expanded === person.id}
              onToggle={() => replaceListState({
                focus: expanded === person.id ? "" : person.id,
                panel: "",
              })}
              onOpenSchedule={() => openSchedule(person)}
              scheduleActive={expanded === person.id && listState.panel === "schedule"}
              scheduleDirty={scheduleDirty}
              onCloseSchedule={closeSchedule}
              canViewPerformance={actionPermissions.includes('VIEW_PERFORMANCE_EVALUATIONS')}
              scheduleContent={expanded === person.id ? <>        {scheduleLoading && !scheduleData ? <ErpLoading /> : null}
        {scheduleData && scheduleTarget ? (
          <PersonnelScheduleEditor
            key={`${scheduleData.workSchedules?.[0]?.id || "new-schedule"}-${scheduleData.workSchedules?.[0]?.updatedAt || "unsaved"}`}
            person={{ ...scheduleTarget, ...scheduleData }}
            saving={saving}
            run={run}
            onDirtyChange={setScheduleDirty}
            userId={currentUserId}
          />
        ) : null}
</> : null}
              saving={saving}
              foundation={foundation}
              assignment={assignment}
              setAssignment={setAssignment}
              assignmentRelationship={assignmentRelationship}
              setAssignmentRelationship={setAssignmentRelationship}
              canEvaluatePerformance={evaluablePersonnelIds.includes(person.id)}
              endDates={endDates}
              setEndDates={setEndDates}
              run={run}
              changeArchiveState={changeArchiveState}
              permanentlyDelete={permanentlyDelete}
              onIdentitySaved={() => load()}
              canEditPersonnel={canEditPersonnel}
              canAccessVehicleOperations={["ADMIN", "MANAGER"].includes(user?.role || "")}
              canCreatePerformanceConsequence={actionPermissions.includes('CREATE_PERFORMANCE_CONSEQUENCE_HANDOFF')}
            />
          ))}
        <div className="mt-4 flex items-center justify-between gap-3 text-xs text-[var(--sds-text-secondary)]">
          <span>
            صفحه {meta.page.toLocaleString("fa-IR")} از{" "}
            {meta.totalPages.toLocaleString("fa-IR")}
          </span>
          <div className="flex gap-2">
            <ErpPressable
              type="button"
              className="rounded-lg border px-3 py-2 disabled:opacity-50"
              disabled={loading || page <= 1}
              onClick={() => replaceListState({ page: page - 1, focus: "", panel: "" })}
            >
              صفحه قبل
            </ErpPressable>
            <ErpPressable
              type="button"
              className="rounded-lg border px-3 py-2 disabled:opacity-50"
              disabled={loading || page >= meta.totalPages}
              onClick={() => replaceListState({ page: page + 1, focus: "", panel: "" })}
            >
              صفحه بعد
            </ErpPressable>
          </div>
        </div>
      </ErpSection>
      <ErpSheet
        open={confirmDiscardExceptional}
        onClose={() => setConfirmDiscardExceptional(false)}
        title="کنار گذاشتن اطلاعات ثبت‌نشده؟"
        presentation="modal"
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="ادامه ویرایش" variant="ghost" onClick={() => setConfirmDiscardExceptional(false)} />
            <ErpButton label="کنار گذاشتن" tone="danger" onClick={discardExceptionalRegistration} />
          </div>
        )}
      >
        <p className="text-sm text-[var(--sds-text-secondary)]">اطلاعات واردشده ذخیره نشده است.</p>
      </ErpSheet>
      <ErpSheet
        open={confirmDiscardSchedule}
        onClose={() => setConfirmDiscardSchedule(false)}
        title="بستن برنامه کاری بدون ذخیره؟"
        presentation="modal"
        footer={(
          <div className="flex flex-wrap justify-end gap-2">
            <ErpButton label="ادامه ویرایش" variant="ghost" onClick={() => setConfirmDiscardSchedule(false)} />
            <ErpButton label="کنار گذاشتن" tone="danger" onClick={discardSchedule} />
          </div>
        )}
      >
        <p className="text-sm text-[var(--sds-text-secondary)]">تغییرهای ثبت‌نشده برنامه کاری از بین می‌رود.</p>
      </ErpSheet>
      {deletionTarget && (
        <PermanentDeletionDialog
          title="حذف دائمی شخص و همه سوابق مرتبط"
          preview={deletionTarget.preview}
          busy={saving}
          onClose={() => setDeletionTarget(null)}
          onConfirm={confirmPermanentDeletion}
        />
      )}
      {retentionTarget && (
        <RetentionAction
          title={
            retentionTarget.archivedAt
              ? "بازیابی پرسنل از بایگانی"
              : "بایگانی پرسنل"
          }
          targetName={`${retentionTarget.firstName} ${retentionTarget.lastName}`}
          busy={saving}
          confirmLabel={retentionTarget.archivedAt ? "بازیابی" : "بایگانی"}
          confirmTone={retentionTarget.archivedAt ? "success" : "warning"}
          effectiveDate={retentionTarget.archivedAt ? undefined : today()}
          onClose={() => setRetentionTarget(null)}
          onConfirm={confirmRetentionAction}
        />
      )}
    </ErpPage>
  );
}

function primaryAssignment(person: any) {
  return person.hrEmploymentRelationships?.[0]?.assignments?.find(
    (item: any) => item.type === "PRIMARY" && !item.effectiveTo,
  );
}

function PersonnelProfile(props: any) {
  const {
    person,
    open,
    onToggle,
    onOpenSchedule,
    saving,
    foundation,
    assignment,
    setAssignment,
    assignmentRelationship,
    setAssignmentRelationship,
    canEvaluatePerformance,
    endDates,
    setEndDates,
    run,
    changeArchiveState,
    permanentlyDelete,
    canEditPersonnel,
    canAccessVehicleOperations,
    canCreatePerformanceConsequence,
  } = props;
  const relationship = person.hrEmploymentRelationships?.[0];
  const primary = primaryAssignment(person);
  const [tab, setTab] = useState('overview');
  const [requestedTab, setRequestedTab] = useState('overview');
  useEffect(() => { if (!open) { setTab('overview'); setRequestedTab('overview'); } }, [open]);
  useEffect(() => { if (props.scheduleActive) setTab('schedule'); else if (tab === 'schedule') setTab(requestedTab); }, [props.scheduleActive, requestedTab, tab]);
  const selectTab = (next: string) => {
    if (saving) return;
    if (next === 'schedule') { if (!props.scheduleActive) onOpenSchedule(); return; }
    setRequestedTab(next);
    if (props.scheduleActive) { props.onCloseSchedule(); if (props.scheduleDirty) return; }
    setTab(next);
  };
  const name = `${person.firstName} ${person.lastName}`;
  const index = person.performanceBadge ? performanceStoneIndex(person.performanceBadge) : -1;
  return (
    <ErpSheet open={open} onClose={() => props.scheduleActive ? props.onCloseSchedule(true) : onToggle()} title="پروندهٔ پرسنل" presentation="modal" appearance="preview" size="wide" pending={saving}>
      <div className={`${profileStyles.modal} ${profileStyles.profile}`} dir="rtl">
        <div className={profileStyles.identity}><span className={`${profileStyles.avatar} rounded-full`}>{person.firstName?.[0]}</span><div><h2 className="text-xl font-black">{name}</h2><p className="mt-1 text-sm text-[var(--sds-text-secondary)]">{primary ? `${primary.position.title} · ${primary.position.organizationalUnit.name}` : 'فاقد تخصیص اصلی جاری'}</p><div className="mt-2 flex flex-wrap gap-2"><ErpBadge>{relationship ? employmentStatusLabel[relationship.status] : 'فاقد رابطه استخدامی'}</ErpBadge><ErpBadge>{person.employeeNumber || 'بدون شماره پرسنلی'}</ErpBadge>{person.user && <ErpBadge tone={person.user.isActive ? 'primary' : 'neutral'}>ERP: {person.user.username}</ErpBadge>}</div></div></div>
        <div className={profileStyles.heroBadge}>{person.performanceBadge && <ErpCard className={`${profileStyles.currentBadge} p-4`}><FloatingPerformanceStone index={index} current /><div><p className="text-xs text-[var(--sds-text-secondary)]">{index >= 0 ? 'نشان فعلی' : 'وضعیت عملکرد'}</p><p className="mt-1 text-xl font-black">{person.performanceBadge.labelFa} <bdi dir="ltr" className={`${profileStyles.roman} font-serif text-base`}>{index >= 0 ? PERFORMANCE_BADGE_ROADMAP[index].romanNumeral : ''}</bdi></p><p className="mt-1 text-xs">{person.performanceBadge.meaningFa}</p>{person.performanceBadge.officialResult === false && <ErpBadge>بدون نتیجه رسمی</ErpBadge>}</div></ErpCard>}</div>
        <div className={profileStyles.modalContent}>
          <ErpSegmentedControl appearance="toolbar" value={tab} onChange={selectTab} options={[{value:'overview',label:'نمای کلی'},{value:'employment',label:'روابط و مسئولیت‌ها'},{value:'performance',label:'عملکرد و سوابق'},...(!person.archivedAt ? [{value:'schedule',label:'برنامهٔ کاری'}] : [])]} />
          <div className="mt-5 space-y-5">
            {tab === 'overview' && <>{open && <PersonnelIdentityPanel personnelId={person.id} canEdit={canEditPersonnel && !person.archivedAt} onSaved={props.onIdentitySaved} />}<div className="grid grid-cols-2 gap-4 lg:grid-cols-4"><Info label="کد ملی" value={person.nationalCode || 'ثبت نشده'} /><Info label="شروع رابطه استخدامی" value={dateFa(relationship?.effectiveFrom)} /><Info label="شماره پرسنلی" value={person.employeeNumber || 'ثبت نشده'} /><Info label="حساب سامانه" value={person.user ? person.user.isActive ? 'فعال' : 'غیرفعال' : 'فاقد حساب'} /></div><PersonnelPerformanceHistory personnelId={person.id} allowed={props.canViewPerformance} summary />{person.performanceBadge && <PerformanceBadgeRoadmap badge={person.performanceBadge} />}
            <div className="flex flex-wrap gap-2">
              {canEvaluatePerformance && relationship?.status === 'ACTIVE' && <ErpButton label="ثبت ارزیابی" variant="soft" href={`/dashboard/hr/personnel/performance?personnelId=${encodeURIComponent(person.id)}`} />}
              {canCreatePerformanceConsequence && relationship && ['ACTIVE', 'SUSPENDED'].includes(relationship.status) && <ErpButton label="ارجاع پیامد عملکرد" variant="outline" href={`/dashboard/hr/personnel/performance/consequence/new?personnelId=${encodeURIComponent(person.id)}&relationshipId=${encodeURIComponent(relationship.id)}`} />}
              {relationship?.hiringApplication && <ErpButton label="مشاهده پروندهٔ جذب" variant="outline" href={`/dashboard/hr/hiring/${relationship.hiringApplication.id}`} />}
              {canAccessVehicleOperations && <ErpButton label="صلاحیت رانندگی" icon={FaUserPlus} variant="outline" href={`/dashboard/hr/personnel/${person.id}/driver-eligibility`} />}
            </div>
            {person.archivedAt && <p className="text-xs text-[var(--sds-text-secondary)]">بایگانی‌شده در {dateTimeFa(person.archivedAt)} توسط {person.archivedByDisplayName || 'کاربر نامشخص'} · دلیل: {person.archiveReason || 'ثبت نشده'}</p>}
            {!relationship?.hiringApplication && person.hrPersonnelAudits?.[0]?.eventType === 'DIRECT_HIRE_REGISTERED'
              && person.hrPersonnelAudits[0].payloadJson?.relationshipId === relationship?.id
              && <p className="text-xs font-bold sds-text-secondary">استخدام مستقیم همزمان با ایجاد حساب کاربری</p>}
            {!relationship?.hiringApplication && person.hrPersonnelAudits?.[0]?.eventType === 'EXCEPTIONAL_PERSONNEL_REGISTERED' && <p className="text-xs font-bold text-[var(--sds-warning)]">ثبت استثنایی · {person.hrPersonnelAudits[0].reason}</p>}
            </>}
            {tab === 'employment' && <>
        <div className="mt-4 border-t border-[var(--sds-border-default)] pt-4 dark:border-[var(--sds-border-strong)]">
          <div className="grid grid-cols-2 gap-3 text-sm md:grid-cols-4">
            <Info label="کد ملی" value={person.nationalCode || "ثبت نشده"} />
            <Info
              label="شروع رابطه"
              value={dateFa(relationship?.effectiveFrom)}
            />
            <Info
              label="وضعیت"
              value={
                relationship ? employmentStatusLabel[relationship.status] : "—"
              }
            />
            <Info
              label="تعداد تخصیص‌ها"
              value={(relationship?.assignments?.length || 0).toLocaleString(
                "fa-IR",
              )}
            />
          </div>
          <div className="mt-4">
            <ErpButton
              label="مشاهده برنامه کاری"
              variant="soft"
              tone="info"
              disabled={saving}
              onClick={onOpenSchedule}
            />
          </div>
          {relationship && canEditPersonnel && !person.archivedAt && (
            <>
              <div className="mt-4 flex flex-wrap gap-2">
                {relationship.status === "PLANNED" &&
                  !relationship.hiringApplication && (
                    <ErpButton
                      label="فعال‌سازی"
                      icon={FaPlay}
                      tone="success"
                      variant="soft"
                      onClick={() =>
                        run(
                          () =>
                            hrAPI.updateRelationshipStatus(relationship.id, {
                              status: "ACTIVE",
                            }),
                          "رابطه استخدامی فعال شد.",
                        )
                      }
                    />
                  )}
                {relationship.status === "PLANNED" &&
                  relationship.hiringApplication && (
                    <Link
                      className="rounded-xl bg-[var(--sds-success-surface)] px-3 py-2 text-sm font-bold text-[var(--sds-success)]"
                      href={`/dashboard/hr/hiring/${relationship.hiringApplication.id}`}
                    >
                      تکمیل پیش‌نیازها و فعال‌سازی در پرونده جذب
                    </Link>
                  )}
                {relationship.status === "ACTIVE" && (
                  <ErpButton
                    label="تعلیق"
                    icon={FaPause}
                    tone="warning"
                    variant="soft"
                    onClick={() =>
                      run(
                        () =>
                          hrAPI.updateRelationshipStatus(relationship.id, {
                            status: "SUSPENDED",
                          }),
                        "رابطه استخدامی معلق شد.",
                      )
                    }
                  />
                )}
                {relationship.status === "SUSPENDED" && (
                  <ErpButton
                    label="بازگشت به فعال"
                    icon={FaPlay}
                    tone="success"
                    variant="soft"
                    onClick={() =>
                      run(
                        () =>
                          hrAPI.updateRelationshipStatus(relationship.id, {
                            status: "ACTIVE",
                          }),
                        "رابطه استخدامی دوباره فعال شد.",
                      )
                    }
                  />
                )}
                <ErpButton
                  label="افزودن مسئولیت"
                  icon={FaPlus}
                  variant="soft"
                  onClick={() => {
                    setAssignmentRelationship(
                      assignmentRelationship === relationship.id
                        ? null
                        : relationship.id,
                    );
                    setAssignment(blankAssignment());
                  }}
                />
              </div>
              {assignmentRelationship === relationship.id && (
                <AssignmentForm
                  relationship={relationship}
                  saving={saving}
                  foundation={foundation}
                  assignment={assignment}
                  setAssignment={setAssignment}
                  run={run}
                  close={() => setAssignmentRelationship(null)}
                />
              )}
              <div className="mt-4 space-y-2">
                {relationship.assignments.map((item: any) => (
                  <AssignmentRow
                    key={item.id}
                    item={item}
                    endDate={endDates[item.id] || ""}
                    setEndDate={(value: string) =>
                      setEndDates({ ...endDates, [item.id]: value })
                    }
                    run={run}
                  />
                ))}
                {(relationship.assignmentWithdrawals || []).map((withdrawal: any) => (
                  <div key={withdrawal.id} className="rounded-xl border border-[var(--sds-border-default)] p-3 dark:border-[var(--sds-border-strong)]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold">{withdrawal.assignmentSnapshot?.position?.title || withdrawal.assignmentSnapshot?.position?.name || "تخصیص اصلاح‌شده"}</p>
                      <ErpBadge tone="neutral">{withdrawal.action === "CANCELLED" ? "لغوشده" : withdrawal.action === "VOIDED" ? "باطل‌شده" : "پایان‌یافته"}</ErpBadge>
                    </div>
                    <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">{dateFa(withdrawal.effectiveAt)} · {withdrawal.reason}</p>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>

            </>}
            {tab === 'employment' && (!canEditPersonnel || person.archivedAt) && relationship?.assignments?.map((item: any) => <ErpCard key={item.id} className="space-y-2 p-3"><p className="font-bold">{item.position?.title || 'مسئولیت'}</p><p className="text-sm text-[var(--sds-text-secondary)]">{assignmentTypeLabel[item.type]} · {dateFa(item.effectiveFrom)} تا {item.effectiveTo ? dateFa(item.effectiveTo) : 'اکنون'}</p></ErpCard>)}
            {tab === 'employment' && (person.hrEmploymentRelationships || []).slice(1).map((item: any) => <ErpCard key={item.id} className="space-y-2 p-3"><p className="font-bold">رابطهٔ استخدامی پیشین · {employmentStatusLabel[item.status]}</p><p className="text-sm">{dateFa(item.effectiveFrom)} تا {item.effectiveTo ? dateFa(item.effectiveTo) : '—'}</p>{(item.assignments || []).map((allocation: any) => <p key={allocation.id} className="text-sm text-[var(--sds-text-secondary)]">{allocation.position?.title || 'مسئولیت'} · {dateFa(allocation.effectiveFrom)} تا {allocation.effectiveTo ? dateFa(allocation.effectiveTo) : '—'}</p>)}</ErpCard>)}
            {tab === 'performance' && <>{person.performanceBadge && <PerformanceBadgeRoadmap badge={person.performanceBadge} />}<PersonnelPerformanceHistory personnelId={person.id} allowed={props.canViewPerformance} /></>}
            {tab === 'schedule' && props.scheduleContent}
          </div>
          {(person.retentionCapabilities?.canArchive || person.retentionCapabilities?.canRestore || person.retentionCapabilities?.canPermanentlyDelete) && <div className="mt-6 flex flex-wrap gap-2 border-t border-[var(--sds-border-default)] pt-4">
            {(person.retentionCapabilities?.canArchive || person.retentionCapabilities?.canRestore) && <ErpButton label={person.archivedAt ? 'بازیابی از بایگانی' : 'بایگانی'} icon={person.archivedAt ? FaUndo : FaArchive} tone="warning" variant="soft" disabled={saving} onClick={() => changeArchiveState(person)} />}
            {person.retentionCapabilities?.canPermanentlyDelete && <ErpButton label="حذف دائمی" icon={FaTrash} tone="danger" variant="ghost" disabled={saving} onClick={() => permanentlyDelete(person)} />}
          </div>}
        </div>
      </div>
    </ErpSheet>
  );
}

function PersonnelScheduleEditor({ person, saving, run, onDirtyChange, userId }: any) {
  const schedule = person.workSchedules?.[0];
  const canEdit = Boolean(person.workScheduleCapabilities?.canEdit);
  const initialValue = useMemo(() => workScheduleFromApi(schedule), [schedule]);
  const [value, setValue] = useState<WorkScheduleValue>(() =>
    initialValue,
  );
  const [draftReady, setDraftReady] = useState(false);

  useEffect(() => {
    if (!userId || !canEdit) {
      setDraftReady(true);
      return;
    }
    const saved = window.sessionStorage.getItem(personnelScheduleDraftKey(userId, person.id));
    if (saved) {
      try {
        const draft = JSON.parse(saved);
        if (draft.value) setValue(draft.value);
      } catch { window.sessionStorage.removeItem(personnelScheduleDraftKey(userId, person.id)); }
    }
    setDraftReady(true);
  }, [canEdit, person.id, userId]);

  const dirty = canEdit && JSON.stringify(value) !== JSON.stringify(initialValue);

  useEffect(() => {
    if (!draftReady || !dirty || !userId || !canEdit) return;
    window.sessionStorage.setItem(
      personnelScheduleDraftKey(userId, person.id),
      JSON.stringify({ value }),
    );
  }, [canEdit, dirty, draftReady, person.id, userId, value]);

  const saveSchedule = () => run(
    () => hrAPI.updatePersonnelWorkSchedule(person.id, workSchedulePayload(value)),
    "برنامه کاری ذخیره شد.",
    (response?: any) => {
      if (response?.data?.data) setValue(workScheduleFromApi(response.data.data));
      setDraftReady(false);
      if (userId) window.sessionStorage.removeItem(personnelScheduleDraftKey(userId, person.id));
      onDirtyChange?.(false);
    },
  );

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  if (!canEdit) {
    if (!schedule) {
      return (
        <ErpInlineState
          kind="empty"
          title={<><span className="block font-semibold">برنامه کاری ثبت نشده است</span><span className="mt-1 block text-xs font-normal">برای این شخص هنوز روز و ساعت کاری تعریف نشده است.</span></>}
        />
      );
    }
    return (
      <div className="mt-4 space-y-3">
        <ErpInlineState
          kind="permission"
          title={<><span className="block font-semibold">نمایش برنامه کاری</span><span className="mt-1 block text-xs font-normal">برای تغییر برنامه کاری، مجوز مدیریت برنامه کار پرسنل لازم است.</span></>}
        />
        <WorkScheduleEditor value={workScheduleFromApi(schedule)} onChange={() => undefined} readOnly />
        <AttendanceRestManager personnelId={person.id} />
      </div>
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {!schedule && (
        <ErpInlineState
          kind="empty"
          title={<><span className="block font-semibold">برنامه کاری ثبت نشده است</span><span className="mt-1 block text-xs font-normal">روزها و ساعت کاری را تعیین و ذخیره کنید.</span></>}
        />
      )}
      <WorkScheduleEditor value={value} onChange={setValue} />
      <AttendanceRestManager personnelId={person.id} />
      <div className="flex justify-end">
        <ErpButton
          label="ذخیره برنامه کاری"
          tone="success"
          disabled={saving || !dirty || !value.effectiveDate}
          onClick={saveSchedule}
        />
      </div>
    </div>
  );
}

function AssignmentForm({
  relationship,
  saving,
  foundation,
  assignment,
  setAssignment,
  run,
  close,
}: any) {
  const hasCurrentPrimary = relationship.assignments.some(
    (item: any) => item.type === "PRIMARY" && !item.effectiveTo,
  );
  const saveAssignment = () => {
    const payload = {
      ...assignment,
      effectiveFrom: toIsoDate(assignment.effectiveFrom),
      effectiveTo: assignment.effectiveTo
        ? toIsoDate(assignment.effectiveTo)
        : null,
    };
    if (assignment.type === "PRIMARY" && hasCurrentPrimary)
      return hrAPI.transferPrimaryAssignment(relationship.id, payload);
    return hrAPI.createAssignment(relationship.id, payload);
  };
  return (
    <ErpCard tone="primary" className="mt-4 p-4">
      <p className="mb-3 font-bold">تخصیص ثانویه یا سرپرستی موقت</p>
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
        <ErpField label="نوع" required>
          <ErpSearchableSelect aria-label="نوع" searchable={false}
            value={assignment.type}
            onChange={(e) =>
              setAssignment({ ...assignment, type: e.target.value })
            }
          >
            <option value="PRIMARY">
              {hasCurrentPrimary ? "انتقال/ارتقای جایگاه اصلی" : "تخصیص اصلی"}
            </option>
            <option value="SECONDARY">ثانویه (مصرف ظرفیت)</option>
            <option value="ACTING">سرپرستی موقت (بدون مصرف ظرفیت)</option>
          </ErpSearchableSelect>
        </ErpField>
        <ErpField label="جایگاه" required>
          <ErpSearchableSelect aria-label="جایگاه"

            value={assignment.positionId}
            onChange={(e) =>
              setAssignment({
                ...assignment,
                positionId: e.target.value,
              })
            }
          >
            <option value="">انتخاب جایگاه</option>
            {foundation.positions
              .filter(
                (item: any) =>
                  item.isActive &&
                  (assignment.type === "ACTING" || item.availableCapacity > 0),
              )
              .map((item: any) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
          </ErpSearchableSelect>
        </ErpField>
        <ErpField label="شروع" required>
          <HrPersianCalendar
            value={assignment.effectiveFrom}
            onChange={(effectiveFrom) =>
              setAssignment({ ...assignment, effectiveFrom })
            }
          />
        </ErpField>
        <ErpField label="پایان">
          <HrPersianCalendar
            value={assignment.effectiveTo}
            onChange={(effectiveTo) =>
              setAssignment({ ...assignment, effectiveTo })
            }
          />
        </ErpField>
        <label className="flex items-center gap-2 self-end rounded-xl border border-[var(--sds-border-default)] px-3 py-2.5 text-sm dark:border-[var(--sds-border-strong)]">
          <ErpInput
            type="checkbox"
            checked={assignment.scheduleContributing}
            onChange={(e) =>
              setAssignment({
                ...assignment,
                scheduleContributing: e.target.checked,
              })
            }
          />
          ساعات آن جزو برنامه مورد انتظار باشد
        </label>
      </div>
      <div className="mt-3">
        <ErpButton
          label={
            assignment.type === "PRIMARY" && hasCurrentPrimary
              ? "ثبت انتقال/ارتقا"
              : "ثبت تخصیص"
          }
          icon={FaBriefcase}
          disabled={
            saving ||
            !assignment.positionId ||
            !assignment.effectiveFrom
          }
          onClick={() =>
            run(
              saveAssignment,
              assignment.type === "PRIMARY" && hasCurrentPrimary
                ? "تخصیص اصلی پیشین بسته و تخصیص جدید ثبت شد."
                : "تخصیص تاریخ‌دار ثبت شد.",
              close,
            )
          }
        />
      </div>
    </ErpCard>
  );
}

function AssignmentRow({ item, endDate, setEndDate, run }: any) {
  const [withdrawalReason, setWithdrawalReason] = useState("");
  const isFuture = new Date(item.effectiveFrom).getTime() > Date.now();
  const isOpen = !item.effectiveTo;
  const positionTitle = item.position?.title || item.positionSnapshot?.title || item.positionSnapshot?.name || "جایگاه حذف‌شده";
  return (
    <div className="rounded-xl border border-[var(--sds-border-default)] p-3 dark:border-[var(--sds-border-strong)]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-semibold">
            {positionTitle}{" "}
            <ErpBadge
              tone={
                item.type === "PRIMARY"
                  ? "primary"
                  : item.type === "ACTING"
                    ? "warning"
                    : "info"
              }
            >
              {assignmentTypeLabel[item.type]}
            </ErpBadge>
          </p>
          <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
            {dateFa(item.effectiveFrom)} تا {dateFa(item.effectiveTo)}
          </p>
        </div>
        {isOpen && (
          <div className="min-w-[280px] space-y-2">
            <ErpField label="دلیل پس‌گرفتن تخصیص" required>
              <ErpInput value={withdrawalReason} onChange={(event) => setWithdrawalReason(event.target.value)} placeholder="دلیل قابل ممیزی را وارد کنید" />
            </ErpField>
            {!isFuture && <HrPersianCalendar value={endDate} onChange={setEndDate} placeholder="تاریخ پایان" />}
            <div className="flex flex-wrap justify-end gap-2">
              {isFuture && <ErpButton label="لغو تخصیص آینده" icon={FaUndo} tone="danger" variant="ghost" disabled={!withdrawalReason.trim()} onClick={() => run(() => hrAPI.cancelAssignment(item.id, { reason: withdrawalReason }), "تخصیص آینده لغو شد.")} />}
              {!isFuture && <ErpButton label="پایان تخصیص" icon={FaStop} tone="danger" variant="ghost" disabled={!endDate || !withdrawalReason.trim()} onClick={() => run(() => hrAPI.endAssignment(item.id, { effectiveTo: toIsoDate(endDate), reason: withdrawalReason }), "تخصیص در تاریخ انتخاب‌شده پایان یافت.")} />}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl bg-[var(--sds-surface-subtle)] p-3 dark:bg-[var(--sds-surface-raised)]">
      <p className="text-xs text-[var(--sds-text-secondary)]">{label}</p>
      <p className="mt-1 font-semibold">{value}</p>
    </div>
  );
}
