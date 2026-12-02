import { describe, expect, it } from "vitest";

import { calculateDecision, type CalendarWorkTimeInput, type DecisionInput } from "../src/domain/calculation";
import { calculateIncome, MAX_INCOME_EXCEPTIONS, MAX_INCOME_PERIODS } from "../src/domain/income";
import { PURCHASE_RULESET_VERSION } from "../src/domain/income";
import {
  createPurchaseSnapshot,
  isPurchaseSnapshotV2,
  PURCHASE_SNAPSHOT_FORMAT,
  serializePurchaseSnapshot,
} from "../src/domain/purchase-snapshot";

const baseInput: DecisionInput = {
  income: "8000",
  workHours: "160",
  fixedExpenses: "3000",
  purchaseAmount: "800",
  taxBasis: "after-tax",
  fixedCostCoverage: "complete",
  purchaseIncluded: "included",
  valueExpectation: "减少通勤时间",
  evidence: {
    income: "estimated",
    workHours: "user-confirmed",
    fixedExpenses: "user-confirmed",
    purchaseAmount: "user-confirmed",
  },
};

const decision = { code: "wait" as const, rationale: "再观察一周", reviewCondition: "周末复查" };
const context = { comparisonMonth: "2026-09", timeZone: "Asia/Shanghai" };

function calendarWorkTimeInput(schedule: Omit<CalendarWorkTimeInput, "totalWorkSeconds">): CalendarWorkTimeInput {
  const calculation = calculateIncome(
    {
      income: "8000",
      timeZone: schedule.timeZone,
      workDays: schedule.workDays,
      periods: schedule.periods,
      exceptions: schedule.exceptions,
      updatedAt: "2026-09-22T10:00:00.000Z",
      scheduleSource: schedule.scheduleSource,
    },
    new Date(`${schedule.comparisonMonth}-15T12:00:00.000Z`),
  );
  if (calculation.workTimeInput) return calculation.workTimeInput;
  if (calculation.reason?.code !== "no-working-time") throw new Error("invalid-calendar-fixture");
  return { ...schedule, totalWorkSeconds: "0" };
}

describe("purchase snapshot v2", () => {
  it("preserves the five calculation results, decision, basis, and evidence", () => {
    const output = calculateDecision(baseInput);
    const snapshot = createPurchaseSnapshot(baseInput, output, decision, context, new Date("2026-09-22T10:00:00.000Z"));

    expect(snapshot).toMatchObject({
      format: PURCHASE_SNAPSHOT_FORMAT,
      exported_at: "2026-09-22T10:00:00.000Z",
      comparison_month: "2026-09",
      time_zone: "Asia/Shanghai",
      ruleset_version: PURCHASE_RULESET_VERSION,
      inputs: {
        work_hours: "160",
        evidence: { income: "estimated", workHours: "user-confirmed" },
      },
      decision: { code: "wait", rationale: "再观察一周", review_condition: "周末复查" },
    });
    expect(snapshot.inputs.work_time_basis.mode).toBe("monthly");
    expect(snapshot.results).toHaveLength(5);
    expect(snapshot.results[0]).toMatchObject({
      id: "income-rate",
      exact: { numerator: "50", denominator: "1", decimal: "50.00" },
      evidence_status: "estimated",
    });
    expect(isPurchaseSnapshotV2(snapshot)).toBe(true);
    expect(JSON.parse(serializePurchaseSnapshot(snapshot))).toEqual(snapshot);
  });

  it("rejects altered result display text", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    const results = snapshot.results.map((result) => (result.id === "income-rate" ? { ...result, display: "900.00 元/小时" } : result));

    expect(isPurchaseSnapshotV2({ ...snapshot, results })).toBe(false);
  });

  it("rejects a self-consistent exact value unrelated to the saved inputs", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    const results = snapshot.results.map((result) =>
      result.id === "income-rate"
        ? { ...result, exact: { numerator: "900", denominator: "1", decimal: "900.00" }, display: "900.00 元/小时" }
        : result,
    );

    expect(isPurchaseSnapshotV2({ ...snapshot, results })).toBe(false);
  });

  it("rejects tampered result labels, formulas, and evidence", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    const original = snapshot.results[0]!;

    expect(isPurchaseSnapshotV2({ ...snapshot, results: [{ ...original, label: "已校验" }, ...snapshot.results.slice(1)] })).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, results: [{ ...original, formula: "收入 × 2" }, ...snapshot.results.slice(1)] })).toBe(
      false,
    );
    expect(
      isPurchaseSnapshotV2({ ...snapshot, results: [{ ...original, evidence_status: "user-confirmed" }, ...snapshot.results.slice(1)] }),
    ).toBe(false);
  });

  it("允许结果调换顺序，拒绝缺项、无效项或多余字段", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    expect(isPurchaseSnapshotV2({ ...snapshot, results: [...snapshot.results].reverse() })).toBe(true);
    for (const item of [null, {}, { ...snapshot.results[0], notes: "" }]) {
      expect(isPurchaseSnapshotV2({ ...snapshot, results: [item, ...snapshot.results.slice(1)] })).toBe(false);
    }
  });

  it("accepts semantically equal calculation objects with reordered keys", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    const first = snapshot.results[0]!;
    const reorderedBasis = Object.fromEntries(Object.entries(snapshot.inputs.work_time_basis).reverse());
    const reorderedExact = Object.fromEntries(Object.entries(first.exact!).reverse());
    const reorderedResult = Object.fromEntries(Object.entries({ ...first, exact: reorderedExact }).reverse());

    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: { ...snapshot.inputs, work_time_basis: reorderedBasis },
        results: [reorderedResult, ...snapshot.results.slice(1)],
      }),
    ).toBe(true);
    expect(isPurchaseSnapshotV2({ ...snapshot, results: [...snapshot.results].reverse() })).toBe(true);
  });

  it("keeps invalid inputs and insufficient results as an honest snapshot", () => {
    const input: DecisionInput = {
      ...baseInput,
      income: "not-a-number",
      purchaseAmount: "",
      evidence: { ...baseInput.evidence, income: "", purchaseAmount: "" },
    };
    const output = calculateDecision(input);
    const snapshot = createPurchaseSnapshot(input, output, { code: "", rationale: "", reviewCondition: "" }, context);

    expect(snapshot.inputs.income).toBe("not-a-number");
    expect(snapshot.inputs.purchase_amount).toBe("");
    expect(snapshot.results).toHaveLength(5);
    expect(snapshot.results.find((result) => result.id === "income-rate")).toMatchObject({
      availability: "insufficient-data",
      evidence_status: "insufficient-data",
      exact: null,
    });
    expect(snapshot.decision).toEqual({ code: null, rationale: null, review_condition: null });
    expect(isPurchaseSnapshotV2(snapshot)).toBe(true);
  });

  it("accepts missing or invalid purchase amounts when dependent results are insufficient", () => {
    for (const purchaseAmount of ["", "bad-money"]) {
      const input: DecisionInput = {
        ...baseInput,
        purchaseAmount,
        evidence: { ...baseInput.evidence, purchaseAmount: "" },
      };
      const snapshot = createPurchaseSnapshot(input, calculateDecision(input), decision, context);
      expect(snapshot.results.filter((result) => result.availability === "available").map((result) => result.id)).toEqual([
        "income-rate",
        "available-margin",
      ]);
      expect(isPurchaseSnapshotV2(snapshot)).toBe(true);
    }
  });

  it.each([
    ["income", "bad-money"],
    ["fixed_expenses", "1.234"],
    ["purchase_amount", "bad-money"],
  ] as const)("rejects an available result backed by invalid %s", (field, raw) => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    expect(isPurchaseSnapshotV2({ ...snapshot, inputs: { ...snapshot.inputs, [field]: raw } })).toBe(false);
  });

  it("rejects available work-time results with an unselected basis", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: {
          ...snapshot.inputs,
          work_time_basis: { mode: "unselected", days_per_week: null, hours_per_day: null, conversion: null },
        },
      }),
    ).toBe(false);
  });

  it("does not label planned work-time modes as calendar basis", () => {
    const input: DecisionInput = { ...baseInput, workTime: { mode: "five-day" } };
    const output = calculateDecision(input);
    const snapshot = createPurchaseSnapshot(input, output, decision, context);

    expect(snapshot.inputs.work_time_basis.mode).toBe("five-day");
    expect(snapshot.inputs.work_time_basis.conversion).not.toBeNull();
  });

  it.each([
    ["monthly", { mode: "monthly" }],
    ["five-day", { mode: "five-day" }],
    ["six-day", { mode: "six-day" }],
    ["custom", { mode: "custom", daysPerWeek: "4.5", hoursPerDay: "8" }],
    ["unselected", { mode: "unselected" }],
  ] as const)("retains supported %s work-time snapshots", (_mode, workTime) => {
    const input = { ...baseInput, workTime } as DecisionInput;
    const snapshot = createPurchaseSnapshot(input, calculateDecision(input), decision, context);

    expect(isPurchaseSnapshotV2(snapshot)).toBe(true);
  });

  it("retains a calendar basis only when its month, zone, and schedule structure agree", () => {
    const workTime = calendarWorkTimeInput({
      mode: "calendar",
      comparisonMonth: "2026-09",
      timeZone: "Asia/Shanghai",
      workDays: [1, 2, 3, 4, 5],
      periods: [
        { start: "09:00", end: "12:00", endDayOffset: 0 },
        { start: "13:00", end: "18:00", endDayOffset: 0 },
      ],
      exceptions: { "2026-09-30": "rest", "2026-10-01": "work" },
      scheduleSource: "default",
    });
    const input: DecisionInput = {
      ...baseInput,
      workHours: "",
      workTime,
    };
    const output = calculateDecision(input);
    const snapshot = createPurchaseSnapshot(input, output, decision, context);

    expect(snapshot.inputs.work_time_basis).toMatchObject({
      mode: "calendar",
      comparison_month: "2026-09",
      time_zone: "Asia/Shanghai",
      total_work_seconds: "604800",
    });
    expect(isPurchaseSnapshotV2(snapshot)).toBe(true);

    const forgedWorkTime = { ...workTime, totalWorkSeconds: "608400" };
    const forgedInput = { ...input, workTime: forgedWorkTime };
    const forgedSnapshot = createPurchaseSnapshot(forgedInput, calculateDecision(forgedInput), decision, context);
    expect(isPurchaseSnapshotV2(forgedSnapshot)).toBe(false);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: {
          ...snapshot.inputs,
          work_hours: "160",
          work_time_basis: { ...snapshot.inputs.work_time_basis, total_work_seconds: "0" },
        },
      }),
    ).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, comparison_month: "2026-10" })).toBe(false);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: { ...snapshot.inputs, work_time_basis: { ...snapshot.inputs.work_time_basis, leaked: "unknown" } },
      }),
    ).toBe(false);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: { ...snapshot.inputs, work_time_basis: { ...snapshot.inputs.work_time_basis, work_days: [1, 1] } },
      }),
    ).toBe(false);
  });

  it("preserves exception-only schedules and empty calendars with insufficient results", () => {
    const exceptionOnlyInput: DecisionInput = {
      ...baseInput,
      workHours: "",
      workTime: calendarWorkTimeInput({
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
        workDays: [],
        periods: [
          { start: "09:00", end: "12:00", endDayOffset: 0 },
          { start: "13:00", end: "18:00", endDayOffset: 0 },
        ],
        exceptions: { "2026-09-30": "work" },
        scheduleSource: "user-confirmed",
      }),
    };
    const exceptionOnlySnapshot = createPurchaseSnapshot(exceptionOnlyInput, calculateDecision(exceptionOnlyInput), decision, context);
    expect(exceptionOnlySnapshot.inputs.work_time_basis).toMatchObject({
      mode: "calendar",
      work_days: [],
      exceptions: { "2026-09-30": "work" },
    });
    expect(isPurchaseSnapshotV2(exceptionOnlySnapshot)).toBe(true);

    const emptyCalendarInput: DecisionInput = {
      ...exceptionOnlyInput,
      workTime: calendarWorkTimeInput({
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
        workDays: [],
        periods: [],
        exceptions: {},
        scheduleSource: "user-confirmed",
      }),
    };
    const emptyCalendarSnapshot = createPurchaseSnapshot(emptyCalendarInput, calculateDecision(emptyCalendarInput), decision, context);
    expect(emptyCalendarSnapshot.results.some((result) => result.availability === "insufficient-data")).toBe(true);
    expect(emptyCalendarSnapshot.inputs.work_time_basis).toMatchObject({
      mode: "calendar",
      total_work_seconds: "0",
      work_days: [],
      periods: [],
    });
    expect(isPurchaseSnapshotV2(emptyCalendarSnapshot)).toBe(true);
  });

  it("preserves insufficient calendar snapshots when the saved income is invalid", () => {
    const input: DecisionInput = {
      ...baseInput,
      income: "bad-income",
      workHours: "",
      workTime: calendarWorkTimeInput({
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
        workDays: [1, 2, 3, 4, 5],
        periods: [{ start: "09:00", end: "18:00", endDayOffset: 0 }],
        exceptions: {},
        scheduleSource: "user-confirmed",
      }),
      evidence: { ...baseInput.evidence, income: "" },
    };
    const snapshot = createPurchaseSnapshot(input, calculateDecision(input), decision, context);

    expect(snapshot.results.every((result) => result.availability === "insufficient-data")).toBe(true);
    expect(isPurchaseSnapshotV2(snapshot)).toBe(true);
  });

  it("bounds calendar periods, exception entries, and work days", () => {
    const input: DecisionInput = {
      ...baseInput,
      workHours: "",
      workTime: calendarWorkTimeInput({
        mode: "calendar",
        comparisonMonth: "2026-09",
        timeZone: "Asia/Shanghai",
        workDays: [1, 2, 3, 4, 5],
        periods: [{ start: "09:00", end: "18:00", endDayOffset: 0 }],
        exceptions: {},
        scheduleSource: "user-confirmed",
      }),
    };
    const snapshot = createPurchaseSnapshot(input, calculateDecision(input), decision, context);
    const basis = snapshot.inputs.work_time_basis;
    if (basis.mode !== "calendar") throw new Error("expected-calendar-basis");

    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: { ...snapshot.inputs, work_time_basis: { ...basis, periods: Array(MAX_INCOME_PERIODS + 1).fill(basis.periods?.[0]) } },
      }),
    ).toBe(false);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: {
          ...snapshot.inputs,
          work_time_basis: {
            ...basis,
            exceptions: Object.fromEntries(Array.from({ length: MAX_INCOME_EXCEPTIONS + 1 }, (_, index) => [String(index), "rest"])),
          },
        },
      }),
    ).toBe(false);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        inputs: { ...snapshot.inputs, work_time_basis: { ...basis, work_days: [1, 2, 3, 4, 5, 6, 7, 1] } },
      }),
    ).toBe(false);
  });

  it("rejects unsupported formats and malformed dates, time zones, and exact values", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);

    expect(isPurchaseSnapshotV2({ ...snapshot, format: "zhiguan-purchase-decision@1" })).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, comparison_month: "2026-13" })).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, time_zone: "Mars/Olympus" })).toBe(false);
    expect(
      isPurchaseSnapshotV2({
        ...snapshot,
        results: [{ ...snapshot.results[0], exact: { numerator: "0", denominator: "0", decimal: "0.00" } }, ...snapshot.results.slice(1)],
      }),
    ).toBe(false);
    expect(() =>
      createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, { ...context, comparisonMonth: "2026-00" }),
    ).toThrow("invalid-comparison-month");
    expect(() =>
      createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, { ...context, timeZone: "Mars/Olympus" }),
    ).toThrow("invalid-time-zone");
  });

  it("rejects duplicate result ids, inconsistent availability, and unlisted fields", () => {
    const snapshot = createPurchaseSnapshot(baseInput, calculateDecision(baseInput), decision, context);
    const duplicateIds = { ...snapshot, results: [snapshot.results[0], ...snapshot.results.slice(1, 4), snapshot.results[0]] };
    const inconsistentResult = {
      ...snapshot.results[0],
      availability: "insufficient-data" as const,
      exact: { numerator: "1", denominator: "1", decimal: "1.00" },
    };

    expect(isPurchaseSnapshotV2(duplicateIds)).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, results: [inconsistentResult, ...snapshot.results.slice(1)] })).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, transcript: "do not persist me" })).toBe(false);
    expect(isPurchaseSnapshotV2({ ...snapshot, inputs: { ...snapshot.inputs, conversation: "do not persist me" } })).toBe(false);
  });
});
