import assert from "node:assert/strict";
import { test } from "node:test";
import { decide } from "../src/jev/client.js";
import { TICKET_QUESTIONS } from "../src/jev/questions.js";

test("demo mode is deterministic for the same ticket", async () => {
  const request = {
    state: "Our invoice shows two charges. Please refund the extra charge today.",
    questions: TICKET_QUESTIONS,
  };
  const first = await decide(request, { demo: true });
  const second = await decide(request, { demo: true });
  assert.equal(first.mode, "demo");
  assert.equal(first.transport, "demo");
  assert.deepEqual(first.answers, second.answers);
  assert.equal(first.answers.category?.type, "choice");
  assert.equal(first.answers.needs_escalation?.type, "noul");
  assert.equal(first.answers.urgency?.type, "score");
});

test("demo mode classifies a billing ticket as billing", async () => {
  const result = await decide(
    {
      state: "Duplicate charge on the December invoice. Please refund us.",
      questions: TICKET_QUESTIONS,
    },
    { demo: true },
  );
  assert.equal(result.answers.category?.type, "choice");
  if (result.answers.category?.type === "choice") {
    assert.equal(result.answers.category.choice, "billing");
  }
});

test("demo mode classifies a password ticket as account", async () => {
  const result = await decide(
    {
      state: "I requested a password reset twice this morning. The email never arrives.",
      questions: TICKET_QUESTIONS,
    },
    { demo: true },
  );
  assert.equal(result.answers.category?.type, "choice");
  if (result.answers.category?.type === "choice") {
    assert.equal(result.answers.category.choice, "account");
  }
});

