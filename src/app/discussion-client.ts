import { isRecord } from "../domain/json-values";
import {
  parsePersonaOutput,
  parsePurchaseFields,
  parseSynthesisOutput,
  type PersonaModelOutput,
  type PurchaseFields,
  type SynthesisModelOutput,
} from "../domain/model-output";
import { CONFIRMED_HOST_HEADER, PROVIDER_NAME, type PersonaTurnPayload, type SynthesisPayload } from "../domain/discussion-payload";

export interface ProviderStatus {
  readonly provider: typeof PROVIDER_NAME;
  readonly host: string;
  readonly available: boolean;
}

export interface ConfirmedProvider {
  readonly host: string;
  readonly onChange: (status: ProviderStatus) => void;
}

function providerStatus(body: unknown): ProviderStatus | null {
  if (!isRecord(body) || body.provider !== PROVIDER_NAME || typeof body.host !== "string" || typeof body.available !== "boolean")
    return null;
  return { provider: PROVIDER_NAME, host: body.host, available: body.available };
}

export async function loadProvider(signal?: AbortSignal): Promise<ProviderStatus | null> {
  const response = await fetch("/api/provider", { signal });
  if (!response.ok) return null;
  return providerStatus(await response.json());
}

export async function parsePurchaseSentence(text: string, signal?: AbortSignal): Promise<PurchaseFields | null> {
  return parsePurchaseFields(await postJson("/api/parse", { text }, signal));
}

export async function requestPersona(
  turn: PersonaTurnPayload,
  provider: ConfirmedProvider,
  signal?: AbortSignal,
): Promise<PersonaModelOutput | "failed"> {
  const round = turn.ownSpeech === undefined ? 1 : 2;
  const response = await postJson("/api/discussion/persona", { ...turn, round }, signal, provider);
  return parsePersonaOutput(response, turn.persona.id, turn.persona.stance) ?? "failed";
}

export async function requestSynthesis(
  payload: SynthesisPayload,
  provider: ConfirmedProvider,
  signal?: AbortSignal,
): Promise<SynthesisModelOutput | "failed"> {
  const { factCard, category, reason, personas, speeches } = payload;
  const response = await postJson("/api/discussion/synthesis", { factCard, category, reason, personas, speeches }, signal, provider);
  return parseSynthesisOutput(response) ?? "failed";
}

async function postJson(path: string, body: unknown, signal?: AbortSignal, provider?: ConfirmedProvider): Promise<unknown | null> {
  try {
    const headers = new Headers({ "content-type": "application/json" });
    if (provider) headers.set(CONFIRMED_HOST_HEADER, provider.host);
    const response = await fetch(path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    if (response.status === 409 && provider) {
      const problem: unknown = await response.json();
      const next = isRecord(problem) && problem.error === "provider_changed" ? providerStatus(problem.provider) : null;
      if (next && !signal?.aborted) provider.onChange(next);
      return null;
    }
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}
