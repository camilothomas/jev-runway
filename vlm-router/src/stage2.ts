import { assertNoSensitiveStage2Data, toStage2State } from "./sanitize.js";
import type {
  ChoiceAnswer,
  FetchLike,
  JevDecisions,
  NoulAnswer,
  RuntimeEnv,
  ScoreAnswer,
  Stage1Extraction,
  Stage2Config,
  Stage2State,
} from "./types.js";

export type Stage2Client = {
  decide(extraction: Stage1Extraction): Promise<JevDecisions>;
};

type DecisionsResponse = {
  answers?: Record<string, unknown>;
};

function asChoice(answer: unknown, label: string): ChoiceAnswer {
  if (typeof answer !== "object" || answer === null) {
    throw new Error(`Jev ${label} answer was missing`);
  }
  const record = answer as Record<string, unknown>;
  if (typeof record.choice !== "string") {
    throw new Error(`Jev ${label} answer did not include a choice`);
  }
  return {
    type: "choice",
    choice: record.choice,
    ...(typeof record.probabilities === "object" && record.probabilities
      ? { probabilities: record.probabilities as Record<string, number> }
      : {}),
    ...(typeof record.confidence === "number" ? { confidence: record.confidence } : {}),
  };
}

function asNoul(answer: unknown, label: string): NoulAnswer {
  if (typeof answer !== "object" || answer === null) {
    throw new Error(`Jev ${label} answer was missing`);
  }
  const record = answer as Record<string, unknown>;
  if (typeof record.noul !== "number") {
    throw new Error(`Jev ${label} answer did not include a noul probability`);
  }
  return { type: "noul", noul: record.noul };
}

function asScore(answer: unknown, label: string): ScoreAnswer {
  if (typeof answer !== "object" || answer === null) {
    throw new Error(`Jev ${label} answer was missing`);
  }
  const record = answer as Record<string, unknown>;
  if (typeof record.score !== "number") {
    throw new Error(`Jev ${label} answer did not include a score`);
  }
  return {
    type: "score",
    score: record.score,
    ...(typeof record.probabilities === "object" && record.probabilities
      ? { probabilities: record.probabilities as Record<string, number> }
      : {}),
    ...(typeof record.legend === "object" && record.legend
      ? { legend: record.legend as Record<string, string> }
      : {}),
    ...(typeof record.confidence === "number" ? { confidence: record.confidence } : {}),
  };
}

export function buildDecisionsRequest(
  model: string,
  state: Stage2State,
  questions: Record<string, unknown>,
) {
  assertNoSensitiveStage2Data(state);
  return { model, state, questions };
}

async function postDecisions(options: {
  fetchImpl: FetchLike;
  apiKey: string;
  body: unknown;
}): Promise<DecisionsResponse> {
  const response = await options.fetchImpl("https://openrouter.ai/api/v1/decisions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(options.body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`OpenRouter decisions failed with HTTP ${response.status}`);
  }
  try {
    return JSON.parse(text) as DecisionsResponse;
  } catch {
    throw new Error("OpenRouter decisions returned non-JSON");
  }
}

export function createJevStage2Client(options: {
  env: RuntimeEnv;
  stage2: Stage2Config;
  allowedFields: string[];
  fetchImpl?: FetchLike;
}): Stage2Client {
  const fetchImpl = options.fetchImpl ?? fetch;

  async function ask(
    state: Stage2State,
    questions: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const payload = buildDecisionsRequest(options.env.jevModel, state, questions);
    const serialized = JSON.stringify(payload);
    if (serialized.includes("detailed_caption") || serialized.includes("data:image/")) {
      throw new Error("Refusing to send caption or image data to Stage 2");
    }
    const result = await postDecisions({
      fetchImpl,
      apiKey: options.env.openrouterApiKey,
      body: payload,
    });
    if (!result.answers) {
      throw new Error("OpenRouter decisions response did not include answers");
    }
    return result.answers;
  }

  return {
    async decide(extraction: Stage1Extraction): Promise<JevDecisions> {
      const bucketState = toStage2State(extraction, options.allowedFields);
      const bucketAnswers = await ask(bucketState, {
        bucket: {
          type: "choice",
          instructions: options.stage2.bucket.instructions,
          criteria: options.stage2.bucket.criteria,
        },
      });
      const bucket = asChoice(bucketAnswers.bucket, "bucket");

      const secondPassState = toStage2State(extraction, options.allowedFields, {
        bucket: bucket.choice,
      });
      const secondPassQuestion: Record<string, unknown> = {
        type: "noul",
        instructions: options.stage2.second_pass.instructions,
      };
      if (options.stage2.second_pass.criteria) {
        secondPassQuestion.criteria = options.stage2.second_pass.criteria;
      }
      const secondPassAnswers = await ask(secondPassState, {
        second_pass: secondPassQuestion,
      });
      const second_pass = asNoul(secondPassAnswers.second_pass, "second_pass");

      const priorityState = toStage2State(extraction, options.allowedFields, {
        bucket: bucket.choice,
        second_pass_probability: second_pass.noul,
      });
      const priorityAnswers = await ask(priorityState, {
        priority: {
          type: "score",
          instructions: options.stage2.priority.instructions,
          criteria: options.stage2.priority.criteria,
        },
      });
      const priority = asScore(priorityAnswers.priority, "priority");

      return { bucket, second_pass, priority };
    },
  };
}
