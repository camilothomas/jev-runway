import type { Stage1Client } from "./stage1.js";
import type { Stage2Client } from "./stage2.js";
import { toStage2State } from "./sanitize.js";
import type {
  JevAnswer,
  JevDecisions,
  Stage1Extraction,
  Stage2QuestionConfig,
} from "./types.js";

export const MOCK_CAPTION =
  "A small square sample image with a muted blue-gray gradient and no distinct subject.";

export function mockExtraction(allowedFields: string[]): Stage1Extraction {
  const routing_metadata: Record<string, unknown> = {};
  for (const field of allowedFields) {
    routing_metadata[field] =
      field === "tags" ? ["sample", "gradient", "abstract"] : `sample-${field}`;
  }
  return {
    detailed_caption: MOCK_CAPTION,
    routing_metadata,
  };
}

function mockAnswer(question: Stage2QuestionConfig): JevAnswer {
  if (question.type === "choice") {
    const keys = Object.keys(question.criteria);
    const choice = keys.includes("review") ? "review" : (keys[0] ?? "review");
    const probabilities: Record<string, number> = {};
    const share = keys.length > 0 ? 1 / keys.length : 1;
    for (const key of keys) probabilities[key] = Number(share.toFixed(2));
    if (choice in probabilities) probabilities[choice] = 0.61;
    return {
      type: "choice",
      choice,
      probabilities,
      confidence: 0.54,
    };
  }
  if (question.type === "noul") {
    return { type: "noul", noul: 0.73 };
  }
  const lastIndex = Math.max(question.criteria.length - 1, 0);
  const score = Math.min(2.1, lastIndex);
  const legend: Record<string, string> = {};
  question.criteria.forEach((level, index) => {
    legend[String(index)] = level;
  });
  return {
    type: "score",
    score,
    legend,
    confidence: 0.48,
  };
}

export function mockDecisions(
  questions: Record<string, Stage2QuestionConfig>,
): JevDecisions {
  const decisions: JevDecisions = {};
  for (const [questionId, question] of Object.entries(questions)) {
    decisions[questionId] = mockAnswer(question);
  }
  return decisions;
}

export const MOCK_DECISIONS: JevDecisions = {
  bucket: {
    type: "choice",
    choice: "review",
    probabilities: { archive: 0.12, feature: 0.18, review: 0.61, skip: 0.09 },
    confidence: 0.54,
  },
  second_pass: { type: "noul", noul: 0.73 },
  priority: {
    type: "score",
    score: 2.1,
    legend: {
      "0": "Lowest priority; handle only if capacity remains.",
      "1": "Low priority.",
      "2": "Normal priority.",
      "3": "High priority.",
      "4": "Highest priority; handle first.",
    },
    probabilities: { "0": 0.05, "1": 0.15, "2": 0.5, "3": 0.22, "4": 0.08 },
    confidence: 0.48,
  },
};

export function createMockStage1Client(allowedFields: string[]): Stage1Client {
  return {
    async extract() {
      return mockExtraction(allowedFields);
    },
  };
}

export function createMockStage2Client(
  allowedFields: string[],
  questions: Record<string, Stage2QuestionConfig>,
  onState?: (state: unknown) => void,
): Stage2Client {
  return {
    async decide(extraction) {
      const state = toStage2State(extraction, allowedFields);
      onState?.(state);
      return mockDecisions(questions);
    },
  };
}
