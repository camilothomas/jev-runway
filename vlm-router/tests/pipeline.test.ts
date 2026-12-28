import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { parseArgs, main } from "../src/cli.js";
import { loadConfig } from "../src/config.js";
import { createMockStage1Client, createMockStage2Client, MOCK_CAPTION } from "../src/mocks.js";
import { DEFAULT_FIXTURE_PATH } from "../src/paths.js";
import {
  formatProgressLine,
  isTransientStage1Error,
  runPipeline,
} from "../src/pipeline.js";
import type { Stage1Client } from "../src/stage1.js";
import type { EncodedImage, Stage1Extraction } from "../src/types.js";

function catalogDir(names: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vlm-router-batch-"));
  for (const name of names) {
    copyFileSync(DEFAULT_FIXTURE_PATH, path.join(dir, name));
  }
  return dir;
}

function readJsonl(outputPath: string): Array<Record<string, unknown>> {
  return readFileSync(outputPath, "utf8")
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

function mockClients(config = loadConfig()) {
  const allowed = Object.keys(config.stage1.routing_metadata_fields);
  return {
    config,
    allowed,
    clients: {
      stage1: createMockStage1Client(allowed),
      stage2: createMockStage2Client(allowed, config.stage2.questions),
    },
  };
}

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
      log: () => undefined,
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

  it("parses --resume and --limit flags", () => {
    const parsed = parseArgs([
      "--resume",
      "--limit",
      "10",
      "--output",
      "output/results.jsonl",
      "photos",
    ]);
    assert.equal(parsed.resume, true);
    assert.equal(parsed.limit, 10);
    assert.equal(parsed.inputPath, "photos");
  });

  it("appends each JSONL record as soon as that image finishes", async () => {
    const inputDir = catalogDir(["first.png", "second.png", "third.png"]);
    const outputPath = path.join(inputDir, "results.jsonl");
    const { config, allowed } = mockClients();
    const seenDuringSecond: string[] = [];
    let extracts = 0;
    const stage1: Stage1Client = {
      async extract(image: EncodedImage): Promise<Stage1Extraction> {
        extracts += 1;
        if (extracts === 2) {
          seenDuringSecond.push(
            ...readFileSync(outputPath, "utf8").trim().split("\n").filter(Boolean),
          );
        }
        return createMockStage1Client(allowed).extract(image);
      },
    };

    const records = await runPipeline({
      inputPath: inputDir,
      outputPath,
      config,
      clients: {
        stage1,
        stage2: createMockStage2Client(allowed, config.stage2.questions),
      },
      log: () => undefined,
    });

    assert.equal(records.length, 3);
    assert.equal(seenDuringSecond.length, 1);
    const firstWritten = JSON.parse(seenDuringSecond[0] ?? "{}") as { source?: string };
    assert.equal(firstWritten.source, "first.png");
    assert.deepEqual(
      readJsonl(outputPath).map((record) => record.source),
      ["first.png", "second.png", "third.png"],
    );
  });

  it("resumes by skipping successful records and retrying failed ones", async () => {
    const inputDir = catalogDir(["done.png", "failed.png", "fresh.png"]);
    const outputPath = path.join(inputDir, "results.jsonl");
    writeFileSync(
      outputPath,
      [
        JSON.stringify({
          source: "done.png",
          source_path: path.join(inputDir, "done.png"),
          detailed_caption: "already cataloged",
          routing_metadata: {},
          decisions: {},
        }),
        JSON.stringify({
          source: "failed.png",
          source_path: path.join(inputDir, "failed.png"),
          detailed_caption: "",
          routing_metadata: {},
          decisions: {},
          error: "RunPod job timed out",
        }),
      ].join("\n") + "\n",
    );

    const { config, clients } = mockClients();
    const processed: string[] = [];
    const stage1: Stage1Client = {
      async extract(image) {
        processed.push(image.filename);
        return clients.stage1.extract(image);
      },
    };

    const records = await runPipeline({
      inputPath: inputDir,
      outputPath,
      config,
      clients: { stage1, stage2: clients.stage2 },
      resume: true,
      log: () => undefined,
    });

    assert.deepEqual(processed, ["failed.png", "fresh.png"]);
    assert.equal(records.length, 2);
    const written = readJsonl(outputPath);
    assert.equal(written.length, 4);
    assert.equal(written[0]?.source, "done.png");
    assert.equal(written[1]?.error, "RunPod job timed out");
    assert.equal(written[2]?.source, "failed.png");
    assert.equal(written[2]?.error, undefined);
    assert.equal(written[3]?.source, "fresh.png");
  });

  it("applies --limit after resume filtering", async () => {
    const inputDir = catalogDir(["a.png", "b.png", "c.png", "d.png"]);
    const outputPath = path.join(inputDir, "results.jsonl");
    writeFileSync(
      outputPath,
      `${JSON.stringify({
        source: "a.png",
        source_path: path.join(inputDir, "a.png"),
        detailed_caption: "already cataloged",
        routing_metadata: {},
        decisions: {},
      })}\n`,
    );
    const { config, clients } = mockClients();
    const processed: string[] = [];
    const stage1: Stage1Client = {
      async extract(image) {
        processed.push(image.filename);
        return clients.stage1.extract(image);
      },
    };

    const records = await runPipeline({
      inputPath: inputDir,
      outputPath,
      config,
      clients: { stage1, stage2: clients.stage2 },
      resume: true,
      limit: 2,
      log: () => undefined,
    });

    assert.deepEqual(processed, ["b.png", "c.png"]);
    assert.equal(records.length, 2);
    assert.deepEqual(
      readJsonl(outputPath).map((record) => record.source),
      ["a.png", "b.png", "c.png"],
    );
  });

  it("retries a transient Stage 1 failure once and continues after a per-image error", async () => {
    const inputDir = catalogDir(["a-retry.png", "b-broken.png", "c-ok.png"]);
    const outputPath = path.join(inputDir, "results.jsonl");
    const { config, allowed } = mockClients();
    const attempts = new Map<string, number>();
    const stage1: Stage1Client = {
      async extract(image) {
        const count = (attempts.get(image.filename) ?? 0) + 1;
        attempts.set(image.filename, count);
        if (image.filename === "a-retry.png" && count === 1) {
          throw new Error("RunPod job job-1 timed out after 1000ms");
        }
        if (image.filename === "b-broken.png") {
          throw new Error("RunPod job job-2 ended with status FAILED");
        }
        return createMockStage1Client(allowed).extract(image);
      },
    };
    const logs: string[] = [];

    const records = await runPipeline({
      inputPath: inputDir,
      outputPath,
      config,
      clients: {
        stage1,
        stage2: createMockStage2Client(allowed, config.stage2.questions),
      },
      log: (message) => logs.push(message),
    });

    assert.equal(attempts.get("a-retry.png"), 2);
    assert.equal(attempts.get("b-broken.png"), 2);
    assert.equal(records.length, 3);
    assert.equal(records[0]?.source, "a-retry.png");
    assert.equal(records[0]?.error, undefined);
    assert.match(records[1]?.error ?? "", /FAILED/);
    assert.equal(records[2]?.source, "c-ok.png");
    assert.equal(records[2]?.error, undefined);

    const written = readJsonl(outputPath);
    assert.equal(written.length, 3);
    assert.ok(written[1]?.error);
    assert.equal(written[2]?.source, "c-ok.png");
    assert.match(logs[0] ?? "", /^\[1\/3\] a-retry\.png — \d+\.\ds$/);
    assert.match(logs[1] ?? "", /^\[2\/3\] b-broken\.png — FAILED: /);
    assert.match(logs[2] ?? "", /^\[3\/3\] c-ok\.png — \d+\.\ds$/);
  });

  it("does not retry a non-transient Stage 1 parse error", async () => {
    const inputDir = catalogDir(["bad.png"]);
    const outputPath = path.join(inputDir, "results.jsonl");
    const { config, allowed } = mockClients();
    let attempts = 0;
    const stage1: Stage1Client = {
      async extract() {
        attempts += 1;
        throw new Error("Stage 1 completion content was empty");
      },
    };

    const records = await runPipeline({
      inputPath: inputDir,
      outputPath,
      config,
      clients: {
        stage1,
        stage2: createMockStage2Client(allowed, config.stage2.questions),
      },
      log: () => undefined,
    });

    assert.equal(attempts, 1);
    assert.match(records[0]?.error ?? "", /empty/);
  });

  it("formats live progress lines and classifies transient Stage 1 errors", () => {
    assert.equal(
      formatProgressLine({
        index: 3,
        total: 10,
        filename: "image.jpg",
        elapsedMs: 18400,
      }),
      "[3/10] image.jpg — 18.4s",
    );
    assert.equal(
      formatProgressLine({
        index: 3,
        total: 10,
        filename: "image.jpg",
        elapsedMs: 900,
        error: "RunPod job timed out",
      }),
      "[3/10] image.jpg — FAILED: RunPod job timed out",
    );
    assert.equal(isTransientStage1Error(new Error("RunPod job timed out after 10ms")), true);
    assert.equal(isTransientStage1Error(new Error("HTTP 503")), true);
    assert.equal(isTransientStage1Error(new Error("Stage 1 completion content was empty")), false);
  });
});
