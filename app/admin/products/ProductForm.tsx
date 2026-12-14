"use client";

import { InquiryButton, InquiryInput, InquiryTextarea } from "@/app/components/design";
import { useState } from "react";
import { PriceInput } from "@/app/components/PriceInput";

export type ProductFormValue = {
  rowNumber: string;
  name: string;
  description: string;
  listPrice: number | null;
  finalPrice: number | null;
  discountAvailability: string;
  lastDiscountPercent: number | null;
};

type ProductFormProps = {
  product?: ProductFormValue;
  defaultRowNumber?: string;
  action: (formData: FormData) => Promise<void>;
  error?: string;
};

const inputClass =
  "w-full disabled:opacity-60";

export function ProductForm({ product, defaultRowNumber, action, error }: ProductFormProps) {
  const initialDiscount =
    product?.discountAvailability === "دارد" ? "دارد" : "ندارد";
  const [discountAvailability, setDiscountAvailability] = useState(initialDiscount);
  const discountEnabled = discountAvailability === "دارد";

  return (
    <form action={action} className="inquiry-card grid gap-4 p-4">
      {error ? (
        <p className="inquiry-message inquiry-message-danger p-3 text-sm">
          {error}
        </p>
      ) : null}
      <div className="grid gap-4 sm:grid-cols-[12rem_1fr]">
        <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
          ردیف
          <InquiryInput
            name="rowNumber"
            required
            defaultValue={product?.rowNumber ?? defaultRowNumber ?? ""}
            className={inputClass}
          />
        </label>
        <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
          نام کالا
          <InquiryInput
            name="name"
            required
            defaultValue={product?.name}
            className={inputClass}
          />
        </label>
      </div>
      <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
        توضیحات
        <InquiryTextarea
          name="description"
          rows={5}
          defaultValue={product?.description}
          className="min-h-24 py-3 leading-7"
        />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
          قیمت اعلامی، تومان
          <PriceInput
            name="finalPrice"
            defaultValue={product?.finalPrice}
            className={inputClass}
          />
        </label>
        <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
          قیمت کف، تومان
          <PriceInput
            name="listPrice"
            defaultValue={product?.listPrice}
            className={inputClass}
          />
        </label>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <fieldset className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
          <legend>امکان تخفیف</legend>
          <input type="hidden" name="discountAvailability" value={discountAvailability} />
          <div className="grid grid-cols-2 gap-1">
            {(["ندارد", "دارد"] as const).map((option) => (
              <InquiryButton
                key={option}
                type="button"
                onClick={() => setDiscountAvailability(option)}
                variant="choice"
                aria-pressed={discountAvailability === option}
              >
                {option}
              </InquiryButton>
            ))}
          </div>
        </fieldset>
        <label className="grid gap-2 text-sm text-[var(--inquiry-text-secondary)]">
          اخرین درصد تخفیف
          <PriceInput
            name="lastDiscountPercent"
            defaultValue={discountEnabled ? product?.lastDiscountPercent : ""}
            className={inputClass}
            decimal
            disabled={!discountEnabled}
          />
        </label>
      </div>
      <InquiryButton variant="solid">
        ذخیره محصول
      </InquiryButton>
    </form>
  );
}
