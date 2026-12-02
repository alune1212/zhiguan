export const WEEKDAYS = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 7, label: "周日" },
] as const;

export function weekdaySummary(workDays: readonly number[]): string {
  const labels = WEEKDAYS.filter((day) => workDays.includes(day.value)).map((day) => day.label);
  if (workDays.length === 5 && [1, 2, 3, 4, 5].every((day) => workDays.includes(day))) return "周一至周五（双休）";
  return labels.length > 0 ? labels.join("、") : "尚未选择工作日";
}

export function currencyDisplay(decimal: string | null | undefined): string {
  if (decimal === undefined || decimal === null) return "暂无可用结果";
  const [integer = "0", fraction = "00"] = decimal.split(".");
  const negative = integer.startsWith("-");
  const digits = negative ? integer.slice(1) : integer;
  const grouped = digits.replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
  return `${negative ? "-" : ""}¥${grouped}.${fraction}`;
}

export function dateTimeDisplay(value: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone,
    }).format(new Date(value));
  } catch {
    return value;
  }
}
