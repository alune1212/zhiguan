import { hasExactKeys, isRecord } from "../src/domain/json-values";
import { Hono } from "hono";

import { CATEGORY_MAX, REASON_MAX } from "../src/domain/categories";
import { CONFIRMED_HOST_HEADER, personaTurnPayload, synthesisPayload, type CitedSpeech } from "../src/domain/discussion-payload";
import { isFactCard } from "../src/domain/fact-card";
import { isPersona, PERSONA_MAX_ENABLED, PERSONA_TEXT_MAX } from "../src/domain/personas";
import { createDeepSeekClient, type DeepSeekOptions } from "./deepseek";

const HOSTS = new Set(["127.0.0.1:4173", "localhost:4173", "127.0.0.1:4174", "localhost:4174"]);
export const MAX_REQUEST_BYTES = 48_000;

export function createApp(options: DeepSeekOptions) {
  const app = new Hono<{ Variables: { provider: ReturnType<typeof createDeepSeekClient> } }>();

  app.use("/api/*", async (c, next) => {
    const host = c.req.header("host") ?? "";
    const origin = c.req.header("origin");
    const originMatches = origin === `http://${host}`;
    // 浏览器的同源 GET 可以省略 Origin，POST 必须附带。
    if (!HOSTS.has(host) || (c.req.method === "GET" ? origin !== undefined && !originMatches : !originMatches)) {
      return c.json({ error: "forbidden" }, 403);
    }
    if (c.req.method !== "GET" && c.req.method !== "HEAD") {
      const declared = c.req.header("content-length");
      if (declared !== undefined && Number(declared) > MAX_REQUEST_BYTES) return c.json({ error: "invalid_input" }, 413);
    }
    await next();
  });

  app.get("/api/provider", (c) => {
    return c.json(createDeepSeekClient(options).status);
  });

  app.post("/api/parse", async (c) => {
    const provider = createDeepSeekClient(options);
    if (!provider.status.available) return c.json({ error: "unavailable" }, 503);
    const body = await readJson(c);
    if (!body || !hasExactKeys(body, ["text"]) || typeof body.text !== "string") return c.json({ error: "invalid_input" }, 400);
    const text = body.text.trim();
    if (!text || [...text].length > 1000) return c.json({ error: "invalid_input" }, 400);
    const parsed = await provider.parse(text);
    return parsed ? c.json(parsed) : c.json({ error: "service_failed" }, 502);
  });

  app.use("/api/discussion/*", async (c, next) => {
    const confirmedHost = c.req.header(CONFIRMED_HOST_HEADER);
    const provider = createDeepSeekClient(options, confirmedHost === undefined ? "follow" : "error");
    if (confirmedHost !== undefined && confirmedHost !== provider.status.host) {
      return c.json({ error: "provider_changed", provider: provider.status }, 409);
    }
    c.set("provider", provider);
    await next();
  });

  app.post("/api/discussion/persona", async (c) => {
    const provider = c.var.provider;
    if (!provider.status.available) return c.json({ error: "unavailable" }, 503);
    const body = await readJson(c);
    const turn = body ? personaRequest(body) : null;
    if (!turn) return c.json({ error: "invalid_input" }, 400);
    const parsed = await provider.persona(turn);
    return parsed ? c.json(parsed) : c.json({ error: "service_failed" }, 502);
  });

  app.post("/api/discussion/synthesis", async (c) => {
    const provider = c.var.provider;
    if (!provider.status.available) return c.json({ error: "unavailable" }, 503);
    const body = await readJson(c);
    const payload = body ? synthesisRequest(body) : null;
    if (!payload) return c.json({ error: "invalid_input" }, 400);
    const parsed = await provider.synthesize(payload);
    return parsed ? c.json(parsed) : c.json({ error: "service_failed" }, 502);
  });

  return app;
}

function personaRequest(body: Record<string, unknown>): ReturnType<typeof personaTurnPayload> | null {
  const round = body.round;
  const roundOne = round === 1 && hasExactKeys(body, ["factCard", "category", "reason", "persona", "round"]);
  const roundTwo = round === 2 && hasExactKeys(body, ["factCard", "category", "reason", "persona", "round", "ownSpeech", "otherSpeeches"]);
  if (!roundOne && !roundTwo) return null;
  if (!isFactCard(body.factCard) || !isPersona(body.persona) || !body.persona.enabled) return null;
  const category = cleanText(body.category, CATEGORY_MAX);
  const reason = cleanText(body.reason, REASON_MAX);
  if (!category || !reason) return null;
  if (round === 1) {
    return personaTurnPayload(body.factCard, category, reason, body.persona, [body.persona], 1);
  }
  if (typeof body.ownSpeech !== "string" || [...body.ownSpeech].length > 4000) return null;
  const speeches = speechList(body.otherSpeeches);
  if (!speeches) return null;
  return personaTurnPayload(body.factCard, category, reason, body.persona, [body.persona], 2, body.ownSpeech, speeches);
}

function synthesisRequest(body: Record<string, unknown>): ReturnType<typeof synthesisPayload> | null {
  if (!hasExactKeys(body, ["factCard", "category", "reason", "personas", "speeches"])) return null;
  if (!isFactCard(body.factCard) || !Array.isArray(body.personas) || body.personas.length > PERSONA_MAX_ENABLED) return null;
  const personas = body.personas.filter(isPersona);
  if (personas.length !== body.personas.length) return null;
  const category = cleanText(body.category, CATEGORY_MAX);
  const reason = cleanText(body.reason, REASON_MAX);
  const speeches = speechList(body.speeches);
  if (!category || !reason || !speeches) return null;
  return synthesisPayload(body.factCard, category, reason, personas, speeches);
}

function speechList(value: unknown): CitedSpeech[] | null {
  if (!Array.isArray(value) || value.length > PERSONA_MAX_ENABLED) return null;
  const speeches: CitedSpeech[] = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.personaId !== "string" || typeof item.name !== "string" || typeof item.text !== "string")
      return null;
    if ([...item.text].length > 4000 || [...item.name].length > PERSONA_TEXT_MAX) return null;
    speeches.push({ personaId: item.personaId, name: item.name, text: item.text });
  }
  return speeches;
}

async function readJson(c: {
  req: { header: (name: string) => string | undefined; text: () => Promise<string> };
}): Promise<Record<string, unknown> | null> {
  const contentType = c.req.header("content-type")?.split(";")[0]?.trim();
  if (contentType !== "application/json") return null;
  let raw = "";
  try {
    raw = await c.req.text();
  } catch {
    return null;
  }
  if (raw.length === 0 || raw.length > MAX_REQUEST_BYTES) return null;
  try {
    const value: unknown = JSON.parse(raw);
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > max) return null;
  return trimmed;
}
