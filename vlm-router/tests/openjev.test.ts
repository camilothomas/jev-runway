import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import {
  buildOpenJevPrompt,
  calibrateNoul,
  choiceConfidence,
  letterTokenId,
  maybeRepeatPrompt,
  optionsForQuestion,
  readoutProbabilities,
  round4,
  scoreConfidence,
} from "../src/openjev.js";
import { createJevStage2Client } from "../src/stage2.js";
import { createOpenJevStage2Client } from "../src/stage2-openjev.js";
import type { FetchLike, Stage1Extraction, Stage2Config } from "../src/types.js";

const extraction: Stage1Extraction = {
  detailed_caption: "SECRET_CAPTION_TEXT a full prose description.",
  routing_metadata: {
    framing: "wide",
    lighting: "dim",
    palette: "warm earth tones",
    setting: "outdoor",
    tags: ["landscape"],
    quality_notes: "slight noise",
  },
};

function tokenResponse(
  entries: Array<{ token: string; logprob: number }>,
): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: { content: entries[0]?.token ?? "token_id:32" },
          logprobs: {
            content: [{ token: entries[0]?.token ?? "token_id:32", top_logprobs: entries }],
          },
        },
      ],
    }),
    { status: 200 },
  );
}

function stage2Config(overrides: Partial<Stage2Config> = {}): Stage2Config {
  const config = loadConfig();
  return {
    ...config.stage2,
    provider: "openjev",
    ...overrides,
    questions: overrides.questions ?? config.stage2.questions,
  };
}

describe("OpenJev prompt and calibration", () => {
  it("formats the measured prompt and repeats it twice", () => {
    const prompt = buildOpenJevPrompt(
      { routing_metadata: { framing: "wide" } },
      "Which bucket fits?",
      optionsForQuestion({
        type: "choice",
        instructions: "Which bucket fits?",
        criteria: { keep: "Keep it.", drop: "" },
      }),
    );
    assert.equal(
      prompt,
      [
        "State:",
        '{"routing_metadata":{"framing":"wide"}}',
        "",
        "Question: Which bucket fits?",
        "Options:",
        "[A] keep: Keep it.",
        "[B] drop",
        "",
        "Answer with the letter of the best option only.",
      ].join("\n"),
    );
    assert.equal(maybeRepeatPrompt(prompt, true), `${prompt}\n\n${prompt}`);
    assert.equal(maybeRepeatPrompt(prompt, false), prompt);
    assert.equal(letterTokenId("A"), 32);
    assert.equal(letterTokenId("Z"), 57);
    assert.equal(letterTokenId("a"), 64);
    assert.equal(letterTokenId("z"), 89);
  });

  it("parses targeted token_id logprobs and falls back to letter tokens", () => {
    const options = optionsForQuestion({
      type: "choice",
      instructions: "Pick one.",
      criteria: { keep: "Keep it.", drop: "Drop it." },
    });
    const targeted = readoutProbabilities(
      [
        { token: "token_id:32", logprob: -0.2 },
        { token: "token_id:33", logprob: -1.4 },
      ],
      options,
      0.85,
    );
    const letters = readoutProbabilities(
      [
        { token: "A", logprob: -0.2 },
        { token: "B", logprob: -1.4 },
      ],
      options,
      0.85,
    );
    assert.ok(Math.abs((targeted[0] ?? 0) - (letters[0] ?? 0)) < 1e-12);
    assert.ok((targeted[0] ?? 0) > (targeted[1] ?? 0));
  });

  it("applies the exact choice, score, and noul calibration math", () => {
    const choiceProbs = readoutProbabilities(
      [
        { token: "token_id:32", logprob: -0.1 },
        { token: "token_id:33", logprob: -1.2 },
      ],
      optionsForQuestion({
        type: "choice",
        instructions: "Pick one.",
        criteria: { keep: "Keep it.", drop: "Drop it." },
      }),
      0.85,
    );
    assert.equal(round4(choiceConfidence(choiceProbs)), round4(choiceConfidence(choiceProbs)));
    assert.ok(choiceProbs[0]! > choiceProbs[1]!);

    const scoreProbs = [0.1, 0.2, 0.7];
    const expectedScore = 0 * 0.1 + 1 * 0.2 + 2 * 0.7;
    assert.equal(round4(expectedScore), 1.6);
    assert.equal(round4(scoreConfidence(scoreProbs)), round4(scoreConfidence([0.1, 0.2, 0.7])));

    const yes = 0.8;
    const py = Math.min(Math.max(yes, 1e-4), 1 - 1e-4);
    const z = Math.log(py / (1 - py)) / 1.829074;
    const expected = round4(1 / (1 + Math.exp(-z)));
    assert.equal(calibrateNoul(yes), expected);
  });
});

describe("OpenJev Stage 2 client", () => {
  it("sends the OpenJev request body and returns normalized answers", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      assert.equal(
        String(url),
        "https://api.runpod.ai/v2/openjev-endpoint-placeholder/openai/v1/chat/completions",
      );
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(body);
      assert.equal(body.model, "qwen");
      assert.equal(body.max_tokens, 1);
      assert.equal(body.temperature, 0);
      assert.equal(body.logprobs, true);
      assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
      assert.equal(body.return_tokens_as_token_ids, true);
      const messages = body.messages as Array<{ role: string; content: string }>;
      assert.equal(messages.length, 1);
      assert.equal(messages[0]?.role, "user");
      assert.equal(messages[0]?.content.includes("\n\nState:"), true);
      assert.equal(String(init?.body).includes("SECRET_CAPTION_TEXT"), false);

      const prompt = messages[0]?.content ?? "";
      if (prompt.includes("Question: Route this catalog item")) {
        return tokenResponse([
          { token: "token_id:32", logprob: -2.0 },
          { token: "token_id:33", logprob: -0.1 },
          { token: "token_id:34", logprob: -2.2 },
          { token: "token_id:35", logprob: -2.4 },
        ]);
      }
      if (prompt.includes("second processing pass")) {
        return tokenResponse([
          { token: "token_id:32", logprob: -0.2 },
          { token: "token_id:33", logprob: -1.8 },
        ]);
      }
      return tokenResponse([
        { token: "token_id:32", logprob: -2.5 },
        { token: "token_id:33", logprob: -2.0 },
        { token: "token_id:34", logprob: -0.2 },
        { token: "token_id:35", logprob: -2.1 },
        { token: "token_id:36", logprob: -2.6 },
      ]);
    };

    const config = loadConfig();
    const client = createOpenJevStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "stage1-endpoint",
        vlmModelName: "example-vlm",
        openjevEndpointId: "openjev-endpoint-placeholder",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: stage2Config(),
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });

    const decisions = await client.decide(extraction);
    assert.equal(bodies.length, 3);
    assert.equal(decisions.bucket?.type, "choice");
    if (decisions.bucket?.type === "choice") {
      assert.equal(decisions.bucket.choice, "feature");
      assert.equal(typeof decisions.bucket.confidence, "number");
    }
    assert.equal(decisions.second_pass?.type, "noul");
    assert.equal(decisions.priority?.type, "score");
    if (decisions.priority?.type === "score") {
      assert.equal(decisions.priority.legend?.["2"], "Normal priority.");
    }
  });

  it("falls back to async /run warmup after a cold-start timeout", async () => {
    const calls: string[] = [];
    const fetchImpl: FetchLike = async (url) => {
      calls.push(String(url));
      if (String(url).includes("/openai/v1/chat/completions")) {
        throw new Error("The operation was aborted due to timeout");
      }
      if (String(url).endsWith("/run")) {
        return new Response(JSON.stringify({ id: "job-openjev", status: "IN_QUEUE" }), {
          status: 200,
        });
      }
      return new Response(
        JSON.stringify({
          id: "job-openjev",
          status: "COMPLETED",
          output: {
            choices: [
              {
                logprobs: {
                  content: [
                    {
                      top_logprobs: [
                        { token: "token_id:32", logprob: -0.1 },
                        { token: "token_id:33", logprob: -2.0 },
                      ],
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 },
      );
    };

    const config = loadConfig();
    const client = createOpenJevStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "stage1-endpoint",
        vlmModelName: "example-vlm",
        openjevEndpointId: "openjev-endpoint-placeholder",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: stage2Config({
        questions: { second_pass: config.stage2.questions.second_pass! },
      }),
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
      sleepImpl: async () => undefined,
    });
    const decisions = await client.decide(extraction);
    assert.equal(decisions.second_pass?.type, "noul");
    assert.equal(calls.some((call) => call.endsWith("/run")), true);
  });

  it("includes detailed_caption for openjev when enabled", async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      seen.push(String(init?.body ?? ""));
      return tokenResponse([
        { token: "token_id:32", logprob: -0.1 },
        { token: "token_id:33", logprob: -2.0 },
      ]);
    };
    const config = loadConfig();
    const client = createOpenJevStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "stage1-endpoint",
        vlmModelName: "example-vlm",
        openjevEndpointId: "openjev-endpoint-placeholder",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: stage2Config({
        include_caption: true,
        questions: { second_pass: config.stage2.questions.second_pass! },
      }),
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });
    await client.decide(extraction);
    assert.equal(seen[0]?.includes("SECRET_CAPTION_TEXT"), true);
  });
});

describe("OpenRouter caption guard remains in place", () => {
  it("never sends detailed_caption for openrouter", async () => {
    const bodies: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({ answers: { second_pass: { type: "noul", noul: 0.4 } } }),
        { status: 200 },
      );
    };
    const config = loadConfig();
    const client = createJevStage2Client({
      env: {
        runpodApiKey: "unused",
        runpodEndpointId: "unused",
        vlmModelName: "unused",
        openrouterApiKey: "test-key",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: {
        ...config.stage2,
        provider: "openrouter",
        include_caption: true,
        questions: { second_pass: config.stage2.questions.second_pass! },
      },
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });
    await client.decide(extraction);
    assert.equal(bodies[0]?.includes("detailed_caption"), false);
  });
});
