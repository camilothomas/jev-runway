import type { Stage1Client } from "./stage1.js";
import type { Stage2Client } from "./stage2.js";
import { toStage2State } from "./sanitize.js";
import type { JevDecisions, Stage1Extraction } from "./types.js";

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
  onState?: (state: unknown) => void,
): Stage2Client {
  return {
    async decide(extraction) {
      const state = toStage2State(extraction, allowedFields);
      onState?.(state);
      return MOCK_DECISIONS;
    },
  };
}
