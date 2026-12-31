import assert from "node:assert/strict";
import test from "node:test";
import { userFacingError } from "./userFacingError";

test("keeps a readable Persian backend message", () => {
  assert.equal(
    userFacingError(
      { response: { data: { error: "این عملیات در وضعیت فعلی مجاز نیست." } } },
      "خطا",
    ),
    "این عملیات در وضعیت فعلی مجاز نیست.",
  );
});

test("replaces English and technical backend messages with the local fallback", () => {
  assert.equal(
    userFacingError(new Error("Internal server error"), "عملیات انجام نشد."),
    "عملیات انجام نشد.",
  );
  assert.equal(
    userFacingError(
      { response: { data: { error: "وضعیت EXIT_RECORDED معتبر نیست." } } },
      "عملیات انجام نشد.",
    ),
    "عملیات انجام نشد.",
  );
});

test("keeps product and contract codes in a structured loading row conflict", () => {
  const error = "بارگیری L-20261230-0005 — قرارداد ABC-12، محصول سنگ CNC — مقدار درخواستی ۸ از ماندهٔ قابل بارگیری ۵ بیشتر است.";
  assert.equal(userFacingError({ response: { data: { code: "LOADING_ROW_CONFLICT", error } } }, "خطا"), error);
});
