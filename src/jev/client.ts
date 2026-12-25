import { TypeSafeClient } from "@typesafe-ai/sdk";
import { demoDecide } from "./demo.js";
import { normalizeAnswers, normalizeUsage } from "./normalize.js";
import { publicErrorMessage } from "./redact.js";
import type {
  DecideOptions,
  JevDecisionRequest,
  JevDecisionResult,
  JevMode,
  JevQuestions,
  JevState,
  JevTransport,
} from "./types.js";

export const OPENROUTER_BASE_URL = "https://openrouter.ai/api";
export const SYSTEMONE_URL = "https://openrouter.ai/api/v1/systemone";
export const DECISIONS_URL = "https://openrouter.ai/api/v1/decisions";
export const DEFAULT_JEV_MODEL = "typesafe/jev-1.16";

export function resolveModel(explicit?: string): string {
  const fromEnv = process.env.JEV_MODEL?.trim();
  return explicit?.trim() || fromEnv || DEFAULT_JEV_MODEL;
}

export function resolveApiKey(explicit?: string): string | undefined {
  const key = explicit ?? process.env.OPENROUTER_API_KEY;
  const trimmed = key?.trim();
  return trimmed ? trimmed : undefined;
}

export function resolveMode(options: DecideOptions = {}): JevMode {
  if (options.demo) return "demo";
  return resolveApiKey(options.apiKey) ? "live" : "demo";
}

export function modeLabel(mode: JevMode): string {
  return mode === "live" ? "Live Jev (OpenRouter)" : "Demo Mode";
}

/**
 * Run typed Jev questions against OpenRouter, or Demo Mode when no key is set.
 * Live path: `@typesafe-ai/sdk` → POST /v1/systemone → POST /v1/decisions.
 */
export async function decide(
  request: JevDecisionRequest,
  options: DecideOptions = {},
): Promise<JevDecisionResult> {
  validateRequest(request);
  const started = Date.now();
  const model = resolveModel(request.model ?? options.model);
  const mode = resolveMode(options);

  if (mode === "demo") {
    const demo = demoDecide({ ...request, model });
    return {
      mode,
      transport: "demo",
      model: `${model} (demo)`,
      answers: demo.answers,
      usage: demo.usage,
      latencyMs: Date.now() - started,
      raw: {
        mode: "demo",
        note: "Deterministic Demo Mode. Set OPENROUTER_API_KEY for Live Jev (OpenRouter).",
        answers: demo.answers,
        usage: demo.usage,
      },
    };
  }

  const apiKey = resolveApiKey(options.apiKey);
  if (!apiKey) {
    throw new Error("Live Jev Mode requires OPENROUTER_API_KEY");
  }

  const errors: string[] = [];

  try {
    const sdkResult = await callSdk(request, apiKey, model);
    return finishLive(sdkResult, request.questions, model, "sdk", started);
  } catch (error) {
    errors.push(`sdk: ${publicErrorMessage(error)}`);
  }

  try {
    const systemOne = await callHttp(SYSTEMONE_URL, request, apiKey, model, options.fetch);
    return finishLive(systemOne, request.questions, model, "systemone", started);
  } catch (error) {
    errors.push(`systemone: ${publicErrorMessage(error)}`);
  }

  try {
    const decisions = await callHttp(DECISIONS_URL, request, apiKey, model, options.fetch);
    return finishLive(decisions, request.questions, model, "decisions", started);
  } catch (error) {
    errors.push(`decisions: ${publicErrorMessage(error)}`);
  }

  throw new Error(`Live Jev request failed (${errors.join("; ")})`);
}

async function callSdk(
  request: JevDecisionRequest,
  apiKey: string,
  model: string,
): Promise<Record<string, unknown>> {
  const client = new TypeSafeClient({
    apiKey,
    baseURL: OPENROUTER_BASE_URL,
    defaultModel: model,
    compression: false,
    timeout: 30_000,
    logLevel: "off",
    defaultHeaders: {
      "HTTP-Referer": "https://github.com/camilothomas/jev-runway",
      "X-Title": "Jev Runway",
    },
  });

  const result = await client.systemOne({
    state: request.state as never,
    questions: request.questions as never,
    model,
  });

  return result as unknown as Record<string, unknown>;
}

async function callHttp(
  url: string,
  request: JevDecisionRequest,
  apiKey: string,
  model: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Record<string, unknown>> {
  const response = await fetchImpl(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
      "HTTP-Referer": "https://github.com/camilothomas/jev-runway",
      "X-Title": "Jev Runway",
    },
    body: JSON.stringify({
      model,
      state: request.state,
      questions: request.questions,
    }),
  });

  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`OpenRouter returned non-JSON (${response.status})`);
  }

  if (!response.ok) {
    const message = extractHttpError(parsed) ?? `OpenRouter HTTP ${response.status}`;
    throw new Error(message);
  }

  if (!parsed || typeof parsed !== "object") {
    throw new Error("OpenRouter returned an empty body");
  }
  return parsed as Record<string, unknown>;
}

function finishLive(
  raw: Record<string, unknown>,
  questions: JevQuestions,
  requestedModel: string,
  transport: JevTransport,
  started: number,
): JevDecisionResult {
  return {
    mode: "live",
    transport,
    model: typeof raw.model === "string" ? raw.model : requestedModel,
    answers: normalizeAnswers(raw.answers, questions),
    usage: normalizeUsage(raw.usage),
    latencyMs: Date.now() - started,
    id: typeof raw.id === "string" ? raw.id : undefined,
    provider: typeof raw.provider === "string" ? raw.provider : undefined,
    raw,
  };
}

function validateRequest(request: JevDecisionRequest): void {
  if (request.state == null || request.state === "") {
    throw new Error("State is required");
  }
  if (!request.questions || Object.keys(request.questions).length === 0) {
    throw new Error("At least one question is required");
  }
  const encoded = JSON.stringify(request.state);
  if (encoded.length > 32_000) {
    throw new Error("State is too large");
  }
}

function extractHttpError(parsed: unknown): string | undefined {
  if (!parsed || typeof parsed !== "object") return undefined;
  const error = (parsed as { error?: unknown }).error;
  if (typeof error === "string") return error;
  if (error && typeof error === "object" && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return undefined;
}

export function ticketState(row: Record<string, string>): JevState {
  return {
    ticket_id: row.ticket_id ?? "",
    channel: row.channel ?? "",
    customer_tier: row.customer_tier ?? "",
    subject: row.subject ?? "",
    body: row.body ?? "",
  };
}
