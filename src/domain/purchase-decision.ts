export const DECISION_OPTIONS = [
  { code: "buy", label: "现在买" },
  { code: "wait", label: "再等等" },
  { code: "adjust-conditions", label: "换个条件再看" },
  { code: "do-not-buy", label: "这次不买" },
  { code: "undecided", label: "还没想好" },
] as const;

export type PurchaseDecisionCode = (typeof DECISION_OPTIONS)[number]["code"];

export function isPurchaseDecisionCode(value: unknown): value is PurchaseDecisionCode {
  return DECISION_OPTIONS.some((option) => option.code === value);
}
