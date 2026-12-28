import { fetchWithRetry } from "./http.js";
import {
  argmaxKey,
  averageProbabilityMaps,
  buildOptionOrderings,
  extractTopLogprobs,
  optionLetters,
  probabilitiesFromTopLogprobs,
  type LabeledOption,
} from "./logprobs.js";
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
  Stage2State,
} from "./types.js";

type Stage2Client = {
  decide(extraction: Stage1Extraction): Promise<JevDecisions>;
};

function labeledOptions(question: Stage2QuestionConfig): LabeledOption[] {
  if (question.type === "choice") {
    const entries = Object.entries(question.criteria);
    const letters = optionLetters(entries.length);
    return entries.map(([key, description], index) => ({
      letter: letters[index]!,
      key,
      description,
    }));
  }
  if (question.type === "noul") {
    return [
      {
        letter: "A",
        key: "true",
        description: question.criteria?.true ?? "Yes",
      },
      {
        letter: "B",
        key: "false",
        description: question.criteria?.false ?? "No",
      },
    ];
  }
  const letters = optionLetters(question.criteria.length);
  return question.criteria.map((description, index) => ({
    letter: letters[index]!,
    key: String(index),
    description,
  }));
}

export function resolveVllmChatUrl(stage2: Stage2Config, env: RuntimeEnv): string {
  if (stage2.base_url) {
    const trimmed = stage2.base_url.replace(/\/+$/, "");
    return trimmed.endsWith("/chat/completions")
      ? trimmed
      : `${trimmed}/chat/completions`;
  }
  const endpointId = stage2.endpoint_id ?? env.runpodEndpointId;
  return `https://api.runpod.ai/v2/${endpointId}/openai/v1/chat/completions`;
}

export function buildLogprobsPrompt(
  state: Stage2State,
  questionId: string,
  question: Stage2QuestionConfig,
  options: LabeledOption[],
): string {
  const optionLines = options
    .map((option) => `${option.letter}. ${option.key}: ${option.description}`)
    .join("\n");
  return [
    "You are a calibrated decision engine.",
    "Read the state and reply with exactly one option letter and nothing else.",
    "",
    `Question id: ${questionId}`,
    `Question type: ${question.type}`,
    `Instructions: ${question.instructions}`,
    "",
    "Options:",
    optionLines,
    "",
    "State:",
    JSON.stringify(state, null, 2),
  ].join("\n");
}

function remapLetterProbabilities(
  letterProbabilities: Record<string, number>,
  presented: LabeledOption[],
): Record<string, number> {
  const remapped: Record<string, number> = {};
  for (const option of presented) {
    remapped[option.key] = letterProbabilities[option.letter] ?? 0;
  }
  return remapped;
}

function toAnswer(
  question: Stage2QuestionConfig,
  probabilities: Record<string, number>,
): JevAnswer {
  if (question.type === "choice") {
    const choice = argmaxKey(probabilities);
    const answer: ChoiceAnswer = {
      type: "choice",
      choice,
      probabilities,
      confidence: probabilities[choice] ?? 0,
    };
    return answer;
  }
  if (question.type === "noul") {
    const answer: NoulAnswer = {
      type: "noul",
      noul: probabilities.true ?? 0,
    };
    return answer;
  }
  const legend: Record<string, string> = {};
  question.criteria.forEach((level, index) => {
    legend[String(index)] = level;
  });
  let score = 0;
  for (const [key, probability] of Object.entries(probabilities)) {
    score += Number(key) * probability;
  }
  const winner = argmaxKey(probabilities);
  const answer: ScoreAnswer = {
    type: "score",
    score,
    probabilities,
    legend,
    confidence: probabilities[winner] ?? 0,
  };
  return answer;
}

export function createVllmLogprobsStage2Client(options: {
  env: RuntimeEnv;
  stage2: Stage2Config;
  allowedFields: string[];
  fetchImpl?: FetchLike;
  sleepImpl?: (ms: number) => Promise<void>;
}): Stage2Client {
  const fetchImpl = options.fetchImpl ?? fetch;
  const allowCaption =
    options.stage2.provider === "vllm-logprobs" && options.stage2.include_caption;
  const url = resolveVllmChatUrl(options.stage2, options.env);
  const model = options.stage2.model ?? options.env.vlmModelName;

  async function readOnce(
    state: Stage2State,
    questionId: string,
    question: Stage2QuestionConfig,
    presented: LabeledOption[],
  ): Promise<Record<string, number>> {
    const letters = presented.map((option) => option.letter);
    const response = await fetchWithRetry(
      fetchImpl,
      url,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.env.runpodApiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: "system",
              content:
                "Answer with a single option letter. Do not explain the choice.",
            },
            {
              role: "user",
              content: buildLogprobsPrompt(state, questionId, question, presented),
            },
          ],
          max_tokens: 1,
          temperature: 0,
          logprobs: true,
          top_logprobs: 20,
        }),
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
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new Error("RunPod vLLM chat completions returned non-JSON");
    }
    const letterProbabilities = probabilitiesFromTopLogprobs(
      extractTopLogprobs(payload),
      letters,
      options.stage2.calibration_temperature,
    );
    return remapLetterProbabilities(letterProbabilities, presented);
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
      allowCaption,
    });
    const serialized = JSON.stringify(state);
    if (serialized.includes("data:image/")) {
      throw new Error("Refusing to send image data to Stage 2");
    }
    const baseOptions = labeledOptions(question);
    const orderings = buildOptionOrderings(
      baseOptions.length,
      options.stage2.shuffle_reads,
    );
    const reads: Array<Record<string, number>> = [];
    for (const ordering of orderings) {
      const presented = ordering.map((optionIndex, letterIndex) => ({
        ...baseOptions[optionIndex]!,
        letter: baseOptions[letterIndex]!.letter,
      }));
      reads.push(await readOnce(state, questionId, question, presented));
    }
    return toAnswer(question, averageProbabilityMaps(reads));
  }

  return {
    async decide(extraction: Stage1Extraction): Promise<JevDecisions> {
      const entries = Object.entries(options.stage2.questions);
      if (options.stage2.execution === "concurrent") {
        const decisions: JevDecisions = {};
        const answers = await Promise.all(
          entries.map(async ([questionId, question]) => {
            const answer = await decideQuestion(
              extraction,
              questionId,
              question,
              {},
            );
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
