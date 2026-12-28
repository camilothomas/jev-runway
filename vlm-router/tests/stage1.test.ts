import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { encodeImage } from "../src/images.js";
import { DEFAULT_FIXTURE_PATH } from "../src/paths.js";
import {
  buildStage1Payload,
  createRunPodStage1Client,
  parseStage1Output,
} from "../src/stage1.js";
import type { FetchLike } from "../src/types.js";

describe("Stage 1 RunPod client", () => {
  it("builds a single OpenAI-compatible json_schema payload", () => {
    const config = loadConfig();
    const image = encodeImage(DEFAULT_FIXTURE_PATH);
    const payload = buildStage1Payload(image, config.stage1, "example-vlm");
    assert.equal(payload.input.openai_route, "/v1/chat/completions");
    assert.equal(payload.input.openai_input.model, "example-vlm");
    assert.equal(payload.input.openai_input.temperature, 0.1);
    assert.equal(payload.input.openai_input.max_tokens, 500);
    assert.equal(payload.input.openai_input.response_format.type, "json_schema");
    assert.match(image.dataUri, /^data:image\/png;base64,/);
    const schema = payload.input.openai_input.response_format.json_schema.schema;
    assert.deepEqual(schema.required, ["detailed_caption", "routing_metadata"]);
  });

  it("submits asynchronously and polls until completion", async () => {
    const config = loadConfig();
    const calls: string[] = [];
    const completion = {
      choices: [
        {
          message: {
            content: JSON.stringify({
              detailed_caption: "Fixture image used for local tests.",
              routing_metadata: {
                framing: "close",
                lighting: "even",
                palette: "blue gray",
                setting: "studio",
                tags: ["fixture"],
                quality_notes: "synthetic",
              },
            }),
          },
        },
      ],
    };

    const fetchImpl: FetchLike = async (url, init) => {
      calls.push(`${init?.method ?? "GET"} ${String(url)}`);
      if (String(url).endsWith("/run")) {
        return new Response(JSON.stringify({ id: "job-123", status: "IN_QUEUE" }), {
          status: 200,
        });
      }
      if (String(url).includes("/status/job-123")) {
        const polls = calls.filter((call) => call.includes("/status/")).length;
        if (polls === 1) {
          return new Response(JSON.stringify({ id: "job-123", status: "IN_PROGRESS" }), {
            status: 200,
          });
        }
        return new Response(
          JSON.stringify({ id: "job-123", status: "COMPLETED", output: completion }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const client = createRunPodStage1Client({
      env: {
        runpodApiKey: "test-runpod-key",
        runpodEndpointId: "endpoint-placeholder",
        vlmModelName: "example-vlm",
        openrouterApiKey: "unused",
        jevModel: "typesafe/jev-1.16",
      },
      stage1: config.stage1,
      fetchImpl,
      timeoutMs: 15_000,
    });

    const result = await client.extract(encodeImage(DEFAULT_FIXTURE_PATH));
    assert.equal(result.detailed_caption, "Fixture image used for local tests.");
    assert.equal(result.routing_metadata.framing, "close");
    assert.equal(calls[0], "POST https://api.runpod.ai/v2/endpoint-placeholder/run");
    assert.ok(calls.some((call) => call.includes("/status/job-123")));
    assert.equal(
      calls.some((call) => call.includes("runsync")),
      false,
    );
  });

  it("parses nested worker output", () => {
    const parsed = parseStage1Output(
      {
        output: {
          choices: [
            {
              message: {
                content: {
                  detailed_caption: "Nested caption",
                  routing_metadata: { framing: "medium", tags: ["a"] },
                },
              },
            },
          ],
        },
      },
      ["framing", "tags"],
    );
    assert.equal(parsed.detailed_caption, "Nested caption");
    assert.deepEqual(parsed.routing_metadata.tags, ["a"]);
  });
});
