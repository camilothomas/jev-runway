import { buildStage1JsonSchema } from "./schema.js";
import { parseStage1Extraction } from "./sanitize.js";
import type {
  EncodedImage,
  FetchLike,
  RuntimeEnv,
  Stage1Config,
  Stage1Extraction,
} from "./types.js";

const TERMINAL_FAILURES = new Set(["FAILED", "CANCELLED", "TIMED_OUT"]);
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const INITIAL_POLL_MS = 1000;
const MAX_POLL_MS = 5000;

export type Stage1Client = {
  extract(image: EncodedImage): Promise<Stage1Extraction>;
};

type RunPodJob = {
  id?: string;
  status?: string;
  output?: unknown;
  error?: unknown;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function authHeaders(apiKey: string): HeadersInit {
  return {
    Authorization: `Bearer ${apiKey}`,
    "Content-Type": "application/json",
  };
}

export function buildStage1Payload(
  image: EncodedImage,
  stage1: Stage1Config,
  modelName: string,
) {
  return {
    input: {
      openai_route: "/v1/chat/completions",
      openai_input: {
        model: modelName,
        messages: [
          { role: "system", content: stage1.system_prompt },
          {
            role: "user",
            content: [
              { type: "text", text: stage1.user_prompt },
              { type: "image_url", image_url: { url: image.dataUri } },
            ],
          },
        ],
        response_format: {
          type: "json_schema",
          json_schema: buildStage1JsonSchema(stage1),
        },
        temperature: stage1.temperature,
        max_tokens: stage1.max_tokens,
      },
    },
  };
}

function unwrapCompletion(output: unknown): unknown {
  if (Array.isArray(output) && output.length > 0) {
    return unwrapCompletion(output[output.length - 1]);
  }
  if (typeof output === "object" && output !== null) {
    const record = output as Record<string, unknown>;
    if (Array.isArray(record.choices)) return record;
    if ("output" in record) return unwrapCompletion(record.output);
    if ("openai_output" in record) return unwrapCompletion(record.openai_output);
  }
  return output;
}

function parseJsonContent(content: unknown): unknown {
  if (typeof content === "object" && content !== null) return content;
  if (typeof content !== "string") {
    throw new Error("Stage 1 completion content was empty");
  }
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return JSON.parse(fenced?.[1] ?? trimmed);
}

export function parseStage1Output(
  output: unknown,
  allowedFields: string[],
): Stage1Extraction {
  const completion = unwrapCompletion(output);
  if (typeof completion !== "object" || completion === null) {
    throw new Error("Stage 1 worker returned an unexpected payload");
  }
  const choices = (completion as { choices?: Array<{ message?: { content?: unknown } }> })
    .choices;
  const content = choices?.[0]?.message?.content;
  return parseStage1Extraction(parseJsonContent(content), allowedFields);
}

async function readJson(response: Response, label: string): Promise<unknown> {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${label} failed with HTTP ${response.status}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} returned non-JSON`);
  }
}

export function createRunPodStage1Client(options: {
  env: RuntimeEnv;
  stage1: Stage1Config;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): Stage1Client {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const allowedFields = Object.keys(options.stage1.routing_metadata_fields);
  const baseUrl = `https://api.runpod.ai/v2/${options.env.runpodEndpointId}`;

  async function poll(jobId: string): Promise<unknown> {
    const deadline = Date.now() + timeoutMs;
    let delay = INITIAL_POLL_MS;
    while (Date.now() < deadline) {
      const response = await fetchImpl(`${baseUrl}/status/${jobId}`, {
        method: "GET",
        headers: authHeaders(options.env.runpodApiKey),
      });
      const body = (await readJson(response, "RunPod status")) as RunPodJob;
      const status = body.status ?? "";
      if (status === "COMPLETED") {
        return body.output;
      }
      if (TERMINAL_FAILURES.has(status)) {
        throw new Error(`RunPod job ${jobId} ended with status ${status}`);
      }
      await sleep(delay);
      delay = Math.min(Math.round(delay * 1.5), MAX_POLL_MS);
    }
    throw new Error(`RunPod job ${jobId} timed out after ${timeoutMs}ms`);
  }

  return {
    async extract(image: EncodedImage): Promise<Stage1Extraction> {
      const response = await fetchImpl(`${baseUrl}/run`, {
        method: "POST",
        headers: authHeaders(options.env.runpodApiKey),
        body: JSON.stringify(
          buildStage1Payload(image, options.stage1, options.env.vlmModelName),
        ),
      });
      const submitted = (await readJson(response, "RunPod run")) as RunPodJob;
      if (!submitted.id) {
        throw new Error("RunPod run response did not include a job id");
      }
      const output =
        submitted.status === "COMPLETED"
          ? submitted.output
          : await poll(submitted.id);
      return parseStage1Output(output, allowedFields);
    },
  };
}
