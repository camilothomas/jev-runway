import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deepMerge, loadConfig, mergeConfig } from "../src/config.js";

function writeOverride(contents: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vlm-router-config-"));
  const overridePath = path.join(dir, "config.local.json");
  writeFileSync(overridePath, JSON.stringify(contents));
  return overridePath;
}

describe("config", () => {
  it("loads the committed example config", () => {
    const config = loadConfig();
    assert.ok(config.stage1.system_prompt.length > 0);
    assert.deepEqual(Object.keys(config.stage1.routing_metadata_fields), [
      "framing",
      "lighting",
      "palette",
      "setting",
      "tags",
      "quality_notes",
    ]);
    assert.equal(config.stage2.provider, "vllm-logprobs");
    assert.equal(config.stage2.include_caption, false);
    assert.deepEqual(Object.keys(config.stage2.questions), [
      "bucket",
      "second_pass",
      "priority",
    ]);
    assert.equal(config.stage3.temperature, 0.4);
    assert.equal(config.stage3.max_tokens, 800);
    assert.equal(config.stage3.include_routing_metadata, true);
    assert.deepEqual(config.stage3.filter.bucket, ["archive", "feature", "review"]);
    assert.deepEqual(config.stage3.ladders.priority_tier, ["low", "medium", "high"]);
    assert.equal(config.stage3.bumps.priority_tier, 1);
    assert.deepEqual(config.stage3.preserve_fields, ["bucket"]);
    assert.equal(config.stage2.questions.bucket?.type, "choice");
    assert.deepEqual(
      Object.keys(
        config.stage2.questions.bucket?.type === "choice"
          ? config.stage2.questions.bucket.criteria
          : {},
      ),
      ["archive", "feature", "review", "skip"],
    );
  });

  it("lets a local override replace prompts and choices", () => {
    const overridePath = writeOverride({
      stage1: { system_prompt: "Local catalog prompt." },
      stage2: {
        bucket: {
          criteria: {
            archive: "Store it.",
            feature: "Highlight it.",
            review: "Inspect it.",
            skip: "Ignore it.",
          },
        },
      },
    });
    const config = loadConfig(overridePath);
    assert.equal(config.stage1.system_prompt, "Local catalog prompt.");
    assert.equal(
      config.stage2.questions.bucket?.type === "choice"
        ? config.stage2.questions.bucket.criteria.archive
        : undefined,
      "Store it.",
    );
    assert.equal(config.stage1.user_prompt.length > 0, true);
  });

  it("falls back to example defaults when a local file omits a section", () => {
    const overridePath = writeOverride({
      stage1: { temperature: 0 },
    });
    const config = loadConfig(overridePath);
    assert.equal(config.stage1.temperature, 0);
    assert.deepEqual(Object.keys(config.stage1.routing_metadata_fields), [
      "framing",
      "lighting",
      "palette",
      "setting",
      "tags",
      "quality_notes",
    ]);
    assert.deepEqual(Object.keys(config.stage2.questions), [
      "bucket",
      "second_pass",
      "priority",
    ]);
    assert.equal(config.stage2.provider, "vllm-logprobs");
  });

  it("replaces routing_metadata_fields wholesale instead of merging default keys", () => {
    const overridePath = writeOverride({
      stage1: {
        routing_metadata_fields: {
          subject: { type: "string", description: "Primary subject" },
          usable: { type: "boolean", description: "Whether the file is usable" },
        },
      },
    });
    const config = loadConfig(overridePath);
    assert.deepEqual(Object.keys(config.stage1.routing_metadata_fields), [
      "subject",
      "usable",
    ]);
    assert.equal("framing" in config.stage1.routing_metadata_fields, false);
    assert.equal("lighting" in config.stage1.routing_metadata_fields, false);
  });

  it("replaces bucket and second_pass criteria wholesale", () => {
    const overridePath = writeOverride({
      stage2: {
        bucket: {
          criteria: {
            keep: "Keep this item.",
            drop: "Drop this item.",
          },
        },
        second_pass: {
          criteria: {
            true: "Needs another catalog pass.",
            false: "Current extraction is enough.",
          },
        },
      },
    });
    const config = loadConfig(overridePath);
    assert.equal(config.stage2.questions.bucket?.type, "choice");
    if (config.stage2.questions.bucket?.type === "choice") {
      assert.deepEqual(Object.keys(config.stage2.questions.bucket.criteria), [
        "keep",
        "drop",
      ]);
      assert.equal("archive" in config.stage2.questions.bucket.criteria, false);
      assert.equal(
        config.stage2.questions.bucket.instructions.includes("processing bucket"),
        true,
      );
    }
    assert.equal(config.stage2.questions.second_pass?.type, "noul");
    if (config.stage2.questions.second_pass?.type === "noul") {
      assert.deepEqual(config.stage2.questions.second_pass.criteria, {
        true: "Needs another catalog pass.",
        false: "Current extraction is enough.",
      });
    }
    assert.equal(config.stage2.questions.priority?.type, "score");
  });

  it("adds custom Stage 2 questions and can override the default three", () => {
    const overridePath = writeOverride({
      stage2: {
        bucket: {
          type: "choice",
          instructions: "Choose a local bucket.",
          criteria: {
            hold: "Hold for later.",
            publish: "Publish now.",
          },
        },
        second_pass: {
          type: "noul",
          instructions: "Is another pass required?",
        },
        priority: {
          type: "score",
          instructions: "Score local priority.",
          criteria: ["Low", "High"],
        },
        usable: {
          type: "noul",
          instructions: "Is this item usable for the collection?",
        },
        collection: {
          type: "choice",
          instructions: "Which collection fits this item?",
          criteria: {
            editorial: "Editorial collection.",
            reference: "Reference collection.",
          },
        },
        sharpness: {
          type: "score",
          instructions: "Score technical sharpness.",
          criteria: ["Soft", "Acceptable", "Sharp"],
        },
      },
    });
    const config = loadConfig(overridePath);
    assert.deepEqual(Object.keys(config.stage2.questions), [
      "bucket",
      "second_pass",
      "priority",
      "usable",
      "collection",
      "sharpness",
    ]);
    assert.equal(config.stage2.questions.bucket?.type, "choice");
    if (config.stage2.questions.bucket?.type === "choice") {
      assert.equal(
        config.stage2.questions.bucket.instructions,
        "Choose a local bucket.",
      );
      assert.deepEqual(Object.keys(config.stage2.questions.bucket.criteria), [
        "hold",
        "publish",
      ]);
    }
    assert.equal(config.stage2.questions.usable?.type, "noul");
    assert.equal(config.stage2.questions.collection?.type, "choice");
    assert.equal(config.stage2.questions.sharpness?.type, "score");
  });

  it("deep-merges nested objects", () => {
    const merged = deepMerge(
      { stage1: { temperature: 0.1, max_tokens: 500 } },
      { stage1: { temperature: 0 } },
    );
    assert.deepEqual(merged, { stage1: { temperature: 0, max_tokens: 500 } });
  });

  it("mergeConfig keeps omitted maps and replaces provided maps", () => {
    const merged = mergeConfig(
      {
        stage1: {
          routing_metadata_fields: { framing: { type: "string" } },
        },
        stage2: {
          bucket: {
            type: "choice",
            instructions: "Default bucket",
            criteria: { archive: "A", feature: "B" },
          },
        },
      },
      {
        stage2: {
          bucket: { criteria: { keep: "Keep", drop: "Drop" } },
        },
      },
    ) as {
      stage1: { routing_metadata_fields: Record<string, unknown> };
      stage2: { bucket: { instructions: string; criteria: Record<string, string> } };
    };
    assert.deepEqual(Object.keys(merged.stage1.routing_metadata_fields), ["framing"]);
    assert.equal(merged.stage2.bucket.instructions, "Default bucket");
    assert.deepEqual(merged.stage2.bucket.criteria, { keep: "Keep", drop: "Drop" });
  });
});
