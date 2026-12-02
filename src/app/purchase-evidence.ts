import {
  NUMERIC_FIELDS,
  parseAmount,
  parseWorkHours,
  type DecisionInput,
  type NumericField,
} from "../domain/calculation";

type EstimatedValues = Readonly<Partial<Record<NumericField, string>>>;

export function estimatesFromInput(input: DecisionInput): EstimatedValues {
  const estimates: Partial<Record<NumericField, string>> = {};
  for (const field of NUMERIC_FIELDS) {
    if (input.evidence[field] === "estimated" && input[field].trim()) estimates[field] = input[field];
  }
  return estimates;
}

function equivalentNumericValue(field: NumericField, left: string, right: string): boolean {
  if (field === "workHours") {
    const first = parseWorkHours(left);
    const second = parseWorkHours(right);
    return first.ok && second.ok
      && first.value.numerator * second.value.denominator === second.value.numerator * first.value.denominator;
  }
  const first = parseAmount(left, true);
  const second = parseAmount(right, true);
  return first.ok && second.ok && first.value.cents === second.value.cents;
}

export function estimatesAfterEdit(estimates: EstimatedValues, field: NumericField, value: string): EstimatedValues {
  const previous = estimates[field];
  if (previous === undefined || previous === value) return estimates;
  const next = { ...estimates };
  if (equivalentNumericValue(field, previous, value)) next[field] = value;
  else delete next[field];
  return next;
}

export function confirmPurchaseInput(
  input: DecisionInput,
  estimates: EstimatedValues,
  approximateInput: boolean,
): DecisionInput {
  const evidence = { ...input.evidence };
  for (const field of NUMERIC_FIELDS) {
    if (!input[field].trim()) continue;
    evidence[field] = approximateInput || estimates[field] === input[field] ? "estimated" : "user-confirmed";
  }
  return { ...input, evidence };
}
