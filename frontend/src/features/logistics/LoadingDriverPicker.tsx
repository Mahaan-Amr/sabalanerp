"use client";

import {
  ErpBadge,
  ErpButton,
  ErpCard,
  ErpEmptyState,
  ErpField,
  ErpInput,
  ErpLoading,
  ErpSelectionCard,
  CompactSwitch,
  ErpSection,
} from "@/components/erp";
import { dispatchCaseReference } from "@/features/dispatch-case/dispatchCasePresentation";
import { normalizeDigits } from "@/lib/numberFormat";
import { FaSearch, FaUsers } from "react-icons/fa";

export type LoadingDriverSummary = {
  id: string;
  firstName: string;
  lastName: string;
  vehiclePlate?: string;
  vehicleType: string;
};

export type LoadingDriver = LoadingDriverSummary & {
  source: string;
  queueStatus: string;
  canonicalQueueStatus: string;
  phone?: string;
  nationalCode?: string;
  enteredLoadingAreaAt?: string | null;
  reservedLoading?: { id: string; loadingNumber?: string } | null;
};

type PickerProps = {
  drivers: LoadingDriver[];
  selectedIds: string[];
  selectedDrivers: LoadingDriverSummary[];
  loadingId?: string;
  personalPickup: boolean;
  pending: boolean;
  failure: React.ReactNode;
  refreshing: boolean;
  hasSnapshot: boolean;
  driverSearch: string;
  onSearchChange: (value: string) => void;
  onRefresh: () => void;
  onTogglePersonal: () => void;
  onToggleDriver: (driver: LoadingDriver) => void;
};

const normalizeSearch = (value: string) =>
  normalizeDigits(value).trim().replace(/\s+/g, " ").toLowerCase();

export function LoadingDriverPicker({
  drivers,
  selectedIds,
  selectedDrivers,
  loadingId,
  personalPickup,
  pending,
  failure,
  refreshing,
  hasSnapshot,
  driverSearch,
  onSearchChange,
  onRefresh,
  onTogglePersonal,
  onToggleDriver,
}: PickerProps) {
  const search = normalizeSearch(driverSearch);
  const filteredDrivers = drivers.filter((driver) => {
    if (driver.source === "PERSONAL_PICKUP") return false;
    if (
      driver.queueStatus !== "ENTERED_LOADING_AREA" &&
      driver.queueStatus !== "RESERVED" &&
      !selectedIds.includes(driver.id)
    ) {
      return false;
    }
    return !search || [
      [driver.firstName, driver.lastName].filter(Boolean).join(" "),
      driver.phone,
      driver.nationalCode,
      driver.vehiclePlate,
      driver.vehicleType,
      driver.reservedLoading?.loadingNumber,
    ].some((value) => normalizeSearch(value || "").includes(search));
  });

  return (
    <ErpSection title="انتخاب راننده آماده بارگیری">
      <div className="mb-4 flex min-h-11 items-center gap-3">
        <span className="text-sm font-semibold">راننده شخصی</span>
        <CompactSwitch label="راننده شخصی" checked={personalPickup} disabled={pending}
          onChange={next => { if (next !== personalPickup) onTogglePersonal(); }} />
      </div>
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[minmax(0,1fr)_auto]">
        <ErpField label="جستجوی راننده">
          <ErpInput
            value={driverSearch}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="نام، موبایل، کد ملی، پلاک یا نوع خودرو"
          />
        </ErpField>
        {!failure && (
          <ErpButton
            label="به‌روزرسانی"
            icon={FaSearch}
            variant="soft"
            disabled={pending || refreshing}
            onClick={onRefresh}
          />
        )}
      </div>
      {failure && <div className="mt-4">{failure}</div>}
      {!hasSnapshot && !failure && <ErpLoading />}
      <div className="mt-4 grid grid-cols-1 gap-3 lg:grid-cols-2">
        {filteredDrivers.map((driver) => {
          const selected = selectedIds.includes(driver.id);
          const reservedForOther =
            driver.queueStatus === "RESERVED" &&
            driver.reservedLoading?.id !== loadingId &&
            !selected;
          return (
            <ErpSelectionCard
              key={driver.id}
              type="button"
              onClick={() => onToggleDriver(driver)}
              disabled={pending || reservedForOther || !!failure || (!personalPickup && selectedIds.length > 0 && !selected)}
              aria-pressed={selected} selected={selected}
              className="min-w-0 p-4 text-right"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                    {driver.firstName} {driver.lastName}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-[var(--sds-text-secondary)]">
                    {[
                      driver.vehiclePlate,
                      driver.vehicleType,
                      driver.phone,
                      driver.nationalCode,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                  {driver.enteredLoadingAreaAt && (
                    <p className="mt-1 text-xs text-[var(--sds-text-secondary)]">
                      ورود برای بارگیری:{" "}
                      {new Date(driver.enteredLoadingAreaAt).toLocaleString(
                        "fa-IR",
                      )}
                    </p>
                  )}
                </div>
                <ErpBadge
                  tone={
                    selected
                      ? "success"
                      : reservedForOther
                        ? "warning"
                        : "neutral"
                  }
                >
                  {selected
                    ? "انتخاب شده"
                    : reservedForOther
                      ? `رزرو شده برای ${driver.reservedLoading?.loadingNumber ? dispatchCaseReference(driver.reservedLoading.loadingNumber) : "بارگیری دیگر"}`
                      : failure ? "آمادگی نامشخص" : "آماده بارگیری"}
                </ErpBadge>
              </div>
            </ErpSelectionCard>
          );
        })}
        {hasSnapshot && !failure && filteredDrivers.length === 0 && (search || !personalPickup) && (
          <ErpEmptyState
            icon={FaUsers}
            title={search ? "راننده‌ای مطابق جستجو پیدا نشد" : "راننده آماده بارگیری وجود ندارد"}
            description={search ? undefined : "گارد باید از نوبت‌دهی روی «ورود برای بارگیری» کلیک کند."}
          />
        )}
      </div>
      {selectedDrivers.length > 0 && (
        <ErpCard className="mt-4 p-4" tone="info">
          <p className="mb-3 font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
            راننده انتخاب‌شده
          </p>
          <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
            {selectedDrivers.map((driver) => (
              <div
                key={driver.id}
                className="rounded-lg bg-[var(--sds-surface-subtle)] p-3 text-sm dark:bg-[var(--sds-surface-raised)]"
              >
                <span className="font-semibold">
                  {driver.firstName} {driver.lastName}
                </span>
                <span className="block text-xs text-[var(--sds-text-secondary)]">
                  {driver.vehiclePlate} · {driver.vehicleType}
                </span>
              </div>
            ))}
          </div>
        </ErpCard>
      )}
    </ErpSection>
  );
}
