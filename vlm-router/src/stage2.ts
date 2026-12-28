import { assertNoSensitiveStage2Data, toStage2State } from "./sanitize.js";
import { createOpenJevStage2Client } from "./stage2-openjev.js";
import { createVllmLogprobsStage2Client } from "./stage2-vllm.js";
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

export function toJevQuestion(question: Stage2QuestionConfig): Record<string, unknown> {
  const payload: Record<string, unknown> = {
    type: question.type,
    instructions: question.instructions,
  };
  if (question.criteria) {
    payload.criteria = question.criteria;
  }
  return payload;
}

export function parseJevAnswer(
  question: Stage2QuestionConfig,
  answer: unknown,
  label: string,
): JevAnswer {
  if (question.type === "choice") return asChoice(answer, label);
  if (question.type === "noul") return asNoul(answer, label);
  return asScore(answer, label);
}

export function buildDecisionsRequest(
  model: string,
  state: Stage2State,
  questions: Record<string, unknown>,
) {
  assertNoSensitiveStage2Data(state);
  if ("detailed_caption" in state) {
    throw new Error("OpenRouter Stage 2 must never include detailed_caption");
  }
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
  const apiKey = options.env.openrouterApiKey;
  if (!apiKey) {
    throw new Error("Missing required environment variable: OPENROUTER_API_KEY");
  }
  const openrouterApiKey: string = apiKey;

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
      apiKey: openrouterApiKey,
      body: payload,
    });
    if (!result.answers) {
      throw new Error("OpenRouter decisions response did not include answers");
    }
    return result.answers;
  }

  async function decideQuestion(
    extraction: Stage1Extraction,
    questionId: string,
    question: Stage2QuestionConfig,
    previous: JevDecisions,
  ): Promise<JevAnswer> {
    const extras =
      Object.keys(previous).length > 0 ? { previous_decisions: { ...previous } } : {};
    const state = toStage2State(extraction, options.allowedFields, extras, {
      allowCaption: false,
    });
    const answers = await ask(state, {
      [questionId]: toJevQuestion(question),
    });
    return parseJevAnswer(question, answers[questionId], questionId);
  }

  return {
    async decide(extraction: Stage1Extraction): Promise<JevDecisions> {
      const entries = Object.entries(options.stage2.questions);
      if (options.stage2.execution === "concurrent") {
        const decisions: JevDecisions = {};
        const answers = await Promise.all(
          entries.map(async ([questionId, question]) => {
            const answer = await decideQuestion(extraction, questionId, question, {});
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
          questionId,
          question,
          decisions,
        );
      }
      return decisions;
    },
  };
}

export function createStage2Client(options: {
  env: RuntimeEnv;
  stage2: Stage2Config;
  allowedFields: string[];
  fetchImpl?: FetchLike;
}): Stage2Client {
  if (options.stage2.provider === "openrouter") {
    return createJevStage2Client(options);
  }
  if (options.stage2.provider === "openjev") {
    return createOpenJevStage2Client(options);
  }
  return createVllmLogprobsStage2Client(options);
}
