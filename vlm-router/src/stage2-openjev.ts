import { fetchWithRetry, sleep } from "./http.js";
import {
  buildOpenJevPrompt,
  calibrateNoul,
  choiceConfidence,
  extractOpenJevLogprobs,
  instructionsForQuestion,
  maybeRepeatPrompt,
  optionsForQuestion,
  readoutProbabilities,
  round4,
  scoreConfidence,
} from "./openjev.js";
import { toStage2State } from "./sanitize.js";
import type {
  ChoiceAnswer,
  FetchLike,
  JevAnswer,
  JevDecisions,
  NoulAnswer,
  RuntimeEnv,
  ScoreAnswer,
  Stage1Extraction,
  Stage2Config,
  Stage2QuestionConfig,
} from "./types.js";

type Stage2Client = {
  decide(extraction: Stage1Extraction): Promise<JevDecisions>;
};

const TERMINAL_FAILURES = new Set(["FAILED", "CANCELLED", "TIMED_OUT"]);

function resolveEndpointId(stage2: Stage2Config, env: RuntimeEnv): string | undefined {
  return stage2.openjev_endpoint_id || stage2.endpoint_id || env.openjevEndpointId;
}

export function resolveOpenJevChatUrl(stage2: Stage2Config, env: RuntimeEnv): string {
  if (stage2.base_url) {
    const trimmed = stage2.base_url.replace(/\/+$/, "");
    return trimmed.endsWith("/chat/completions")
      ? trimmed
      : `${trimmed}/chat/completions`;
  }
  const endpointId = resolveEndpointId(stage2, env);
  if (!endpointId) {
    throw new Error("Missing OpenJev endpoint id");
  }
  return `https://api.runpod.ai/v2/${endpointId}/openai/v1/chat/completions`;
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

function toAnswer(
  question: Stage2QuestionConfig,
  options: ReturnType<typeof optionsForQuestion>,
  probabilities: number[],
): JevAnswer {
  if (question.type === "choice") {
    let winner = 0;
    for (let i = 1; i < probabilities.length; i += 1) {
      if ((probabilities[i] ?? 0) > (probabilities[winner] ?? 0)) winner = i;
    }
    const mapped: Record<string, number> = {};
    options.forEach((option, index) => {
      mapped[option.key] = round4(probabilities[index] ?? 0);
    });
    const answer: ChoiceAnswer = {
      type: "choice",
      choice: options[winner]!.key,
      probabilities: mapped,
      confidence: round4(choiceConfidence(probabilities)),
    };
    return answer;
  }
  if (question.type === "noul") {
    const answer: NoulAnswer = {
      type: "noul",
      noul: calibrateNoul(probabilities[0] ?? 0),
    };
    return answer;
  }
  const legend: Record<string, string> = {};
  const mapped: Record<string, number> = {};
  let score = 0;
  question.criteria.forEach((level, index) => {
    legend[String(index)] = level;
    mapped[String(index)] = round4(probabilities[index] ?? 0);
    score += index * (probabilities[index] ?? 0);
  });
  const answer: ScoreAnswer = {
    type: "score",
    score: round4(score),
    probabilities: mapped,
    legend,
    confidence: round4(scoreConfidence(probabilities)),
  };
  return answer;
}

export function createOpenJevStage2Client(options: {
  env: RuntimeEnv;
  stage2: Stage2Config;
  allowedFields: string[];
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}): Stage2Client {
  const fetchImpl = options.fetchImpl ?? fetch;
  const sleepImpl = options.sleepImpl ?? sleep;
  const allowCaption =
    options.stage2.provider === "openjev" && options.stage2.include_caption;
  const url = resolveOpenJevChatUrl(options.stage2, options.env);
  const model = options.stage2.model ?? "qwen";
  const endpointId = resolveEndpointId(options.stage2, options.env);

  async function pollJob(jobId: string): Promise<unknown> {
    if (!endpointId) {
      throw new Error("OpenJev async warmup requires an endpoint id");
    }
    const deadline = Date.now() + 10 * 60 * 1000;
    let delay = 2000;
    while (Date.now() < deadline) {
      const response = await fetchImpl(
        `https://api.runpod.ai/v2/${endpointId}/status/${jobId}`,
        {
          method: "GET",
          headers: {
            Authorization: `Bearer ${options.env.runpodApiKey}`,
            "Content-Type": "application/json",
          },
        },
      );
      const body = (await response.json()) as {
        status?: string;
        output?: unknown;
      };
      if (body.status === "COMPLETED") return unwrapCompletion(body.output);
      if (TERMINAL_FAILURES.has(body.status ?? "")) {
        throw new Error(`OpenJev job ${jobId} ended with status ${body.status}`);
      }
      await sleepImpl(delay);
      delay = Math.min(Math.round(delay * 1.5), 8000);
    }
    throw new Error(`OpenJev job ${jobId} timed out during cold-start warmup`);
  }

  async function completeViaAsync(body: unknown): Promise<unknown> {
    if (!endpointId) {
      throw new Error("OpenJev async warmup requires an endpoint id");
    }
    const response = await fetchImpl(`https://api.runpod.ai/v2/${endpointId}/run`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.env.runpodApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input: {
          openai_route: "/v1/chat/completions",
          openai_input: body,
        },
      }),
    });
    const submitted = (await response.json()) as {
      id?: string;
      status?: string;
      output?: unknown;
    };
    if (!submitted.id) {
      throw new Error("OpenJev warmup run did not return a job id");
    }
    if (submitted.status === "COMPLETED") {
      return unwrapCompletion(submitted.output);
    }
    return pollJob(submitted.id);
  }

  async function complete(body: unknown): Promise<unknown> {
    try {
      const response = await fetchWithRetry(
        fetchImpl,
        url,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${options.env.runpodApiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(90_000),
        },
        {
          label: "OpenJev chat completions",
          sleepImpl,
        },
      );
      const text = await response.text();
      if (response.ok) {
        try {
          return JSON.parse(text);
        } catch {
          throw new Error("OpenJev chat completions returned non-JSON");
        }
      }
      if ([408, 502, 503, 504].includes(response.status) && endpointId) {
        return completeViaAsync(body);
      }
      throw new Error(`OpenJev chat completions failed with HTTP ${response.status}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const timedOut =
        message.toLowerCase().includes("timeout") ||
        message.toLowerCase().includes("aborted") ||
        message.toLowerCase().includes("fetch failed");
      if (timedOut && endpointId) {
        return completeViaAsync(body);
      }
      throw error;
    }
  }

  async function decideQuestion(
    extraction: Stage1Extraction,
    question: Stage2QuestionConfig,
    previous: JevDecisions,
  ): Promise<JevAnswer> {
    const extras =
      Object.keys(previous).length > 0 ? { previous_decisions: { ...previous } } : {};
    const state = toStage2State(extraction, options.allowedFields, extras, {
      allowCaption,
    });
    if (JSON.stringify(state).includes("data:image/")) {
      throw new Error("Refusing to send image data to Stage 2");
    }
    const labeled = optionsForQuestion(question);
    const prompt = maybeRepeatPrompt(
      buildOpenJevPrompt(state, instructionsForQuestion(question), labeled),
      options.stage2.openjev_repeat,
    );
    const tokenIds = labeled.map((option) => option.tokenId);
    const payload = await complete({
      model,
      messages: [{ role: "user", content: prompt }],
      max_tokens: 1,
      temperature: 0,
      logprobs: true,
      allowed_token_ids: tokenIds,
      logprob_token_ids: tokenIds,
      return_tokens_as_token_ids: true,
      chat_template_kwargs: { enable_thinking: false },
    });
    const probabilities = readoutProbabilities(
      extractOpenJevLogprobs(payload),
      labeled,
      options.stage2.openjev_temperature,
    );
    return toAnswer(question, labeled, probabilities);
  }

  return {
    async decide(extraction: Stage1Extraction): Promise<JevDecisions> {
      const entries = Object.entries(options.stage2.questions);
      if (options.stage2.execution === "concurrent") {
        const decisions: JevDecisions = {};
        const answers = await Promise.all(
          entries.map(async ([questionId, question]) => {
            const answer = await decideQuestion(extraction, question, {});
            return [questionId, answer] as const;
          }),
        );
        for (const [questionId, answer] of answers) {
          decisions[questionId] = answer;
        }
        return decisions;
      }

      const decisions: JevDecisions = {};
      for (const [questionId, question] of entries) {
        decisions[questionId] = await decideQuestion(
          extraction,
          question,
          decisions,
        );
      }
      return decisions;
    },
  };
}
