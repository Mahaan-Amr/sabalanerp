import assert from "node:assert/strict";
import test from "node:test";
import { partnerAreaCalculation, partnerWizardQuantity } from "./partnerLoadingWizard";

test("converts line length and adjustments to square meters using the contract width", () => {
  const input = { mode: "linear" as const, quantity: "", khatRas: "۲٫۵", pieceCount: "۱۰", plus: "۱", minus: "۰٫۵" };
  assert.equal(partnerWizardQuantity(input, "0.15"), "3.825");
  assert.equal(partnerWizardQuantity(input), "25.5");
  assert.deepEqual(partnerAreaCalculation(input), { khatRas: "2.5", pieceCount: "10", plus: "1", minus: "0.5" });
  assert.equal(partnerWizardQuantity({ ...input, pieceCount: "1.5" }, "0.15"), null);
  assert.equal(partnerWizardQuantity({ ...input, mode: "direct", quantity: "۱۲٫۳۴" }, "0.15"), "12.34");
});
