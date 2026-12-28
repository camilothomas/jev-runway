import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { createJevStage2Client } from "../src/stage2.js";
import type { FetchLike, Stage1Extraction } from "../src/types.js";

const extraction: Stage1Extraction = {
  detailed_caption:
    "SECRET_CAPTION_TEXT a full prose description that must never reach Jev.",
  routing_metadata: {
    framing: "wide",
    lighting: "dim",
    palette: "warm earth tones",
    setting: "outdoor",
    tags: ["landscape"],
    quality_notes: "slight noise",
  },
};

describe("Stage 2 Jev client", () => {
  it("sends only routing metadata and never the caption or image bytes", async () => {
    const config = loadConfig();
    const bodies: unknown[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(body);
      const serialized = JSON.stringify(body);
      assert.equal(serialized.includes("SECRET_CAPTION_TEXT"), false);
      assert.equal(serialized.includes("detailed_caption"), false);
      assert.equal(serialized.includes("data:image/"), false);
      assert.equal(serialized.includes("base64"), false);

      const questions = body.questions as Record<string, { type: string }>;
      if (questions.bucket) {
        return new Response(
          JSON.stringify({
            answers: {
              bucket: {
                type: "choice",
                choice: "archive",
                probabilities: { archive: 0.7, feature: 0.1, review: 0.1, skip: 0.1 },
                confidence: 0.6,
              },
            },
          }),
          { status: 200 },
        );
      }
      if (questions.second_pass) {
        return new Response(
          JSON.stringify({ answers: { second_pass: { type: "noul", noul: 0.22 } } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          answers: {
            priority: {
              type: "score",
              score: 1.4,
              probabilities: { "0": 0.1, "1": 0.5, "2": 0.3, "3": 0.1, "4": 0 },
              confidence: 0.5,
            },
          },
        }),
        { status: 200 },
      );
    };

    const client = createJevStage2Client({
      env: {
        runpodApiKey: "unused",
        runpodEndpointId: "unused",
        vlmModelName: "unused",
        openrouterApiKey: "test-key",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: { ...config.stage2, provider: "openrouter" },
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });

    const decisions = await client.decide(extraction);
    assert.equal(bodies.length, 3);
    assert.equal(decisions.bucket?.type, "choice");
    assert.equal(
      decisions.bucket?.type === "choice" ? decisions.bucket.choice : undefined,
      "archive",
    );
    assert.equal(
      decisions.second_pass?.type === "noul" ? decisions.second_pass.noul : undefined,
      0.22,
    );
    assert.equal(
      decisions.priority?.type === "score" ? decisions.priority.score : undefined,
      1.4,
    );

    for (const body of bodies) {
      const state = (body as { state: Record<string, unknown> }).state;
      assert.ok(state.routing_metadata);
      assert.equal("detailed_caption" in state, false);
    }
  });

  it("runs extra custom questions from config without code changes", async () => {
    const config = loadConfig();
    const customStage2 = {
      ...config.stage2,
      provider: "openrouter" as const,
      questions: {
        ...config.stage2.questions,
        usable: {
          type: "noul" as const,
          instructions: "Is this item usable for the collection?",
        },
      },
    };
    const asked: string[] = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        questions: Record<string, { type: string }>;
        state: Record<string, unknown>;
      };
      const questionId = Object.keys(body.questions)[0] ?? "";
      asked.push(questionId);
      assert.equal("detailed_caption" in body.state, false);
      if (questionId === "bucket") {
        return new Response(
          JSON.stringify({
            answers: { bucket: { type: "choice", choice: "feature" } },
          }),
          { status: 200 },
        );
      }
      if (questionId === "priority") {
        return new Response(
          JSON.stringify({ answers: { priority: { type: "score", score: 3 } } }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          answers: { [questionId]: { type: "noul", noul: 0.8 } },
        }),
        { status: 200 },
      );
    };

    const client = createJevStage2Client({
      env: {
        runpodApiKey: "unused",
        runpodEndpointId: "unused",
        vlmModelName: "unused",
        openrouterApiKey: "test-key",
        jevModel: "typesafe/jev-1.16",
      },
      stage2: customStage2,
      allowedFields: Object.keys(config.stage1.routing_metadata_fields),
      fetchImpl,
    });

    const decisions = await client.decide(extraction);
    assert.deepEqual(asked, ["bucket", "second_pass", "priority", "usable"]);
    assert.equal(decisions.usable?.type, "noul");
    assert.equal(
      decisions.usable?.type === "noul" ? decisions.usable.noul : undefined,
      0.8,
    );
  });
});
