import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { createMockStage1Client, createMockStage2Client, MOCK_CAPTION } from "../src/mocks.js";
import { DEFAULT_FIXTURE_PATH } from "../src/paths.js";
import { runPipeline } from "../src/pipeline.js";
import { main } from "../src/cli.js";

describe("pipeline", () => {
  it("writes caption locally while Stage 2 sees only routing_metadata", async () => {
    const config = loadConfig();
    const allowed = Object.keys(config.stage1.routing_metadata_fields);
    const seen: unknown[] = [];
    const dir = mkdtempSync(path.join(tmpdir(), "vlm-router-"));
    const outputPath = path.join(dir, "results.jsonl");

    const records = await runPipeline({
      inputPath: DEFAULT_FIXTURE_PATH,
      outputPath,
      config,
      clients: {
        stage1: createMockStage1Client(allowed),
        stage2: createMockStage2Client(allowed, config.stage2.questions, (state) =>
          seen.push(state),
        ),
      },
    });

    assert.equal(records.length, 1);
    assert.equal(records[0]?.detailed_caption, MOCK_CAPTION);
    assert.equal(seen.length, 1);
    const serializedState = JSON.stringify(seen[0]);
    assert.equal(serializedState.includes(MOCK_CAPTION), false);
    assert.equal(serializedState.includes("detailed_caption"), false);
    assert.equal(serializedState.includes("data:image/"), false);
    assert.ok(serializedState.includes("routing_metadata"));

    const written = JSON.parse(readFileSync(outputPath, "utf8").trim());
    assert.equal(written.source, "sample.png");
    assert.equal(written.detailed_caption, MOCK_CAPTION);
    assert.equal(written.decisions.bucket.type, "choice");
    assert.ok(written.decisions.bucket.choice);
    assert.equal(typeof written.decisions.second_pass.noul, "number");
    assert.equal(typeof written.decisions.priority.score, "number");
  });

  it("runs the CLI in dry-run mode", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vlm-router-cli-"));
    const outputPath = path.join(dir, "results.jsonl");
    const code = await main([
      "--dry-run",
      "--output",
      outputPath,
      DEFAULT_FIXTURE_PATH,
    ]);
    assert.equal(code, 0);
    const written = JSON.parse(readFileSync(outputPath, "utf8").trim());
    assert.equal(written.source, "sample.png");
    assert.ok(written.routing_metadata);
    assert.ok(written.decisions);
  });
});
