import type { IncomePeriod, IncomeProfileScheduleSource } from "./income";

/**
 * The small calculation kernel used by the page.  Inputs stay as strings at
 * the UI boundary; money and ratios are calculated with BigInt so cents are
 * never rounded through JavaScript Number.
 */

export const CURRENCY = "CNY" as const;
export const PERIOD = "month" as const;
export const MAX_AMOUNT_INTEGER_DIGITS = 15;
export const MAX_WORK_HOURS_INTEGER_DIGITS = 6;
export const MAX_WORK_HOURS_FRACTION_DIGITS = 3;
export const MAX_AMOUNT_CENTS = 99999999999999999n;
export const MAX_WORK_HOURS_NUMERATOR = 999999999n;
export const WORK_TIME_ESTIMATE_RULE = {
  formula: "每周天数 × 每天小时 × 52 ÷ 12",
  weeks_per_year: 52,
  months_per_year: 12,
  decimal_places: 3,
  rounding: "half-up",
  assumptions: ["典型周平均到月，不逐月扣除节假日、请假或添加临时加班", "每日平均小时包含经常性加班，不含通勤与休息"],
} as const;

export const NUMERIC_FIELDS = ["income", "workHours", "fixedExpenses", "purchaseAmount"] as const;
export type NumericField = (typeof NUMERIC_FIELDS)[number];
export type TaxBasis = "before-tax" | "after-tax";
export type EvidenceStatus = "user-confirmed" | "estimated";
export type WorkTimeMode = "unselected" | "five-day" | "six-day" | "custom" | "monthly" | "calendar";
export interface CalendarWorkTimeInput {
  readonly mode: "calendar";
  readonly comparisonMonth: string;
  readonly timeZone: string;
  readonly totalWorkSeconds: string;
  readonly workDays: readonly number[];
  readonly periods: readonly IncomePeriod[];
  readonly exceptions: Readonly<Record<string, "work" | "rest">>;
  readonly scheduleSource: IncomeProfileScheduleSource;
}
export type WorkTimeInput =
  | { readonly mode: "unselected" }
  | { readonly mode: "five-day" }
  | { readonly mode: "six-day" }
  | { readonly mode: "custom"; readonly daysPerWeek: string; readonly hoursPerDay: string }
  | { readonly mode: "monthly" }
  | CalendarWorkTimeInput;
export type InputErrorCode =
  | "missing-input"
  | "invalid-input"
  | "number-too-large"
  | "zero-not-allowed"
  | "out-of-range"
  | "number-too-small"
  | "evidence-required"
  | "tax-basis-required"
  | "before-tax-margin-unavailable"
  | "fixed-cost-coverage-required"
  | "purchase-period-required";

export interface DecisionInput {
  readonly income: string;
  readonly workHours: string;
  readonly workTime?: WorkTimeInput;
  readonly fixedExpenses: string;
  readonly purchaseAmount: string;
  readonly taxBasis: TaxBasis | "";
  readonly fixedCostCoverage: "complete" | "partial" | "unknown" | "";
  readonly purchaseIncluded: "included" | "excluded" | "";
  readonly valueExpectation: string;
  readonly evidence: Readonly<Record<NumericField, EvidenceStatus | "">>;
}

export interface WorkTimeBasis {
  readonly mode: WorkTimeMode;
  readonly days_per_week: string | null;
  readonly hours_per_day: string | null;
  readonly conversion: typeof WORK_TIME_ESTIMATE_RULE | null;
  readonly comparison_month?: string;
  readonly time_zone?: string;
  readonly total_work_seconds?: string;
  readonly work_days?: readonly number[];
  readonly periods?: readonly IncomePeriod[];
  readonly exceptions?: Readonly<Record<string, "work" | "rest">>;
  readonly schedule_source?: IncomeProfileScheduleSource;
}

export interface ResolvedWorkTime {
  readonly workHours: string;
  readonly workSeconds: string | null;
  readonly evidence: EvidenceStatus | "";
  readonly basis: WorkTimeBasis;
  readonly inputErrors: Readonly<Partial<Record<NumericField | "workDaysPerWeek" | "workHoursPerDay", InputErrorCode>>>;
}

export interface ExactValue {
  readonly numerator: string;
  readonly denominator: string;
  readonly decimal: string;
}

export type ResultId = "income-rate" | "work-time-equivalent" | "available-margin" | "purchase-after-margin" | "purchase-impact";

export interface CalculationResult {
  readonly id: ResultId;
  readonly label: string;
  readonly availability: "available" | "insufficient-data";
  readonly evidenceStatus: EvidenceStatus | "forecast" | "insufficient-data";
  readonly exact: ExactValue | null;
  readonly display: string | null;
  readonly unit: string;
  readonly formula: string;
  readonly dependencyFieldIds: readonly string[];
  readonly reasonCodes: readonly InputErrorCode[];
  readonly source: "ruleset-derived";
}

export interface CalculationOutput {
  readonly results: readonly CalculationResult[];
  readonly workTime: ResolvedWorkTime;
  readonly inputErrors: Readonly<
    Partial<
      Record<NumericField | "workDaysPerWeek" | "workHoursPerDay" | "taxBasis" | "fixedCostCoverage" | "purchaseIncluded", InputErrorCode>
    >
  >;
}

export interface Money {
  readonly cents: bigint;
}

export interface Rational {
  readonly numerator: bigint;
  readonly denominator: bigint;
}

export type ParseResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reasonCode: InputErrorCode };

function gcd(left: bigint, right: bigint): bigint {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    const remainder = a % b;
    a = b;
    b = remainder;
  }
  return a === 0n ? 1n : a;
}

export function rational(numerator: bigint, denominator: bigint): Rational {
  if (denominator === 0n) throw new Error("division-by-zero");
  const sign = denominator < 0n ? -1n : 1n;
  const divisor = gcd(numerator, denominator);
  return {
    numerator: (numerator / divisor) * sign,
    denominator: (denominator / divisor) * sign,
  };
}

function powerOfTen(digits: number): bigint {
  return 10n ** BigInt(digits);
}

export function formatRational(value: Rational, digits = 2): string {
  const sign = value.numerator < 0n ? "-" : "";
  const numerator = value.numerator < 0n ? -value.numerator : value.numerator;
  const scale = powerOfTen(digits);
  const scaled = numerator * scale;
  let rounded = scaled / value.denominator;
  if ((scaled % value.denominator) * 2n >= value.denominator) rounded += 1n;
  const whole = rounded / scale;
  const fraction = (rounded % scale).toString().padStart(digits, "0");
  return `${sign}${whole.toString()}.${fraction}`;
}

export function exactValueFromRatio(numerator: bigint, denominator: bigint, digits = 2): ExactValue {
  const value = rational(numerator, denominator);
  return {
    numerator: value.numerator.toString(),
    denominator: value.denominator.toString(),
    decimal: formatRational(value, digits),
  };
}

function moneyExact(cents: bigint): ExactValue {
  return exactValueFromRatio(cents, 100n);
}

function ratioExact(value: Rational): ExactValue {
  return exactValueFromRatio(value.numerator, value.denominator);
}

function parseDigits(raw: string, maxIntegerDigits: number, maxFractionDigits: number): ParseResult<{ whole: string; fraction: string }> {
  const value = raw.trim();
  if (!value) return { ok: false, reasonCode: "missing-input" };
  const match = /^(\d+)(?:\.(\d+))?$/u.exec(value);
  if (!match) return { ok: false, reasonCode: "invalid-input" };
  const whole = match[1] as string;
  const fraction = match[2] ?? "";
  if (whole.length > maxIntegerDigits || fraction.length > maxFractionDigits) {
    return { ok: false, reasonCode: "number-too-large" };
  }
  return { ok: true, value: { whole, fraction } };
}

export function parseAmount(raw: string, allowZero = true): ParseResult<Money> {
  const parsed = parseDigits(raw, MAX_AMOUNT_INTEGER_DIGITS, 2);
  if (!parsed.ok) return parsed;
  const cents = BigInt(parsed.value.whole) * 100n + BigInt(parsed.value.fraction.padEnd(2, "0") || "0");
  if (cents > MAX_AMOUNT_CENTS) return { ok: false, reasonCode: "number-too-large" };
  if (!allowZero && cents === 0n) return { ok: false, reasonCode: "zero-not-allowed" };
  return { ok: true, value: { cents } };
}

export function parseWorkHours(raw: string): ParseResult<Rational> {
  const parsed = parseDigits(raw, MAX_WORK_HOURS_INTEGER_DIGITS, MAX_WORK_HOURS_FRACTION_DIGITS);
  if (!parsed.ok) return parsed;
  const fractionDigits = parsed.value.fraction.length;
  const denominator = powerOfTen(fractionDigits);
  const numerator = BigInt(parsed.value.whole) * denominator + BigInt(parsed.value.fraction || "0");
  if (numerator === 0n) return { ok: false, reasonCode: "zero-not-allowed" };
  if (numerator > MAX_WORK_HOURS_NUMERATOR) return { ok: false, reasonCode: "number-too-large" };
  return { ok: true, value: rational(numerator, denominator) };
}

function parseBoundedWorkTimeValue(raw: string, maximum: bigint): ParseResult<Rational> {
  const parsed = parseWorkHours(raw);
  if (!parsed.ok) return parsed;
  return parsed.value.numerator > maximum * parsed.value.denominator ? { ok: false, reasonCode: "out-of-range" } : parsed;
}

function workTimeBasis(
  mode: WorkTimeMode,
  daysPerWeek: string | null,
  hoursPerDay: string | null,
  conversion: typeof WORK_TIME_ESTIMATE_RULE | null,
): WorkTimeBasis {
  return { mode, days_per_week: daysPerWeek, hours_per_day: hoursPerDay, conversion };
}

function resolveEstimatedWorkTime(mode: WorkTimeMode, daysPerWeek: string, hoursPerDay: string): ResolvedWorkTime {
  const basis = workTimeBasis(mode, daysPerWeek, hoursPerDay, WORK_TIME_ESTIMATE_RULE);
  const parsedDays = parseBoundedWorkTimeValue(daysPerWeek, 7n);
  const parsedHours = parseBoundedWorkTimeValue(hoursPerDay, 24n);
  const inputErrors: Partial<Record<"workDaysPerWeek" | "workHoursPerDay", InputErrorCode>> = {};
  if (!parsedDays.ok) inputErrors.workDaysPerWeek = parsedDays.reasonCode;
  if (!parsedHours.ok) inputErrors.workHoursPerDay = parsedHours.reasonCode;
  if (Object.keys(inputErrors).length > 0 || !parsedDays.ok || !parsedHours.ok) {
    return { workHours: "", workSeconds: null, evidence: "", basis, inputErrors };
  }

  const monthly = rational(
    parsedDays.value.numerator * parsedHours.value.numerator * BigInt(WORK_TIME_ESTIMATE_RULE.weeks_per_year),
    parsedDays.value.denominator * parsedHours.value.denominator * BigInt(WORK_TIME_ESTIMATE_RULE.months_per_year),
  );
  const rounded = formatRational(monthly, WORK_TIME_ESTIMATE_RULE.decimal_places);
  const parsedRounded = parseWorkHours(rounded);
  if (!parsedRounded.ok) {
    const reasonCode = parsedRounded.reasonCode === "zero-not-allowed" ? "number-too-small" : parsedRounded.reasonCode;
    return {
      workHours: "",
      workSeconds: null,
      evidence: "",
      basis,
      inputErrors: { workDaysPerWeek: reasonCode, workHoursPerDay: reasonCode },
    };
  }

  return { workHours: rounded, workSeconds: null, evidence: "estimated", basis, inputErrors };
}

function resolveCalendarWorkTime(input: CalendarWorkTimeInput): ResolvedWorkTime {
  const raw = input as unknown as Record<string, unknown>;
  const comparisonMonth = raw.comparisonMonth;
  const timeZone = raw.timeZone;
  const totalWorkSeconds = raw.totalWorkSeconds;
  const workDays = raw.workDays;
  const periods = raw.periods;
  const exceptions = raw.exceptions;
  const scheduleSource = raw.scheduleSource;
  const isRecord = (value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  const validPeriods =
    Array.isArray(periods) &&
    periods.every(
      (period) =>
        isRecord(period) &&
        typeof period.start === "string" &&
        typeof period.end === "string" &&
        (period.endDayOffset === 0 || period.endDayOffset === 1),
    );
  const basis: WorkTimeBasis = {
    ...workTimeBasis("calendar", null, null, null),
    ...(typeof comparisonMonth === "string" ? { comparison_month: comparisonMonth } : {}),
    ...(typeof timeZone === "string" ? { time_zone: timeZone } : {}),
    ...(typeof totalWorkSeconds === "string" ? { total_work_seconds: totalWorkSeconds } : {}),
    ...(Array.isArray(workDays) && workDays.every((day) => Number.isInteger(day)) ? { work_days: [...workDays] as number[] } : {}),
    ...(validPeriods
      ? {
          periods: periods.map((period) => ({
            start: period.start as string,
            end: period.end as string,
            endDayOffset: period.endDayOffset as 0 | 1,
          })),
        }
      : {}),
    ...(isRecord(exceptions) ? { exceptions: { ...exceptions } as Readonly<Record<string, "work" | "rest">> } : {}),
    ...(scheduleSource === "default" || scheduleSource === "user-confirmed" ? { schedule_source: scheduleSource } : {}),
  };
  let reason: InputErrorCode | undefined;
  if (typeof comparisonMonth !== "string" || !/^\d{4}-(?:0[1-9]|1[0-2])$/u.test(comparisonMonth)) reason = "invalid-input";
  if (!reason) {
    try {
      if (typeof timeZone !== "string") throw new RangeError("invalid-time-zone");
      new Intl.DateTimeFormat("en-US", { timeZone }).format(new Date(0));
    } catch {
      reason = "invalid-input";
    }
  }
  if (!reason && (typeof totalWorkSeconds !== "string" || !/^(?:0|[1-9]\d*)$/u.test(totalWorkSeconds))) reason = "invalid-input";
  if (!reason) {
    const seconds = BigInt(totalWorkSeconds as string);
    if (seconds === 0n) reason = "zero-not-allowed";
    else if (seconds > 32n * 24n * 60n * 60n) reason = "out-of-range";
  }
  if (
    !reason &&
    (!Array.isArray(workDays) ||
      workDays.some((day) => !Number.isInteger(day) || (day as number) < 1 || (day as number) > 7) ||
      new Set(workDays).size !== workDays.length)
  )
    reason = "invalid-input";
  if (!reason && !validPeriods) reason = "invalid-input";
  if (
    !reason &&
    (periods as CalendarWorkTimeInput["periods"]).some(
      (period) =>
        !/^([01]\d|2[0-3]):[0-5]\d$/u.test(period.start) ||
        !/^([01]\d|2[0-3]):[0-5]\d$/u.test(period.end) ||
        (period.endDayOffset !== 0 && period.endDayOffset !== 1),
    )
  )
    reason = "invalid-input";
  if (!reason && (!isRecord(exceptions) || Object.values(exceptions).some((value) => value !== "work" && value !== "rest")))
    reason = "invalid-input";
  if (!reason && scheduleSource !== "default" && scheduleSource !== "user-confirmed") reason = "invalid-input";

  if (reason) {
    return { workHours: "", workSeconds: null, evidence: "", basis, inputErrors: { workHours: reason } };
  }

  const seconds = BigInt(totalWorkSeconds as string);
  const hours = rational(seconds, 3600n);
  return {
    workHours: formatRational(hours, 3),
    workSeconds: totalWorkSeconds as string,
    evidence: "estimated",
    basis,
    inputErrors: {},
  };
}

export function resolveWorkTime(input: DecisionInput): ResolvedWorkTime {
  const mode = input.workTime?.mode ?? "monthly";
  if (mode === "monthly") {
    return {
      workHours: input.workHours,
      workSeconds: null,
      evidence: input.evidence.workHours,
      basis: workTimeBasis(mode, null, null, null),
      inputErrors: {},
    };
  }
  if (mode === "unselected") {
    return {
      workHours: "",
      workSeconds: null,
      evidence: "",
      basis: workTimeBasis(mode, null, null, null),
      inputErrors: {},
    };
  }
  if (mode === "five-day") return resolveEstimatedWorkTime(mode, "5", "8");
  if (mode === "six-day") return resolveEstimatedWorkTime(mode, "6", "8");
  if (input.workTime?.mode === "calendar") return resolveCalendarWorkTime(input.workTime);
  if (input.workTime?.mode === "custom") {
    return resolveEstimatedWorkTime(mode, input.workTime.daysPerWeek, input.workTime.hoursPerDay);
  }
  return {
    workHours: "",
    workSeconds: null,
    evidence: "",
    basis: workTimeBasis("unselected", null, null, null),
    inputErrors: {},
  };
}

function inputReasons(parsed: ParseResult<unknown>, evidence: EvidenceStatus | ""): InputErrorCode[] {
  const reasons: InputErrorCode[] = [];
  if (!parsed.ok) reasons.push(parsed.reasonCode);
  if (parsed.ok && evidence !== "user-confirmed" && evidence !== "estimated") reasons.push("evidence-required");
  return reasons;
}

function statusFor(
  fields: readonly NumericField[],
  input: DecisionInput,
  evidenceOverrides: Partial<Record<NumericField, EvidenceStatus | "">> = {},
): EvidenceStatus {
  return fields.some((field) => (evidenceOverrides[field] ?? input.evidence[field]) === "estimated") ? "estimated" : "user-confirmed";
}

function result(
  id: ResultId,
  label: string,
  unit: string,
  formula: string,
  dependencies: readonly string[],
  reasons: readonly InputErrorCode[],
  evidenceStatus: EvidenceStatus | "forecast" | "insufficient-data",
  exact: ExactValue | null,
  display: string | null,
): CalculationResult {
  const uniqueReasons = [...new Set(reasons)];
  const available = uniqueReasons.length === 0 && exact !== null && display !== null;
  return {
    id,
    label,
    availability: available ? "available" : "insufficient-data",
    evidenceStatus: available ? evidenceStatus : "insufficient-data",
    exact: available ? exact : null,
    display: available ? display : null,
    unit,
    formula,
    dependencyFieldIds: dependencies,
    reasonCodes: uniqueReasons,
    source: "ruleset-derived",
  };
}

export function calculateDecision(input: DecisionInput): CalculationOutput {
  const resolvedWorkTime = resolveWorkTime(input);
  const parsedIncome = parseAmount(input.income, false);
  const parsedHours = parseWorkHours(resolvedWorkTime.workHours);
  const parsedFixed = parseAmount(input.fixedExpenses);
  const parsedPurchase = parseAmount(input.purchaseAmount, false);
  const taxReason: InputErrorCode[] = input.taxBasis === "" ? ["tax-basis-required"] : [];
  const coverageReason: InputErrorCode[] = input.fixedCostCoverage === "complete" ? [] : ["fixed-cost-coverage-required"];
  const purchasePeriodReason: InputErrorCode[] = input.purchaseIncluded === "included" ? [] : ["purchase-period-required"];
  const incomeReasons = inputReasons(parsedIncome, input.evidence.income);
  const workTimeReasons = Object.values(resolvedWorkTime.inputErrors);
  const hoursReasons = workTimeReasons.length > 0 ? workTimeReasons : inputReasons(parsedHours, resolvedWorkTime.evidence);
  const fixedReasons = inputReasons(parsedFixed, input.evidence.fixedExpenses);
  const purchaseReasons = inputReasons(parsedPurchase, input.evidence.purchaseAmount);
  const inputErrors: Partial<
    Record<NumericField | "workDaysPerWeek" | "workHoursPerDay" | "taxBasis" | "fixedCostCoverage" | "purchaseIncluded", InputErrorCode>
  > = {};
  if (incomeReasons[0]) inputErrors.income = incomeReasons[0];
  if (hoursReasons[0]) inputErrors.workHours = hoursReasons[0];
  if (resolvedWorkTime.inputErrors.workDaysPerWeek) inputErrors.workDaysPerWeek = resolvedWorkTime.inputErrors.workDaysPerWeek;
  if (resolvedWorkTime.inputErrors.workHoursPerDay) inputErrors.workHoursPerDay = resolvedWorkTime.inputErrors.workHoursPerDay;
  if (fixedReasons[0]) inputErrors.fixedExpenses = fixedReasons[0];
  if (purchaseReasons[0]) inputErrors.purchaseAmount = purchaseReasons[0];
  if (taxReason[0]) inputErrors.taxBasis = taxReason[0];
  if (input.fixedCostCoverage === "") inputErrors.fixedCostCoverage = "fixed-cost-coverage-required";
  if (input.purchaseIncluded === "") inputErrors.purchaseIncluded = "purchase-period-required";

  const income = parsedIncome.ok ? parsedIncome.value : null;
  const hours =
    resolvedWorkTime.workSeconds !== null
      ? rational(BigInt(resolvedWorkTime.workSeconds), 3600n)
      : parsedHours.ok
        ? parsedHours.value
        : null;
  const fixed = parsedFixed.ok ? parsedFixed.value : null;
  const purchase = parsedPurchase.ok ? parsedPurchase.value : null;
  const rateReasons = [...incomeReasons, ...hoursReasons, ...taxReason];
  const rate = income && hours ? rational(income.cents * hours.denominator, 100n * hours.numerator) : null;
  const rateResult = result(
    "income-rate",
    "每小时收入",
    "CNY/小时",
    "月收入 ÷ 月工时",
    ["income", "workHours", "taxBasis"],
    rateReasons,
    statusFor(["income", "workHours"], input, { workHours: resolvedWorkTime.evidence }),
    rate ? ratioExact(rate) : null,
    rate ? `${formatRational(rate)} 元/小时` : null,
  );

  const workTimeResultReasons = [...incomeReasons, ...hoursReasons, ...purchaseReasons, ...taxReason];
  const workTime = income && hours && purchase ? rational(purchase.cents * hours.numerator, income.cents * hours.denominator) : null;
  const workTimeResult = result(
    "work-time-equivalent",
    "这笔钱相当于多少工作时间",
    "小时",
    "购买金额 ÷ 每小时收入",
    ["income", "workHours", "purchaseAmount", "taxBasis"],
    workTimeResultReasons,
    statusFor(["income", "workHours", "purchaseAmount"], input, { workHours: resolvedWorkTime.evidence }),
    workTime ? ratioExact(workTime) : null,
    workTime ? `${formatRational(workTime)} 小时` : null,
  );

  const marginReasons = [...incomeReasons, ...fixedReasons, ...taxReason, ...coverageReason];
  if (input.taxBasis === "before-tax") marginReasons.push("before-tax-margin-unavailable");
  const margin = income && fixed && input.taxBasis === "after-tax" ? income.cents - fixed.cents : null;
  const marginResult = result(
    "available-margin",
    "本月可用金额",
    "CNY",
    "税后月收入 − 月固定支出",
    ["income", "fixedExpenses", "taxBasis", "fixedCostCoverage"],
    marginReasons,
    statusFor(["income", "fixedExpenses"], input),
    margin !== null ? moneyExact(margin) : null,
    margin !== null ? `${moneyExact(margin).decimal} 元` : null,
  );

  const afterReasons = [...marginReasons, ...purchaseReasons, ...purchasePeriodReason];
  const after = income && fixed && purchase && input.taxBasis === "after-tax" ? income.cents - fixed.cents - purchase.cents : null;
  const afterResult = result(
    "purchase-after-margin",
    "买完后本月还剩",
    "CNY",
    "税后月收入 − 月固定支出 − 购买金额",
    ["income", "fixedExpenses", "purchaseAmount", "taxBasis", "fixedCostCoverage", "purchaseIncluded"],
    afterReasons,
    "forecast",
    after !== null ? moneyExact(after) : null,
    after !== null ? `${moneyExact(after).decimal} 元` : null,
  );

  const impact = purchase ? moneyExact(-purchase.cents) : null;
  const impactResult = result(
    "purchase-impact",
    "这笔购买减少的余量",
    "CNY",
    "买完后本月还剩 − 本月可用金额",
    ["income", "fixedExpenses", "purchaseAmount", "taxBasis", "fixedCostCoverage", "purchaseIncluded"],
    afterReasons,
    "forecast",
    after !== null && impact !== null ? impact : null,
    after !== null && impact !== null ? `${impact.decimal} 元` : null,
  );

  return {
    results: [rateResult, workTimeResult, marginResult, afterResult, impactResult],
    workTime: resolvedWorkTime,
    inputErrors,
  };
}
