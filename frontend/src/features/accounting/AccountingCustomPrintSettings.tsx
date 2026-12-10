'use client';
import React from 'react';
import { ErpCheckbox, ErpField, ErpSearchableSelect } from '@/components/erp';
export type SalesPdfVariant = 'original' | 'accounting' | 'production' | 'workshop' | 'custom';
export type CustomPrintPreset = 'accounting' | 'workshop' | 'detailed' | 'summarized';
export type CustomProductRowsMode = 'detailed' | 'summarized';
export type CustomPrintSettings = {
  preset: CustomPrintPreset;
  productRowsMode: CustomProductRowsMode;
  showCustomerSection: boolean;
  showProductsSection: boolean;
  showPrices: boolean;
  showExplanatoryRows: boolean;
  showDeliverySection: boolean;
  showPaymentSection: boolean;
  showTotals: boolean;
  showNotes: boolean;
  columns: {
    index: boolean;
    code: boolean;
    description: boolean;
    category: boolean;
    length: boolean;
    width: boolean;
    measurement: boolean;
    count: boolean;
    rate: boolean;
    total: boolean;
  };
};

export const salesPdfVariantLabels: Record<SalesPdfVariant, string> = {
  original: "چاپ نسخه اصلی",
  accounting: "چاپ حسابداری",
  production: "قرارداد فروش سنگ",
  workshop: "چاپ نمره کارگاه",
  custom: "چاپ سفارشی",
};

export const defaultCustomPrintSettings: CustomPrintSettings = {
  preset: "accounting",
  productRowsMode: "detailed",
  showCustomerSection: true,
  showProductsSection: true,
  showPrices: true,
  showExplanatoryRows: true,
  showDeliverySection: true,
  showPaymentSection: true,
  showTotals: true,
  showNotes: true,
  columns: {
    index: true,
    code: true,
    description: true,
    category: true,
    length: true,
    width: true,
    measurement: true,
    count: true,
    rate: true,
    total: true,
  },
};


export default function AccountingCustomPrintSettings({customPrintSettings,setCustomPrintSettings,applyCustomPreset}: {
 customPrintSettings: CustomPrintSettings; setCustomPrintSettings: React.Dispatch<React.SetStateAction<CustomPrintSettings>>;
 applyCustomPreset: (preset: CustomPrintPreset) => void;
}) { return (
            <div className="mt-4 space-y-4 rounded-xl border border-dashed border-[var(--sds-border-strong)] bg-[var(--sds-accent-surface)] p-4 dark:border-[var(--sds-border-strong)] dark:bg-[var(--sds-accent-surface)]">
              <div className="grid gap-3 md:grid-cols-2">
                <ErpField label="الگوی چاپ">
                  <ErpSearchableSelect
                    value={customPrintSettings.preset}
                    onChange={(event) =>
                      applyCustomPreset(event.target.value as CustomPrintPreset)
                    }
                  >
                    <option value="accounting">حسابداری</option>
                    <option value="workshop">کارگاه بدون قیمت</option>
                    <option value="detailed">جزئیات کامل</option>
                    <option value="summarized">
                      خلاصه گروه‌بندی‌شده افزونه‌ها
                    </option>
                  </ErpSearchableSelect>
                </ErpField>
                <ErpField label="نمایش محصولات">
                  <ErpSearchableSelect
                    value={customPrintSettings.productRowsMode}
                    onChange={(event) =>
                      setCustomPrintSettings((current) => ({
                        ...current,
                        productRowsMode: event.target
                          .value as CustomProductRowsMode,
                      }))
                    }
                  >
                    <option value="detailed">جزئیات کامل</option>
                    <option value="summarized">ردیف‌های خلاصه افزونه‌ها</option>
                  </ErpSearchableSelect>
                </ErpField>
              </div>

              <div>
                <p className="mb-2 text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                  بخش‌ها
                </p>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                  {[
                    ["showCustomerSection", "مشخصات مشتری"],
                    ["showProductsSection", "جدول محصولات"],
                    ["showPrices", "قیمت‌ها"],
                    ["showExplanatoryRows", "ردیف‌های توضیحی"],
                    ["showDeliverySection", "برنامه تحویل"],
                    ["showPaymentSection", "برنامه پرداخت"],
                    ["showTotals", "جمع‌ها و تخفیف"],
                    ["showNotes", "توضیحات"],
                  ].map(([key, label]) => (
                    <ErpCheckbox
                        key={key}
                        label={label}
                        checked={Boolean(
                          customPrintSettings[key as keyof CustomPrintSettings],
                        )}
                        onChange={(event) =>
                          setCustomPrintSettings((current) => ({
                            ...current,
                            [key]: event.target.checked,
                          }))
                        }
                      />
                  ))}
                </div>
              </div>

              <div>
                <p className="mb-2 text-sm font-semibold text-[var(--sds-text-primary)] dark:text-[var(--sds-text-primary)]">
                  ستون‌های جدول محصولات
                </p>
                <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
                  {[
                    ["index", "ردیف"],
                    ["code", "کد"],
                    ["description", "شرح"],
                    ["category", "دسته"],
                    ["length", "طول"],
                    ["width", "عرض"],
                    ["measurement", "متراژ/مقدار"],
                    ["count", "تعداد"],
                    ["rate", "نرخ"],
                    ["total", "مبلغ کل"],
                  ].map(([key, label]) => (
                    <ErpCheckbox
                        key={key}
                        label={label}
                        checked={
                          customPrintSettings.columns[
                            key as keyof CustomPrintSettings["columns"]
                          ]
                        }
                        onChange={(event) =>
                          setCustomPrintSettings((current) => ({
                            ...current,
                            columns: {
                              ...current.columns,
                              [key]: event.target.checked,
                            },
                          }))
                        }
                        disabled={
                          !customPrintSettings.showPrices &&
                          (key === "rate" || key === "total")
                        }
                      />
                  ))}
                </div>
              </div>
            </div>
); }
