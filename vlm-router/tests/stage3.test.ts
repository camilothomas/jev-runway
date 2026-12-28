import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import {
  buildStage3Payload,
  createRunPodStage3Client,
  parseStage3Output,
} from "../src/stage3.js";
import type { FetchLike } from "../src/types.js";

describe("Stage 3 RunPod client", () => {
  it("builds a text-only chat payload with configured sampling", () => {
    const config = loadConfig();
    const payload = buildStage3Payload(
      "Rewrite this catalog caption.",
      config.stage3,
      "example-vlm",
    );
    assert.equal(payload.model, "example-vlm");
    assert.equal(payload.temperature, 0.4);
    assert.equal(payload.max_tokens, 800);
    assert.equal(payload.messages[0]?.role, "system");
    assert.equal(payload.messages[1]?.role, "user");
    assert.equal(typeof payload.messages[1]?.content, "string");
    const serialized = JSON.stringify(payload);
    assert.equal(serialized.includes("image_url"), false);
    assert.equal(serialized.includes("data:image/"), false);
    assert.equal(serialized.includes("openai_route"), false);
  });

  it("refuses payloads that contain image data", () => {
    const config = loadConfig();
    assert.throws(
      () =>
        buildStage3Payload(
          "caption with data:image/png;base64,abc",
          config.stage3,
          "example-vlm",
        ),
      /text-only/,
    );
  });

  it("posts text-only chat completions to the existing RunPod endpoint", async () => {
    const config = loadConfig();
    const bodies: unknown[] = [];
    const fetchImpl: FetchLike = async (url, init) => {
      assert.equal(
        String(url),
        "https://api.runpod.ai/v2/endpoint-placeholder/openai/v1/chat/completions",
      );
      const body = JSON.parse(String(init?.body ?? "{}"));
      bodies.push(body);
      const serialized = JSON.stringify(body);
      assert.equal(serialized.includes("image_url"), false);
      assert.equal(serialized.includes("data:image/"), false);
      assert.equal(Array.isArray(body.messages[1].content), false);
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Editorial target prompt." } }],
        }),
        { status: 200 },
      );
    };

    const client = createRunPodStage3Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "endpoint-placeholder",
        vlmModelName: "example-vlm",
        jevModel: "typesafe/jev-1.16",
      },
      stage3: config.stage3,
      fetchImpl,
    });

    const rewritten = await client.rewrite("detailed_caption:\nA catalog still life.");
    assert.equal(rewritten, "Editorial target prompt.");
    assert.equal(bodies.length, 1);
  });

  it("parses nested completion content and strips fences", () => {
    assert.equal(
      parseStage3Output({
        output: {
          choices: [{ message: { content: "```\nFenced rewrite\n```" } }],
        },
      }),
      "Fenced rewrite",
    );
  });
});
