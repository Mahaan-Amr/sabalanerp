"use client";

import React from "react";
import {
  FaCalculator,
  FaShoppingCart,
  FaChartPie,
  FaChevronDown,
  FaFileContract,
  FaHome,
  FaShieldAlt,
  FaThLarge,
  FaTruck,
  FaUserTie,
  FaUsers,
  FaWarehouse,
} from "react-icons/fa";
import { ErpBadge, ErpDropdownOptics, ErpInput, ErpPressable, ErpSelectionCard } from '@/components/erp';
import { useErpGlassDropdowns } from '@/components/erp/ErpPresentation';
import { dropdownSearchThreshold, normalizeDropdownSearch } from '@/components/erp/dropdownSearch';
import {
  useWorkspace,
  WORKSPACE_CONFIG,
  type WORKSPACES,
} from "@/contexts/WorkspaceContext";

const iconMap = {
  FaShoppingCart,
  FaFileContract,
  FaUsers,
  FaUserTie,
  FaCalculator,
  FaWarehouse,
  FaShieldAlt,
  FaChartPie,
  FaTruck,
};

interface WorkspaceSwitcherProps {
  className?: string;
  showLabel?: boolean;
  compact?: boolean;
  variant?: "dropdown" | "grid" | "sidebar";
  presentationWorkspace?: WORKSPACES;
  placement?: "default" | "footer";
  onSelect?: () => void;
}

const permissionPresentation = {
  view: { text: "مشاهده", tone: "info" as const },
  edit: { text: "ویرایش", tone: "success" as const },
  admin: { text: "مدیر", tone: "purple" as const },
};

export const WorkspaceSwitcher: React.FC<WorkspaceSwitcherProps> = ({
  className = "",
  showLabel = true,
  compact = false,
  variant = "dropdown",
  presentationWorkspace,
  placement = "default",
  onSelect,
}) => {
  const {
    currentWorkspace: routeWorkspace,
    accessibleWorkspaces,
    setCurrentWorkspace,
    getWorkspacePermission,
  } = useWorkspace();
  const currentWorkspace = presentationWorkspace ?? routeWorkspace;
  const [isOpen, setIsOpen] = React.useState(false);
  const [search, setSearch] = React.useState("");
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const inFooter = placement === "footer";

  React.useEffect(() => {
    if (!isOpen) { setSearch(""); return; }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setIsOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [isOpen]);

  const permissionBadge = (workspace: WORKSPACES) => {
    const permission = getWorkspacePermission(workspace);
    if (!permission) return null;
    const presentation = permissionPresentation[permission];
    return <ErpBadge tone={presentation.tone}>{presentation.text}</ErpBadge>;
  };

  const selectWorkspace = (workspace: WORKSPACES | null) => {
    setCurrentWorkspace(workspace);
    setIsOpen(false);
    triggerRef.current?.focus();
    onSelect?.();
  };

  const currentInfo = currentWorkspace
    ? WORKSPACE_CONFIG[currentWorkspace]
    : {
        namePersian: "داشبورد اصلی",
        description: "نمای کلی سیستم",
        icon: "FaHome",
      };
  const CurrentIcon = currentWorkspace
    ? iconMap[currentInfo.icon as keyof typeof iconMap] || FaFileContract
    : FaHome;

  const choices = [
    {
      id: null,
      namePersian: "داشبورد اصلی",
      description: "نمای کلی سیستم",
      icon: FaHome,
    },
    ...accessibleWorkspaces.map((workspace) => ({
      ...workspace,
      icon: iconMap[workspace.icon as keyof typeof iconMap] || FaFileContract,
    })),
  ];
  const glass = useErpGlassDropdowns();
  const searchable = accessibleWorkspaces.length >= dropdownSearchThreshold;
  const query = normalizeDropdownSearch(search);
  const visibleChoices = searchable && query
    ? choices.filter((workspace) => normalizeDropdownSearch(workspace.namePersian).includes(query))
    : choices;

  const choice = (
    workspace: (typeof choices)[number],
    layout: "card" | "row",
  ) => {
    const Icon = workspace.icon;
    const active = currentWorkspace === workspace.id;
    const Choice = layout === "card" ? ErpSelectionCard : ErpPressable;
    return (
      <Choice
        {...(layout === "card" ? { selected: active } : {})}
        key={workspace.id ?? "main"}
        type="button"
        aria-pressed={active}
        tone={active ? "primary" : "neutral"}
        variant={active ? "soft" : layout === "card" ? "outline" : "ghost"}
        onClick={() => selectWorkspace(workspace.id)}
        className={
          layout === "card"
            ? "inline-flex min-h-16 w-full flex-nowrap items-center justify-start p-4 text-right"
            : "inline-flex w-full flex-nowrap items-center justify-start gap-3 px-3 py-2 text-right"
        }
      >
        <>
          <span className="sds-tone-primary sds-tone-surface inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--sds-radius-control)]">
            <Icon className="h-5 w-5" aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1">
            <strong className="sds-text-primary block truncate text-sm">
              {workspace.namePersian}
            </strong>
            {!compact && (
              <span className="sds-text-muted mt-1 block truncate text-xs">
                {workspace.description}
              </span>
            )}
          </span>
          {workspace.id && permissionBadge(workspace.id)}
        </>
      </Choice>
    );
  };

  if (variant === "grid") {
    return (
      <div
        className={`grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 ${className}`}
      >
        {choices.map((workspace) => choice(workspace, "card"))}
      </div>
    );
  }

  if (variant === "sidebar") {
    return (
      <div className={`space-y-1 ${className}`}>
        {choices.map((workspace) => choice(workspace, "row"))}
      </div>
    );
  }

  return (
    <div className={`${inFooter ? "shrink-0" : "relative"} ${className}`}>
      <ErpPressable
        ref={triggerRef}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={isOpen}
        aria-label={inFooter ? "تغییر فضای کاری" : undefined}
        title={inFooter ? "تغییر فضای کاری" : undefined}
        onClick={() => setIsOpen((open) => !open)}
        className={inFooter ? "sds-dashboard-footer-action inline-flex h-12 w-12 items-center justify-center p-0" : `inline-flex w-full flex-nowrap items-center justify-between gap-3 ${compact ? "px-3 py-2 text-sm" : "px-4 py-3"}`}
      >
        {inFooter ? <FaThLarge className="h-5 w-5" aria-hidden="true" /> : <>
        <span className="flex min-w-0 items-center gap-3">
          <span className="sds-tone-primary sds-tone-surface inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-[var(--sds-radius-control)]">
            <CurrentIcon className="h-5 w-5" aria-hidden="true" />
          </span>
          {showLabel && (
            <span className="min-w-0 text-right">
              <strong className="sds-text-primary block truncate text-sm">
                {currentInfo.namePersian}
              </strong>
              {!compact && (
                <span className="sds-text-muted block truncate text-xs">
                  فضای کاری فعال
                </span>
              )}
            </span>
          )}
        </span>
        <FaChevronDown className="sds-dashboard-chevron h-4 w-4" aria-hidden="true" />
        </>}
      </ErpPressable>

      {isOpen && (
        <>
          <ErpPressable
            type="button"
            aria-label="بستن فهرست فضاهای کاری"
            data-workspace-switcher-backdrop
            tabIndex={inFooter ? -1 : undefined}
            onClick={() => { setIsOpen(false); triggerRef.current?.focus(); }}
            className="fixed inset-0 z-10 min-h-0 rounded-none bg-transparent p-0 hover:!bg-transparent"
          />
          <div
            data-erp-dropdown-material={glass ? 'glass' : undefined}
            className={`${glass ? 'enhanced-dropdown-portal rounded-[var(--sds-radius-card)] border' : 'sds-workspace-surface'} absolute z-20 space-y-1 overflow-y-auto p-2 ${inFooter ? "sds-dashboard-workspace-choices" : "inset-x-0 top-full mt-2 max-h-96"}`}
          >
            {glass && <ErpDropdownOptics />}
            {searchable && <ErpInput
              aria-label="جستجوی فضای کاری"
              placeholder="جستجو..."
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />}
            <div role="listbox" aria-label="فضای کاری" className="space-y-1">
              {visibleChoices.map((workspace) => choice(workspace, "row"))}
              {visibleChoices.length === 0 && <p className="p-2 text-sm sds-text-secondary">فضای کاری پیدا نشد</p>}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
