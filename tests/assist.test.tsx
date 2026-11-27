import { describe, expect, it } from "vitest";

import {
  EMPTY_ASSIST_ESTIMATES,
  ambiguousMoneyTargetFields,
  advanceAssistQuestion,
  areNumericValuesEquivalent,
  applyAssistPatch,
  applyQuickAssistAnswer,
  assistEstimatesFromInput,
  assistContextFor,
  finalizeAssistInput,
  nextAssistQuestion,
  parseAssistResponse,
  restoreAssistMoneyFields,
  type AssistField,
  type AssistFields,
  type AssistQuestionState,
} from "../src/app/assist-flow";
import type { DecisionInput } from "../src/domain/calculation";

const blankInput: DecisionInput = {
  income: "",
  workHours: "",
  workTime: { mode: "unselected" },
  fixedExpenses: "",
  purchaseAmount: "",
  taxBasis: "",
  fixedCostCoverage: "",
  purchaseIncluded: "",
  valueExpectation: "",
  evidence: { income: "", workHours: "", fixedExpenses: "", purchaseAmount: "" },
};

function answer(value: string | null, span: string | null, status: AssistField["status"]): AssistField {
  return { value, span, status };
}

describe("conversation assist flow", () => {
  it("validates the closed response shape and requires current-turn source spans", () => {
    const body = {
      fields: {
        income: answer("8000", "到手八千", "present"),
        taxBasis: answer("after-tax", "到手", "present"),
        purchaseAmount: answer("3000", "三千元", "present"),
      },
    };
    expect(parseAssistResponse(body, "税后到手八千，想买三千元的相机。")).toEqual(body);
    expect(parseAssistResponse({ ...body, extra: true }, "税后到手八千，想买三千元的相机。")).toBeNull();
    expect(parseAssistResponse({ fields: { ...body.fields, invented: answer("1", "到手", "present") } }, "到手")).toBeNull();
    expect(parseAssistResponse({ fields: { income: { ...body.fields.income, privateReason: "x" } } }, "到手八千")).toBeNull();
    expect(parseAssistResponse({ fields: { income: answer("8000", "原话里没有", "present") } }, "八千")).toBeNull();
    expect(parseAssistResponse({ fields: { income: answer("8000", "八千", "ambiguous") } }, "八千")).toBeNull();
  });

  it("applies a mixed response as one shared draft and keeps each estimate attached to its value", () => {
    const text = "大概到手八千，想买三千元相机，每周五天、每天九小时";
    const fields: AssistFields = {
      income: answer("8000", "大概到手八千", "estimated"),
      taxBasis: answer("after-tax", "到手", "present"),
      purchaseAmount: answer("3000", "三千元相机", "present"),
      workTimeMode: answer("custom", "每周五天、每天九小时", "present"),
      workDaysPerWeek: answer("5", "每周五天", "present"),
      workHoursPerDay: answer("9", "每天九小时", "estimated"),
    };
    expect(parseAssistResponse({ fields }, text)?.fields).toEqual(fields);
    const applied = applyAssistPatch(blankInput, EMPTY_ASSIST_ESTIMATES, fields);
    expect(applied.input).toMatchObject({
      income: "8000",
      taxBasis: "after-tax",
      purchaseAmount: "3000",
      workTime: { mode: "custom", daysPerWeek: "5", hoursPerDay: "9" },
      evidence: { income: "estimated", purchaseAmount: "" },
    });
    expect(applied.estimatedValues).toMatchObject({ income: "8000", purchaseAmount: null });
  });

  it("preserves missing fields but clears prior values that are ambiguous, unsupported, or unknown", () => {
    const existing: DecisionInput = {
      ...blankInput,
      income: "9000",
      workHours: "160",
      taxBasis: "after-tax",
      evidence: { ...blankInput.evidence, income: "user-confirmed", workHours: "estimated" },
    };
    const estimates = { ...EMPTY_ASSIST_ESTIMATES, workHours: "160" };
    const missing = applyAssistPatch(existing, estimates, { income: answer(null, null, "missing") });
    expect(missing.input).toBe(existing);
    expect(missing.estimatedValues.workHours).toBe("160");

    const unresolved = applyAssistPatch(existing, estimates, {
      income: answer(null, "那个数", "ambiguous"),
      workHours: answer(null, null, "unsupported"),
    });
    expect(unresolved.input.income).toBe("");
    expect(unresolved.input.workHours).toBe("");
    expect(unresolved.estimatedValues).toMatchObject({ income: null, workHours: null });
  });

  it("asks which existing money field an ambiguous correction targets and restores the unselected amount", () => {
    const existing: DecisionInput = {
      ...blankInput,
      income: "8000",
      purchaseAmount: "3000",
      taxBasis: "after-tax",
      evidence: { ...blankInput.evidence, income: "estimated", purchaseAmount: "estimated" },
    };
    const estimates = { ...EMPTY_ASSIST_ESTIMATES, income: "8000", purchaseAmount: "3000" };
    const fields: AssistFields = {
      income: answer(null, "那个改成两千", "ambiguous"),
      purchaseAmount: answer(null, "那个改成两千", "ambiguous"),
    };

    expect(ambiguousMoneyTargetFields(existing, fields)).toEqual(["income", "purchaseAmount"]);
    expect(ambiguousMoneyTargetFields({ ...existing, purchaseAmount: "" }, fields)).toEqual(["income"]);

    const unresolved = applyAssistPatch(existing, estimates, fields);
    expect(unresolved.input).toMatchObject({ income: "", purchaseAmount: "" });
    expect(unresolved.estimatedValues).toMatchObject({ income: null, purchaseAmount: null });

    const selectedIncome = restoreAssistMoneyFields(unresolved.input, unresolved.estimatedValues, existing, estimates, ["purchaseAmount"]);
    expect(selectedIncome.input).toMatchObject({
      income: "",
      purchaseAmount: "3000",
      evidence: { income: "", purchaseAmount: "estimated" },
    });
    expect(selectedIncome.estimatedValues).toMatchObject({ income: null, purchaseAmount: "3000" });

    const skipped = restoreAssistMoneyFields(unresolved.input, unresolved.estimatedValues, existing, estimates, [
      "income",
      "purchaseAmount",
    ]);
    expect(skipped.input).toMatchObject({ income: "8000", purchaseAmount: "3000" });
    expect(skipped.estimatedValues).toMatchObject({ income: "8000", purchaseAmount: "3000" });
  });

  it("does not infer a changed income's tax basis, but applies an explicit or unresolved basis response", () => {
    const existing: DecisionInput = { ...blankInput, income: "8000", taxBasis: "after-tax" };
    const correction = applyAssistPatch(existing, EMPTY_ASSIST_ESTIMATES, {
      income: answer("8500", "八千五", "present"),
      taxBasis: answer(null, null, "missing"),
    });
    expect(correction.input).toMatchObject({ income: "8500", taxBasis: "after-tax" });

    const changedBasis = applyAssistPatch(existing, EMPTY_ASSIST_ESTIMATES, {
      income: answer("8500", "税前八千五", "present"),
      taxBasis: answer("before-tax", "税前", "present"),
    });
    expect(changedBasis.input).toMatchObject({ income: "8500", taxBasis: "before-tax" });

    const unclearBasis = applyAssistPatch(existing, EMPTY_ASSIST_ESTIMATES, {
      income: answer("8500", "八千五", "present"),
      taxBasis: answer(null, "那个口径", "ambiguous"),
    });
    expect(unclearBasis.input.taxBasis).toBe("");
  });

  it("preserves a preset day count when editing daily hours switches to custom schedule", () => {
    const fiveDayInput: DecisionInput = { ...blankInput, workTime: { mode: "five-day" }, workHours: "173.333" };
    const changedToCustom = applyAssistPatch(fiveDayInput, EMPTY_ASSIST_ESTIMATES, {
      workTimeMode: answer("custom", "每天改九小时", "present"),
      workHoursPerDay: answer("9", "九小时", "present"),
    });
    expect(changedToCustom.input.workTime).toEqual({ mode: "custom", daysPerWeek: "5", hoursPerDay: "9" });

    const sameCustom = applyAssistPatch(changedToCustom.input, EMPTY_ASSIST_ESTIMATES, {
      workTimeMode: answer("custom", "继续按每周作息", "present"),
      workHoursPerDay: answer("10", "每天十小时", "present"),
    });
    expect(sameCustom.input.workTime).toEqual({ mode: "custom", daysPerWeek: "5", hoursPerDay: "10" });
  });

  it("keeps partial, unknown, and excluded answers as valid stopping points for optional questions", () => {
    const coreComplete: DecisionInput = {
      ...blankInput,
      income: "8000",
      purchaseAmount: "3000",
      taxBasis: "after-tax",
      workTime: { mode: "five-day" },
    };
    const state: AssistQuestionState = { skipped: new Set(), clarifications: {} };
    const partialCoverage = { ...coreComplete, fixedExpenses: "3000", fixedCostCoverage: "partial" as const };
    expect(nextAssistQuestion(partialCoverage, state, true)).toBeNull();
    expect(nextAssistQuestion({ ...coreComplete, fixedCostCoverage: "partial" }, state, true)).toBeNull();
    const unknownCoverage = { ...coreComplete, fixedExpenses: "3000", fixedCostCoverage: "unknown" as const };
    expect(nextAssistQuestion(unknownCoverage, state, true)).toBeNull();
    const excluded = {
      ...coreComplete,
      fixedExpenses: "3000",
      fixedCostCoverage: "complete" as const,
      purchaseIncluded: "excluded" as const,
    };
    expect(nextAssistQuestion(excluded, state, true)).toBeNull();
  });

  it("asks one necessary question and permits at most one repeat for clarification", () => {
    const state: AssistQuestionState = { skipped: new Set(), clarifications: {} };
    const first = advanceAssistQuestion(blankInput, state, false);
    expect(first.questionId).toBe("income");
    expect(first.state.clarifications.income).toBe(1);
    const clarification = advanceAssistQuestion(blankInput, first.state, false);
    expect(clarification.questionId).toBe("income");
    expect(clarification.state.clarifications.income).toBe(2);
    const afterLimit = advanceAssistQuestion(blankInput, clarification.state, false);
    expect(afterLimit.questionId).toBe("taxBasis");

    const ambiguousFreeText = advanceAssistQuestion(blankInput, state, false, new Set(["income"]));
    expect(ambiguousFreeText.questionId).toBe("income");
    expect(ambiguousFreeText.state.clarifications.income).toBe(2);
    expect(advanceAssistQuestion(blankInput, ambiguousFreeText.state, false).questionId).toBe("taxBasis");
  });

  it("does not send saved or resumed draft fields without current-session provenance", () => {
    expect(assistContextFor(blankInput, null, false, {})).toEqual({});
    const input = {
      ...blankInput,
      income: "8000",
      taxBasis: "after-tax" as const,
      purchaseAmount: "3000",
      fixedExpenses: "2000",
      fixedCostCoverage: "complete" as const,
      valueExpectation: "不发送的期待",
    };
    expect(assistContextFor(input, null, false, {})).toEqual({});
    expect(assistContextFor(input, null, true, {})).toEqual({});
    expect(assistContextFor(input, "taxBasis", true, {})).toEqual({});
    expect(assistContextFor(input, "purchaseIncluded", true, {})).toEqual({});

    const notes = {
      income: answer("8000", "每月八千", "present"),
      purchaseAmount: answer("3000", null, "present"),
    };
    expect(assistContextFor(input, null, false, notes)).toEqual({});
    expect(assistContextFor(input, "taxBasis", true, notes)).toEqual({ income: { value: "8000", span: "每月八千" } });
    expect(assistContextFor(input, "purchaseIncluded", true, notes)).toEqual({ purchaseAmount: { value: "3000", span: null } });
    expect(assistContextFor(input, null, true, notes)).toEqual({
      income: { value: "8000", span: "每月八千" },
      purchaseAmount: { value: "3000", span: null },
    });
    const changedInput = { ...input, income: "9000" };
    expect(assistContextFor(changedInput, null, true, notes)).not.toHaveProperty("income");
    expect(assistContextFor(changedInput, "taxBasis", true, notes)).toEqual({});
  });

  it("does not ask for or send saved calendar work-time details", () => {
    const calendarInput: DecisionInput = {
      ...blankInput,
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
    const state: AssistQuestionState = { skipped: new Set(), clarifications: {} };
    expect(nextAssistQuestion(calendarInput, state, false)).toBe("purchaseAmount");

    const completedInput = {
      ...calendarInput,
      purchaseAmount: "3000",
      fixedExpenses: "2000",
      fixedCostCoverage: "complete" as const,
    };
    const context = assistContextFor(completedInput, null, true, {});
    for (const field of ["workTimeMode", "workDaysPerWeek", "workHoursPerDay", "workHours"] as const) {
      expect(context).not.toHaveProperty(field);
    }
    expect(JSON.stringify(context)).not.toContain("Asia/Shanghai");
    expect(JSON.stringify(context)).not.toContain("2026-09-05");
    expect(JSON.stringify(context)).not.toContain("576000");
    expect(assistContextFor(completedInput, "purchaseAmount", true, {})).not.toHaveProperty("workDaysPerWeek");
  });

  it("uses local quick answers without promoting estimates and keeps per-field estimates after confirmation", () => {
    const current: DecisionInput = {
      ...blankInput,
      income: "8000",
      taxBasis: "after-tax",
      evidence: { ...blankInput.evidence, income: "estimated" },
    };
    const quick = applyQuickAssistAnswer(current, "fixedCostCoverage", "partial");
    expect(quick.fixedCostCoverage).toBe("partial");
    const values = { ...EMPTY_ASSIST_ESTIMATES, income: "8000", workHours: "160", fixedExpenses: "0" };
    const final = finalizeAssistInput({ ...current, workHours: "160", fixedExpenses: "0", purchaseAmount: "1000" }, values, false);
    expect(final.evidence).toMatchObject({
      income: "estimated",
      workHours: "estimated",
      fixedExpenses: "estimated",
      purchaseAmount: "user-confirmed",
    });
    expect(finalizeAssistInput(final, values, true).evidence.purchaseAmount).toBe("estimated");
  });

  it("keeps an estimate when a user only changes numeric formatting", () => {
    expect(areNumericValuesEquivalent("income", "8000", "8000.00")).toBe(true);
    expect(areNumericValuesEquivalent("workHours", "8", "8.000")).toBe(true);
    expect(areNumericValuesEquivalent("fixedExpenses", "3000", "3000.01")).toBe(false);
    const formatted = finalizeAssistInput({ ...blankInput, income: "8000.00" }, { ...EMPTY_ASSIST_ESTIMATES, income: "8000.00" }, false);
    expect(formatted.evidence.income).toBe("estimated");
  });

  it("restores initial estimates, preserves them through confirmation, and accepts a new exact value", () => {
    const initial: DecisionInput = {
      ...blankInput,
      income: "8000",
      workHours: "160",
      fixedExpenses: "2000",
      purchaseAmount: "3000",
      evidence: {
        income: "estimated",
        workHours: "estimated",
        fixedExpenses: "estimated",
        purchaseAmount: "estimated",
      },
    };
    const estimates = assistEstimatesFromInput(initial);
    expect(estimates).toEqual({ income: "8000", workHours: "160", fixedExpenses: "2000", purchaseAmount: "3000" });
    expect(finalizeAssistInput(initial, estimates, false).evidence).toEqual(initial.evidence);
    expect(finalizeAssistInput(initial, estimates, true).evidence).toEqual(initial.evidence);

    const formatted = { ...initial, purchaseAmount: "3000.00" };
    const formattedEstimates = { ...estimates, purchaseAmount: "3000.00" };
    expect(finalizeAssistInput(formatted, formattedEstimates, false).evidence.purchaseAmount).toBe("estimated");

    const edited: DecisionInput = { ...initial, purchaseAmount: "3200", evidence: { ...initial.evidence, purchaseAmount: "" } };
    const editedEstimates = { ...estimates, purchaseAmount: null };
    expect(finalizeAssistInput(edited, editedEstimates, false).evidence.purchaseAmount).toBe("user-confirmed");
    expect(finalizeAssistInput(edited, editedEstimates, false).evidence).toMatchObject({
      income: "estimated",
      workHours: "estimated",
      fixedExpenses: "estimated",
    });
  });
});
