export type IncomeProfileScheduleSource = "default" | "user-confirmed";
export type IncomeException = "work" | "rest";

export interface IncomePeriod {
  readonly start: string;
  readonly end: string;
  readonly endDayOffset: 0 | 1;
}

export interface WorkSchedule {
  readonly timeZone: string;
  readonly workDays: readonly number[];
  readonly periods: readonly IncomePeriod[];
  readonly exceptions: Readonly<Record<string, IncomeException>>;
  readonly scheduleSource: IncomeProfileScheduleSource;
}

export function isValidTimeZone(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

const TIME_PATTERN = /^([01]\d|2[0-3]):([0-5]\d)$/u;

export function parseTime(value: string): { hour: number; minute: number } | null {
  const match = TIME_PATTERN.exec(value);
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

export function periodMinutes(period: IncomePeriod): { start: number; end: number } | null {
  const start = parseTime(period.start);
  const end = parseTime(period.end);
  if (!start || !end) return null;
  return {
    start: start.hour * 60 + start.minute,
    end: period.endDayOffset * 24 * 60 + end.hour * 60 + end.minute,
  };
}

export function dailyPlannedMinutes(periods: readonly IncomePeriod[]): number | null {
  let minutes = 0;
  for (const period of periods) {
    const range = periodMinutes(period);
    if (!range) return null;
    minutes += range.end - range.start;
  }
  return minutes > 0 ? minutes : null;
}
