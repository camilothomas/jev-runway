import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildOptionOrderings,
  probabilitiesFromTopLogprobs,
  tokenToLetter,
} from "../src/logprobs.js";
import { loadConfig } from "../src/config.js";
import { createJevStage2Client } from "../src/stage2.js";
import { createVllmLogprobsStage2Client } from "../src/stage2-vllm.js";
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

function logprobsResponse(
  entries: Array<{ token: string; logprob: number }>,
): Response {
  return new Response(
    JSON.stringify({
      choices: [
        {
          message: { content: entries[0]?.token ?? "A" },
          logprobs: {
            content: [{ token: entries[0]?.token ?? "A", top_logprobs: entries }],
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
    ...overrides,
    questions: overrides.questions ?? config.stage2.questions,
  };
}

describe("vllm-logprobs helpers", () => {
  it("matches option letters across whitespace and casing variants", () => {
    assert.equal(tokenToLetter("A"), "A");
    assert.equal(tokenToLetter(" a"), "A");
    assert.equal(tokenToLetter("B."), "B");
    assert.equal(tokenToLetter("Archive"), undefined);
  });

  it("applies temperature scaling before normalizing option probabilities", () => {
    const top = [
      { token: "A", logprob: -0.2 },
      { token: "B", logprob: -1.2 },
    ];
    const sharp = probabilitiesFromTopLogprobs(top, ["A", "B"], 0.5);
    const flat = probabilitiesFromTopLogprobs(top, ["A", "B"], 2);
    assert.ok((sharp.A ?? 0) > (flat.A ?? 0));
    assert.ok(Math.abs((sharp.A ?? 0) + (sharp.B ?? 0) - 1) < 1e-9);
  });

  it("builds cyclic and reversed shuffle orderings", () => {
    const orderings = buildOptionOrderings(4, 3);
    assert.deepEqual(orderings[0], [0, 1, 2, 3]);
    assert.deepEqual(orderings[1], [1, 2, 3, 0]);
    assert.deepEqual(orderings[2], [3, 2, 1, 0]);
  });
});

describe("vllm-logprobs Stage 2 client", () => {
  it("returns normalized choice, noul, and score answers", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    const fetchImpl: FetchLike = async (url, init) => {
      assert.equal(
        String(url),
        "https://api.runpod.ai/v2/endpoint-placeholder/openai/v1/chat/completions",
      );
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(body);
      assert.equal(body.max_tokens, 1);
      assert.equal(body.temperature, 0);
      assert.equal(body.logprobs, true);
      assert.equal(body.top_logprobs, 20);
      const prompt = JSON.stringify(body);
      assert.equal(prompt.includes("SECRET_CAPTION_TEXT"), false);
      assert.equal(prompt.includes("detailed_caption"), false);

      if (prompt.includes("Question id: bucket")) {
        return logprobsResponse([
          { token: "A", logprob: -2.0 },
          { token: " B", logprob: -0.2 },
          { token: "c", logprob: -2.5 },
          { token: "D", logprob: -3.0 },
        ]);
      }
      if (prompt.includes("Question id: second_pass")) {
        return logprobsResponse([
          { token: "A", logprob: -0.1 },
          { token: "B", logprob: -2.3 },
        ]);
      }
      return logprobsResponse([
        { token: "A", logprob: -3.0 },
        { token: "B", logprob: -2.0 },
        { token: "C", logprob: -0.2 },
        { token: "D", logprob: -2.2 },
        { token: "E", logprob: -3.1 },
      ]);
    };

    const client = createVllmLogprobsStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "endpoint-placeholder",
        vlmModelName: "example-vlm",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: stage2Config(),
      allowedFields: Object.keys(loadConfig().stage1.routing_metadata_fields),
      fetchImpl,
    });

    const decisions = await client.decide(extraction);
    assert.equal(bodies.length, 3);
    assert.equal(decisions.bucket?.type, "choice");
    if (decisions.bucket?.type === "choice") {
      assert.equal(decisions.bucket.choice, "feature");
      assert.ok((decisions.bucket.probabilities?.feature ?? 0) > 0.5);
      assert.equal(typeof decisions.bucket.confidence, "number");
    }
    assert.equal(decisions.second_pass?.type, "noul");
    if (decisions.second_pass?.type === "noul") {
      assert.ok(decisions.second_pass.noul > 0.5);
    }
    assert.equal(decisions.priority?.type, "score");
    if (decisions.priority?.type === "score") {
      assert.ok(decisions.priority.score > 1.5);
      assert.equal(decisions.priority.legend?.["2"], "Normal priority.");
    }
  });

  it("averages shuffle_reads across reordered options", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async (_url, init) => {
      calls += 1;
      const prompt = String(init?.body ?? "");
      if (prompt.includes("A. feature")) {
        return logprobsResponse([
          { token: "A", logprob: -0.1 },
          { token: "B", logprob: -2.0 },
          { token: "C", logprob: -2.0 },
          { token: "D", logprob: -2.0 },
        ]);
      }
      return logprobsResponse([
        { token: "A", logprob: -2.0 },
        { token: "B", logprob: -0.1 },
        { token: "C", logprob: -2.0 },
        { token: "D", logprob: -2.0 },
      ]);
    };

    const config = loadConfig();
    const client = createVllmLogprobsStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "endpoint-placeholder",
        vlmModelName: "example-vlm",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: stage2Config({
        shuffle_reads: 2,
        questions: { bucket: config.stage2.questions.bucket! },
      }),
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });

    const decisions = await client.decide(extraction);
    assert.equal(calls, 2);
    assert.equal(decisions.bucket?.type, "choice");
    if (decisions.bucket?.type === "choice") {
      assert.ok((decisions.bucket.probabilities?.feature ?? 0) > 0.4);
    }
  });

  it("retries transient RunPod gateway errors", async () => {
    let calls = 0;
    const fetchImpl: FetchLike = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("cold start", { status: 503 });
      }
      return logprobsResponse([
        { token: "A", logprob: -0.1 },
        { token: "B", logprob: -2.0 },
      ]);
    };
    const config = loadConfig();
    const client = createVllmLogprobsStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "endpoint-placeholder",
        vlmModelName: "example-vlm",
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
    assert.equal(calls, 2);
    assert.equal(decisions.second_pass?.type, "noul");
  });

  it("includes detailed_caption only for vllm-logprobs when enabled", async () => {
    const seen: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      seen.push(String(init?.body ?? ""));
      return logprobsResponse([
        { token: "A", logprob: -0.1 },
        { token: "B", logprob: -2.0 },
      ]);
    };
    const config = loadConfig();
    const client = createVllmLogprobsStage2Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "endpoint-placeholder",
        vlmModelName: "example-vlm",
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
    assert.equal(seen[0]?.includes("detailed_caption"), true);
  });
});

describe("OpenRouter caption guard", () => {
  it("never sends detailed_caption even if include_caption is true", async () => {
    const bodies: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      bodies.push(String(init?.body ?? ""));
      return new Response(
        JSON.stringify({
          answers: { second_pass: { type: "noul", noul: 0.4 } },
        }),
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
      stage2: stage2Config({
        provider: "openrouter",
        include_caption: true,
        questions: { second_pass: config.stage2.questions.second_pass! },
      }),
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });
    await client.decide(extraction);
    assert.equal(bodies[0]?.includes("SECRET_CAPTION_TEXT"), false);
    assert.equal(bodies[0]?.includes("detailed_caption"), false);
  });
});
