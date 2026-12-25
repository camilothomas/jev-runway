import assert from "node:assert/strict";
import { test } from "node:test";
import { decide, SYSTEMONE_URL } from "../src/jev/client.js";
import { TICKET_QUESTIONS } from "../src/jev/questions.js";
import { redactSecrets } from "../src/jev/redact.js";

test("live mode falls back from SDK to systemone HTTP", async () => {
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url === SYSTEMONE_URL) {
      return new Response(
        JSON.stringify({
          id: "gen-dec-test",
          model: "typesafe/jev-1.16",
          provider: "TypeSafe",
          answers: {
            category: {
              type: "choice",
              choice: "technical",
              confidence: 0.7,
              probabilities: { billing: 0.1, technical: 0.8, account: 0.1, product: 0, other: 0 },
            },
            needs_escalation: { type: "noul", noul: 0.88 },
            urgency: {
              type: "score",
              score: 2.7,
              confidence: 0.8,
              probabilities: { "0": 0, "1": 0.05, "2": 0.2, "3": 0.75 },
              legend: { "0": "a", "1": "b", "2": "c", "3": "d" },
            },
          },
          usage: { input_tokens: 200, output_tokens: 40, cost: 0.000004 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }
    return new Response("nope", { status: 500 });
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("SDK transport blocked in test");
  }) as typeof fetch;

  try {
    const result = await decide(
      { state: "Checkout is blank", questions: TICKET_QUESTIONS },
      { apiKey: "test-key-not-real", fetch: fakeFetch },
    );
    assert.equal(result.mode, "live");
    assert.equal(result.transport, "systemone");
    assert.equal(result.answers.category?.type, "choice");
    assert.ok(calls.includes(SYSTEMONE_URL));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("redactSecrets strips key-looking values", () => {
  const redacted = redactSecrets("Authorization Bearer example-token-value and OPENROUTER_API_KEY=placeholder");
  assert.equal(redacted.includes("example-token-value"), false);
  assert.equal(redacted.includes("placeholder"), false);
});
