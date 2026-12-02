import { parsePersonaOutput, parseSynthesisOutput, type PersonaModelOutput, type SynthesisModelOutput } from "../domain/model-output";
import { PROVIDER_NAME, type PersonaTurnPayload, type SynthesisPayload } from "../domain/discussion-payload";

export interface ProviderStatus {
  readonly provider: typeof PROVIDER_NAME;
  readonly host: string;
  readonly available: boolean;
}

export interface ParseResult {
  readonly item: string | null;
  readonly price: string | null;
  readonly category: string | null;
  readonly priceApproximate: boolean;
}

export async function loadProvider(signal?: AbortSignal): Promise<ProviderStatus | null> {
  const response = await fetch("/api/provider", { signal });
  if (!response.ok) return null;
  const body: unknown = await response.json();
  if (!isRecord(body) || body.provider !== PROVIDER_NAME || typeof body.host !== "string" || typeof body.available !== "boolean") return null;
  return { provider: PROVIDER_NAME, host: body.host, available: body.available };
}

export async function parsePurchaseSentence(text: string, signal?: AbortSignal): Promise<ParseResult | null> {
  const response = await postJson("/api/parse", { text }, signal);
  if (!response) return null;
  if (!isRecord(response)) return null;
  return {
    item: response.item === null ? null : typeof response.item === "string" ? response.item : null,
    price: response.price === null ? null : typeof response.price === "string" ? response.price : null,
    category: response.category === null ? null : typeof response.category === "string" ? response.category : null,
    priceApproximate: response.priceApproximate === true,
  };
}

export async function requestPersona(turn: PersonaTurnPayload, signal?: AbortSignal): Promise<PersonaModelOutput | "failed"> {
  const round = turn.ownSpeech === undefined ? 1 : 2;
  const response = await postJson("/api/discussion/persona", { ...turn, round }, signal);
  return parsePersonaOutput(response, turn.persona.id, turn.persona.stance) ?? "failed";
}

export async function requestSynthesis(payload: SynthesisPayload, signal?: AbortSignal): Promise<SynthesisModelOutput | "failed"> {
  const { factCard, category, reason, personas, speeches } = payload;
  const response = await postJson("/api/discussion/synthesis", { factCard, category, reason, personas, speeches }, signal);
  return parseSynthesisOutput(response) ?? "failed";
}

async function postJson(path: string, body: unknown, signal?: AbortSignal): Promise<unknown | null> {
  try {
    const response = await fetch(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) return null;
    return await response.json() as unknown;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
