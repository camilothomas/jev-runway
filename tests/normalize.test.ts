import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeAnswers, normalizeUsage } from "../src/jev/normalize.js";
import { TICKET_QUESTIONS } from "../src/jev/questions.js";

test("normalizeAnswers fills missing noul confidence", () => {
  const answers = normalizeAnswers(
    {
      category: {
        type: "choice",
        choice: "billing",
        confidence: 0.8,
        probabilities: { billing: 0.8, technical: 0.2, account: 0, product: 0, other: 0 },
      },
      needs_escalation: { type: "noul", noul: 0.9 },
      urgency: {
        type: "score",
        score: 2.4,
        confidence: 0.7,
        probabilities: { "0": 0, "1": 0.1, "2": 0.4, "3": 0.5 },
        legend: { "0": "a", "1": "b", "2": "c", "3": "d" },
      },
    },
    TICKET_QUESTIONS,
  );
  assert.equal(answers.needs_escalation?.type, "noul");
  if (answers.needs_escalation?.type === "noul") {
    assert.equal(answers.needs_escalation.noul, 0.9);
    assert.ok(answers.needs_escalation.confidence > 0.7);
  }
});

test("normalizeUsage reads token and cost fields", () => {
  const usage = normalizeUsage({ input_tokens: 120, output_tokens: 0, cost: 0.00001 });
  assert.deepEqual(usage, { input_tokens: 120, output_tokens: 0, cost: 0.00001 });
});
