import { describe, expect, it } from "vitest";
import { confirmPurchaseInput, estimatesAfterEdit, estimatesFromInput } from "../src/app/purchase-evidence";
import type { DecisionInput } from "../src/domain/calculation";

const draft: DecisionInput = {
  income: "8000",
  workHours: "160",
  fixedExpenses: "0",
  purchaseAmount: "3000",
  taxBasis: "after-tax",
  fixedCostCoverage: "",
  purchaseIncluded: "",
  valueExpectation: "",
  evidence: { income: "estimated", workHours: "estimated", fixedExpenses: "", purchaseAmount: "" },
};

describe("购买草稿的数字依据", () => {
  it("保留已有约数，整体切换估算开关后逐字段恢复", () => {
    const estimates = estimatesFromInput(draft);
    const estimated = confirmPurchaseInput(draft, estimates, true);
    expect(Object.values(estimated.evidence)).toEqual(["estimated", "estimated", "estimated", "estimated"]);
    const confirmed = confirmPurchaseInput(estimated, estimates, false);
    expect(confirmed.evidence).toEqual({
      income: "estimated",
      workHours: "estimated",
      fixedExpenses: "user-confirmed",
      purchaseAmount: "user-confirmed",
    });
  });

  it.each([
    ["income", "8000.00", "8000.01"],
    ["workHours", "160.000", "160.001"],
  ] as const)("仅更改 %s 的格式保留估算，实际改值或清空后须重新确认", (field, formatted, changed) => {
    const estimates = estimatesAfterEdit(estimatesFromInput(draft), field, formatted);
    expect(confirmPurchaseInput({ ...draft, [field]: formatted }, estimates, false).evidence[field]).toBe("estimated");

    for (const value of [changed, ""]) {
      const edited = estimatesAfterEdit(estimates, field, value);
      const restored = estimatesAfterEdit(edited, field, formatted);
      expect(confirmPurchaseInput({ ...draft, [field]: formatted }, restored, false).evidence[field]).toBe("user-confirmed");
    }
  });

  it("缺少数值时不因整体确认而产生依据", () => {
    const empty = { ...draft, purchaseAmount: "" };
    expect(confirmPurchaseInput(empty, estimatesFromInput(empty), true).evidence.purchaseAmount).toBe("");
  });
});
