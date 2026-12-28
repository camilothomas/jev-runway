import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import { main as rewriteMain } from "../src/rewrite-cli.js";
import { defaultRewriteOutputPath, runRewrite } from "../src/rewrite.js";
import { createMockStage3Client } from "../src/stage3.js";
import type { Stage3Client } from "../src/stage3.js";

function sampleRecord(overrides: Record<string, unknown> = {}) {
  return {
    source: "catalog-item.png",
    detailed_caption: "A catalog still life on a plain studio sweep.",
    routing_metadata: {
      framing: "medium",
      lighting: "even",
      setting: "studio",
    },
    decisions: {
      bucket: { type: "choice", choice: "feature" },
      priority_tier: { type: "choice", choice: "medium" },
    },
    ...overrides,
  };
}

function writeJsonl(records: unknown[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vlm-rewrite-"));
  const inputPath = path.join(dir, "results.jsonl");
  writeFileSync(
    inputPath,
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
  );
  return inputPath;
}

describe("rewrite pipeline", () => {
  it("derives a rewritten output path beside the input JSONL", () => {
    assert.equal(
      defaultRewriteOutputPath("/tmp/output/results.jsonl"),
      "/tmp/output/results.rewritten.jsonl",
    );
  });

  it("writes incrementally and continues after a per-record error", async () => {
    const inputPath = writeJsonl([
      sampleRecord({ source: "first.png" }),
      sampleRecord({ source: "broken.png", detailed_caption: "" }),
      sampleRecord({ source: "third.png" }),
    ]);
    const outputPath = path.join(path.dirname(inputPath), "results.rewritten.jsonl");
    const seenDuringSecond: string[] = [];
    let calls = 0;
    const client: Stage3Client = {
      async rewrite(userContent) {
        calls += 1;
        if (calls === 2) {
          const current = readFileSync(outputPath, "utf8")
            .trim()
            .split("\n")
            .filter(Boolean);
          seenDuringSecond.push(...current);
        }
        return `rewritten:${userContent.includes("still life")}`;
      },
    };

    const records = await runRewrite({
      inputPath,
      outputPath,
      config: loadConfig(),
      client,
    });

    assert.equal(records.length, 3);
    assert.equal(records[0]?.stage3.rewritten_prompt, "rewritten:true");
    assert.match(records[1]?.stage3.error ?? "", /detailed_caption/);
    assert.equal(records[2]?.stage3.rewritten_prompt, "rewritten:true");
    assert.equal(seenDuringSecond.length, 2);
    const firstWritten = JSON.parse(seenDuringSecond[0] ?? "{}");
    assert.equal(firstWritten.source, "first.png");
    assert.equal(firstWritten.stage3.rewritten_prompt, "rewritten:true");

    const written = readFileSync(outputPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.equal(written.length, 3);
    assert.equal(written[1].source, "broken.png");
    assert.ok(written[1].stage3.error);
  });

  it("skips filtered records without calling the rewriter", async () => {
    const inputPath = writeJsonl([
      sampleRecord({
        source: "skip.png",
        decisions: { bucket: { type: "choice", choice: "skip" } },
      }),
    ]);
    const outputPath = path.join(path.dirname(inputPath), "out.jsonl");
    let calls = 0;
    const records = await runRewrite({
      inputPath,
      outputPath,
      config: loadConfig(),
      client: {
        async rewrite() {
          calls += 1;
          return "should not run";
        },
      },
    });
    assert.equal(calls, 0);
    assert.equal(records[0]?.stage3.skipped, true);
    assert.match(records[0]?.stage3.reason ?? "", /bucket=skip/);
  });

  it("records invalid JSON lines and continues the batch", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vlm-rewrite-bad-"));
    const inputPath = path.join(dir, "results.jsonl");
    writeFileSync(
      inputPath,
      `${JSON.stringify(sampleRecord({ source: "ok.png" }))}\n{not-json\n`,
    );
    const outputPath = path.join(dir, "results.rewritten.jsonl");
    const records = await runRewrite({
      inputPath,
      outputPath,
      config: loadConfig(),
      client: createMockStage3Client(),
    });
    assert.equal(records.length, 2);
    assert.ok(records[0]?.stage3.rewritten_prompt);
    assert.match(records[1]?.stage3.error ?? "", /not valid JSON/);
  });

  it("runs the CLI dry-run end to end without API keys", async () => {
    const previous = {
      RUNPOD_API_KEY: process.env.RUNPOD_API_KEY,
      RUNPOD_ENDPOINT_ID: process.env.RUNPOD_ENDPOINT_ID,
      VLM_MODEL_NAME: process.env.VLM_MODEL_NAME,
    };
    delete process.env.RUNPOD_API_KEY;
    delete process.env.RUNPOD_ENDPOINT_ID;
    delete process.env.VLM_MODEL_NAME;
    try {
      const inputPath = writeJsonl([
        sampleRecord({ source: "keep.png" }),
        sampleRecord({
          source: "drop.png",
          decisions: { bucket: { type: "choice", choice: "skip" } },
        }),
        sampleRecord({
          source: "bump.png",
          decisions: {
            bucket: { type: "choice", choice: "archive" },
            priority_tier: { type: "choice", choice: "low" },
          },
        }),
      ]);
      const outputPath = path.join(path.dirname(inputPath), "cli.rewritten.jsonl");
      const code = await rewriteMain([
        "--dry-run",
        "--output",
        outputPath,
        "--limit",
        "3",
        inputPath,
      ]);
      assert.equal(code, 0);
      const written = readFileSync(outputPath, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.equal(written.length, 3);
      assert.equal(written[0].source, "keep.png");
      assert.match(written[0].stage3.rewritten_prompt, /dry-run rewrite/);
      assert.deepEqual(written[0].stage3.target_attributes, {
        priority_tier: "high",
      });
      assert.deepEqual(written[0].stage3.preserved_attributes, {
        bucket: "feature",
      });
      assert.equal(written[1].stage3.skipped, true);
      assert.equal(written[2].stage3.target_attributes.priority_tier, "medium");
      assert.equal(readFileSync(inputPath, "utf8").includes("stage3"), false);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("includes Stage 2 criteria descriptions in the rewrite prompt", async () => {
    const inputPath = writeJsonl([
      sampleRecord({
        source: "keep.png",
        decisions: {
          bucket: { type: "choice", choice: "feature" },
          second_pass: { type: "noul", noul: 0.8 },
          priority: {
            type: "score",
            score: 2.1,
            probabilities: { "0": 0.1, "1": 0.2, "2": 0.6, "3": 0.1 },
          },
        },
      }),
    ]);
    const outputPath = path.join(path.dirname(inputPath), "criteria.rewritten.jsonl");
    let seen = "";
    await runRewrite({
      inputPath,
      outputPath,
      config: loadConfig(),
      client: {
        async rewrite(userContent) {
          seen = userContent;
          return "rewritten catalog prompt";
        },
      },
    });
    assert.match(seen, /Strong candidate for featured or highlighted placement/);
    assert.match(seen, /"label": "feature"/);
  });

  it("refuses to overwrite the input JSONL", async () => {
    const inputPath = writeJsonl([sampleRecord()]);
    await assert.rejects(
      () =>
        runRewrite({
          inputPath,
          outputPath: inputPath,
          config: loadConfig(),
          client: createMockStage3Client(),
        }),
      /overwrite the input JSONL/,
    );
  });
});
