import { fetchWithRetry } from "./http.js";
import type { FetchLike, RuntimeEnv, Stage3Config } from "./types.js";

export type Stage3Client = {
  rewrite(userContent: string): Promise<string>;
};

export function resolveStage3ChatUrl(env: RuntimeEnv): string {
  return `https://api.runpod.ai/v2/${env.runpodEndpointId}/openai/v1/chat/completions`;
}

export function buildStage3Payload(
  userContent: string,
  stage3: Stage3Config,
  modelName: string,
) {
  const payload = {
    model: modelName,
    messages: [
      { role: "system", content: stage3.system_prompt },
      { role: "user", content: userContent },
    ],
    temperature: stage3.temperature,
    max_tokens: stage3.max_tokens,
  };
  const serialized = JSON.stringify(payload);
  if (
    serialized.includes("data:image/") ||
    serialized.includes("image_url") ||
    serialized.includes("image_data")
  ) {
    throw new Error("Stage 3 payload must be text-only");
  }
  return payload;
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

export function parseStage3Output(output: unknown): string {
  const completion = unwrapCompletion(output);
  if (typeof completion !== "object" || completion === null) {
    throw new Error("Stage 3 worker returned an unexpected payload");
  }
  const choices = (
    completion as { choices?: Array<{ message?: { content?: unknown } }> }
  ).choices;
  const content = choices?.[0]?.message?.content;
  if (typeof content !== "string" || content.trim() === "") {
    throw new Error("Stage 3 completion content was empty");
  }
  const trimmed = content.trim();
  const fenced = trimmed.match(/^```(?:\w+)?\s*([\s\S]*?)\s*```$/);
  return (fenced?.[1] ?? trimmed).trim();
}

export function createMockStage3Client(): Stage3Client {
  return {
    async rewrite(userContent: string): Promise<string> {
      const captionMatch = userContent.match(
        /detailed_caption:\n([\s\S]*?)(?:\n\nrouting_metadata:|\n\ntarget_attributes:|\n\npreserved_attributes:|\n\nReturn only the rewritten prompt text\.)/,
      );
      const caption = captionMatch?.[1]?.trim() || "catalog caption";
      return `[dry-run rewrite] ${caption}`;
    },
  };
}

export function createRunPodStage3Client(options: {
  env: RuntimeEnv;
  stage3: Stage3Config;
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}): Stage3Client {
  const fetchImpl = options.fetchImpl ?? fetch;
  const url = resolveStage3ChatUrl(options.env);

  return {
    async rewrite(userContent: string): Promise<string> {
      const payload = buildStage3Payload(
        userContent,
        options.stage3,
        options.env.vlmModelName,
      );
      const response = await fetchWithRetry(
        fetchImpl,
        url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.env.runpodApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(payload),
        },
        {
          label: "RunPod vLLM chat completions",
          ...(options.sleepImpl ? { sleepImpl: options.sleepImpl } : {}),
        },
      );
      const text = await response.text();
      if (!response.ok) {
        throw new Error(
          `RunPod vLLM chat completions failed with HTTP ${response.status}`,
        );
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error("RunPod vLLM chat completions returned non-JSON");
      }
      return parseStage3Output(parsed);
    },
  };
}
