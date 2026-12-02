import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import {
  App,
  inputErrorText,
  resultText,
  updateNumeric,
  updateWorkTimeMode,
  visibleResultsFor,
} from "../src/app/App";
import { confirmPurchaseInput } from "../src/app/purchase-evidence";
import { createExportJson } from "../src/domain/purchase-snapshot";
import { DECISION_OPTIONS } from "../src/domain/purchase-decision";
import { calculateDecision, type CalculationOutput, type DecisionInput } from "../src/domain/calculation";

const baseInput: DecisionInput = {
  income: "10000",
  workHours: "160",
  fixedExpenses: "3000",
  purchaseAmount: "1000",
  taxBasis: "after-tax",
  fixedCostCoverage: "complete",
  purchaseIncluded: "included",
  valueExpectation: "减少通勤时间",
  evidence: {
    income: "user-confirmed",
    workHours: "user-confirmed",
    fixedExpenses: "user-confirmed",
    purchaseAmount: "user-confirmed",
  },
};

type CalculationResult = CalculationOutput["results"][number];

function resultFor(output: CalculationOutput, id: CalculationResult["id"]): CalculationResult {
  const result = output.results.find((candidate) => candidate.id === id);
  if (!result) throw new Error(`missing result ${id}`);
  return result;
}

describe("App", () => {
  it("starts with the manual purchase form", () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain("这次购买要花多少工作时间？");
    expect(html).toContain("清空重填");
    expect(html).toContain("讨论这笔购买");
    expect(html).toContain('name="purchaseAmount"');
    expect(html).not.toContain('id="assist-text"');
    expect(html).not.toContain("发送并整理");
    expect(html).not.toContain("TypeSafe");
    expect(html).toContain("详细修改这次的比较条件");
    expect(html).toContain("这一页的计算留在本地，不调用模型");
    expect(html).toContain("DeepSeek");
    expect(html).toContain("清空重填不会删除已保存的收入资料");
    expect(html).not.toContain("Goal");
    expect(html).not.toContain("目标进度");
    expect(html).not.toContain("购买前算一算");
    expect(html).not.toContain("数字和状态说明");
    expect(html).not.toContain('class="result ');
    expect(html).not.toContain("下载这次记录");
  });

  it("prefills the shared purchase draft from the saved profile", () => {
    const profileInput: DecisionInput = {
      ...baseInput,
      income: "8000",
      taxBasis: "after-tax",
      workTime: {
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
        totalWorkSeconds: "576000",
        workDays: [1, 2, 3, 4, 5],
        periods: [
          { start: "09:00", end: "12:00", endDayOffset: 0 },
          { start: "13:00", end: "18:00", endDayOffset: 0 },
        ],
        exceptions: { "2026-09-05": "work" },
        scheduleSource: "default",
      },
    };
    const html = renderToStaticMarkup(
      <App initialInput={profileInput} comparisonMonth="2026-09" timeZone="Asia/Shanghai" onBack={() => undefined} />,
    );
    expect(html).toContain("沿用每月到手收入 8000 元 · 2026-09 作息估算 · Asia/Shanghai");
    expect(html).toContain("月收入和本月作息沿用已保存资料");
    expect(html).toContain("确认并查看结果");
    expect(html).toContain('name="purchaseAmount"');
    expect(html).not.toContain('id="assist-text"');
    expect(html).toContain("返回收入资料");
  });

  it("puts the work-time conclusion first and keeps income rate as a supplement", () => {
    const output = calculateDecision(baseInput);
    expect(visibleResultsFor(output, false).map((result) => result.id)).toEqual([
      "work-time-equivalent",
      "income-rate",
    ]);
    expect(resultText(resultFor(output, "work-time-equivalent"), output.inputErrors)).toBe(
      "按这些数字，这笔钱相当于你工作 16.00 小时的收入。",
    );
    expect(resultText(resultFor(output, "income-rate"), output.inputErrors)).toBe(
      "按你填的月收入和工作时间，每小时收入约为 62.50 元。",
    );
  });

  it("only exposes optional margin results after the optional section starts", () => {
    const output = calculateDecision({
      ...baseInput,
      fixedExpenses: "",
      fixedCostCoverage: "",
      purchaseIncluded: "",
      valueExpectation: "记录期待，但不参与计算",
    });
    expect(visibleResultsFor(output, false).map((result) => result.id)).toEqual([
      "work-time-equivalent",
      "income-rate",
    ]);
    expect(visibleResultsFor(output, true).map((result) => result.id)).toEqual([
      "work-time-equivalent",
      "income-rate",
      "available-margin",
      "purchase-after-margin",
    ]);
  });

  it.each([
    {
      fixedExpenses: "3000",
      available: "扣掉固定支出后，本月还剩 7000.00 元。",
      after: "如果把这笔购买算进本月，买完后还剩 6000.00 元。",
    },
    {
      fixedExpenses: "10000",
      available: "扣掉固定支出后，本月刚好没有余量。",
      after: "如果把这笔购买算进本月，买完后还差 1000.00 元。",
    },
    {
      fixedExpenses: "9000",
      available: "扣掉固定支出后，本月还剩 1000.00 元。",
      after: "如果把这笔购买算进本月，买完后本月刚好没有余量。",
    },
    {
      fixedExpenses: "11000",
      available: "扣掉固定支出后，本月还差 1000.00 元。",
      after: "如果把这笔购买算进本月，买完后还差 2000.00 元。",
    },
  ])("explains positive, zero, and negative monthly margin: $fixedExpenses", ({ fixedExpenses, available, after }) => {
    const input = { ...baseInput, fixedExpenses };
    const output = calculateDecision(input);
    expect(resultText(resultFor(output, "available-margin"), output.inputErrors)).toBe(available);
    expect(resultText(resultFor(output, "purchase-after-margin"), output.inputErrors)).toBe(after);
  });

  it("explains missing data and the tax-before limitation without blocking core results", () => {
    const missingIncome: DecisionInput = {
      ...baseInput,
      income: "",
      evidence: { ...baseInput.evidence, income: "" },
    };
    const missingOutput = calculateDecision(missingIncome);
    expect(inputErrorText("income", "missing-input")).toBe("填一下每月收入。");
    expect(resultText(resultFor(missingOutput, "income-rate"), missingOutput.inputErrors)).toBe(
      "还缺每月收入，所以现在算不了每小时收入。",
    );

    const missingFixed = calculateDecision({
      ...baseInput,
      fixedExpenses: "",
      fixedCostCoverage: "",
    });
    expect(resultText(resultFor(missingFixed, "available-margin"), missingFixed.inputErrors)).toBe(
      "还缺每月固定支出，所以现在算不了本月剩余金额。没有固定支出可以填 0。",
    );

    const beforeTax = calculateDecision({ ...baseInput, taxBasis: "before-tax" });
    expect(resultFor(beforeTax, "work-time-equivalent").availability).toBe("available");
    expect(resultText(resultFor(beforeTax, "available-margin"), beforeTax.inputErrors)).toBe(
      "你填的是税前收入，所以现在算不了本月剩余金额。请重新填入税后（到手）收入，并选择“税后（到手）”，再查看结果。",
    );
  });

  it("explains invalid numbers and unconfirmed fixed expenses with a recovery action", () => {
    const invalidPurchase = calculateDecision({ ...baseInput, purchaseAmount: "1,000" });
    expect(inputErrorText("purchaseAmount", "invalid-input")).toBe("只填数字，不要加逗号或“元”。");
    expect(resultText(resultFor(invalidPurchase, "work-time-equivalent"), invalidPurchase.inputErrors)).toBe(
      "先改正购买价格，才能计算买它要花多少工作时间。",
    );

    const unconfirmedFixed = calculateDecision({ ...baseInput, fixedCostCoverage: "" });
    expect(resultText(resultFor(unconfirmedFixed, "available-margin"), unconfirmedFixed.inputErrors)).toBe(
      "还需要确认固定支出已经填全，才能计算本月剩余金额。",
    );
  });

  it("keeps estimated inputs and future margin results explicitly distinct", () => {
    const output = calculateDecision({
      ...baseInput,
      evidence: { ...baseInput.evidence, income: "estimated" },
    });
    expect(resultFor(output, "income-rate")).toMatchObject({
      availability: "available",
      evidenceStatus: "estimated",
    });
    expect(resultFor(output, "work-time-equivalent").evidenceStatus).toBe("estimated");
    expect(resultFor(output, "purchase-after-margin")).toMatchObject({
      availability: "available",
      evidenceStatus: "forecast",
    });
    expect(resultText(resultFor(output, "purchase-after-margin"), output.inputErrors)).toContain("如果把这笔购买算进本月");
  });

  it("keeps the five decision codes while using natural action labels", () => {
    expect(DECISION_OPTIONS).toEqual([
      { code: "buy", label: "现在买" },
      { code: "wait", label: "再等等" },
      { code: "adjust-conditions", label: "换个条件再看" },
      { code: "do-not-buy", label: "这次不买" },
      { code: "undecided", label: "还没想好" },
    ]);
  });

  it("exports negative results with the existing JSON format and compatibility fields", () => {
    const input: DecisionInput = { ...baseInput, fixedExpenses: "11000" };
    const exported = JSON.parse(createExportJson(input, calculateDecision(input), {
      code: "wait", rationale: "再比较一个月", reviewCondition: "下月工资到账后",
    })) as Record<string, unknown>;
    expect(exported).toMatchObject({
      format: "zhiguan-purchase-decision@1",
      currency: "CNY",
      period: "month",
      inputs: {
        fixed_cost_coverage: "complete",
        purchase_included: "included",
        value_expectation: "减少通勤时间",
      },
      decision: { code: "wait", rationale: "再比较一个月", review_condition: "下月工资到账后" },
    });
    const results = exported.results as Array<Record<string, unknown>>;
    expect(results.find((result) => result.id === "available-margin")).toMatchObject({
      exact: { decimal: "-1000.00" },
      display: "-1000.00 元",
    });
    expect(results.find((result) => result.id === "purchase-after-margin")).toMatchObject({
      exact: { decimal: "-2000.00" },
      display: "-2000.00 元",
    });
    expect(results.find((result) => result.id === "purchase-impact")).toMatchObject({
      exact: { decimal: "-1000.00" },
      display: "-1000.00 元",
    });
    expect(exported.exported_at).toEqual(expect.any(String));
    expect(Object.keys(exported).sort()).toEqual([
      "currency", "decision", "exported_at", "format", "inputs", "period", "results",
    ]);
  });

  it("keeps schedule estimates when the user clears the approximate-input checkbox", () => {
    const scheduled = updateWorkTimeMode(baseInput, "five-day");
    const input = confirmPurchaseInput(confirmPurchaseInput(scheduled, {}, true), {}, false);
    const output = calculateDecision(input);
    expect(output.workTime.workHours).toBe("173.333");
    expect(resultFor(output, "work-time-equivalent").evidenceStatus).toBe("estimated");
    expect(resultFor(output, "available-margin").evidenceStatus).toBe("user-confirmed");
    expect(resultFor(output, "purchase-after-margin").evidenceStatus).toBe("forecast");
    expect(resultText(resultFor(output, "work-time-equivalent"), output.inputErrors, output.workTime.basis)).toBe(
      "按平时作息估算，这笔钱约相当于你工作 17.33 小时的收入。",
    );
    expect(resultText(resultFor(output, "income-rate"), output.inputErrors, output.workTime.basis)).toBe(
      "按平时作息估算，每小时收入约为 57.69 元。",
    );

    const exported = JSON.parse(createExportJson(input, output, { code: "wait", rationale: "", reviewCondition: "" }));
    expect(exported).toMatchObject({
      format: "zhiguan-purchase-decision@1",
      inputs: {
        work_hours: "173.333",
        evidence: { workHours: "estimated", income: "user-confirmed" },
        work_time_basis: {
          mode: "five-day",
          days_per_week: "5",
          hours_per_day: "8",
          conversion: { weeks_per_year: 52, months_per_year: 12, decimal_places: 3, rounding: "half-up" },
        },
      },
    });
    expect(exported.inputs.work_time_basis.conversion.assumptions).toHaveLength(2);
    expect(exported.results).toHaveLength(5);
  });

  it("uses this month's calendar plan for the default purchase result wording", () => {
    const output = calculateDecision({
      ...baseInput,
      workTime: {
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
        totalWorkSeconds: "576000",
        workDays: [1, 2, 3, 4, 5],
        periods: [
          { start: "09:00", end: "12:00", endDayOffset: 0 },
          { start: "13:00", end: "18:00", endDayOffset: 0 },
        ],
        exceptions: {},
        scheduleSource: "default",
      },
    });
    expect(output.workTime.basis.conversion).toBeNull();
    expect(resultText(resultFor(output, "work-time-equivalent"), output.inputErrors, output.workTime.basis)).toBe(
      "按本月计划作息估算，这笔钱约相当于你工作 16.00 小时的收入。",
    );
    expect(resultText(resultFor(output, "income-rate"), output.inputErrors, output.workTime.basis)).toBe(
      "按本月计划作息估算，每小时收入约为 62.50 元。",
    );
  });

  it("clears obsolete hours on mode changes and exports invalid custom input without a fallback", () => {
    let input = updateWorkTimeMode(baseInput, "custom");
    expect(input.workHours).toBe("");
    input = updateNumeric(updateNumeric(input, "workDaysPerWeek", "5.5"), "workHoursPerDay", "7.5");
    expect(calculateDecision(input).workTime.workHours).toBe("178.750");
    const cleared = calculateDecision(updateNumeric(input, "workDaysPerWeek", ""));
    expect(cleared.workTime.workHours).toBe("");
    expect(cleared.inputErrors.workDaysPerWeek).toBe("missing-input");
    expect(resultFor(cleared, "work-time-equivalent").availability).toBe("insufficient-data");
    input = updateNumeric(input, "workDaysPerWeek", "8");
    const output = calculateDecision(input);
    expect(output.inputErrors.workDaysPerWeek).toBe("out-of-range");
    expect(inputErrorText("workDaysPerWeek", "out-of-range")).toBe("每周上班天数不能超过 7 天。");
    expect(resultFor(output, "work-time-equivalent").availability).toBe("insufficient-data");
    expect(resultFor(output, "available-margin").display).toBe("7000.00 元");
    const exported = JSON.parse(createExportJson(input, output, { code: "", rationale: "", reviewCondition: "" }));
    expect(exported.inputs).toMatchObject({
      work_hours: "",
      work_time_basis: { mode: "custom", days_per_week: "8", hours_per_day: "7.5" },
    });

    const manual = updateWorkTimeMode(input, "monthly");
    expect(manual.workHours).toBe("");
    expect(calculateDecision(manual).workTime.basis.conversion).toBeNull();
    const filled = updateNumeric(manual, "workHours", "160");
    const filledOutput = calculateDecision(filled);
    expect(resultFor(filledOutput, "work-time-equivalent").display).toBe("16.00 小时");
    expect(resultFor(filledOutput, "work-time-equivalent").evidenceStatus).toBe("user-confirmed");
    const manualExport = JSON.parse(createExportJson(filled, filledOutput, { code: "", rationale: "", reviewCondition: "" }));
    expect(manualExport.inputs.work_time_basis).toMatchObject({ mode: "monthly", days_per_week: null, hours_per_day: null, conversion: null });

    const unselected = calculateDecision(updateWorkTimeMode(filled, "unselected"));
    expect(unselected.workTime.workHours).toBe("");
    expect(resultText(resultFor(unselected, "work-time-equivalent"), unselected.inputErrors, unselected.workTime.basis)).toBe(
      "还缺工作安排，所以现在算不了买它要花多少工作时间。",
    );
  });
});
