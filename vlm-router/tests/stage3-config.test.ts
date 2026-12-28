import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { loadConfig, mergeConfig, validateConfig } from "../src/config.js";

function writeOverride(contents: unknown): string {
  const dir = mkdtempSync(path.join(tmpdir(), "vlm-rewrite-config-"));
  const overridePath = path.join(dir, "config.local.json");
  writeFileSync(overridePath, JSON.stringify(contents));
  return overridePath;
}

describe("stage3 config", () => {
  it("loads committed stage3 defaults", () => {
    const config = loadConfig();
    assert.ok(config.stage3.system_prompt.length > 0);
    assert.ok(config.stage3.user_prompt.length > 0);
    assert.equal(config.stage3.temperature, 0.4);
    assert.equal(config.stage3.max_tokens, 800);
    assert.equal(config.stage3.include_routing_metadata, true);
  });

  it("merges a local stage3 override and replaces maps wholesale", () => {
    const overridePath = writeOverride({
      stage3: {
        system_prompt: "Local rewrite prompt.",
        temperature: 0.2,
        filter: { bucket: "feature" },
        ladders: { priority_tier: ["low", "high"] },
        bumps: { priority_tier: "+1", bucket: "archive" },
        preserve_fields: ["bucket", "priority_tier"],
        include_routing_metadata: false,
      },
    });
    const config = loadConfig(overridePath);
    assert.equal(config.stage3.system_prompt, "Local rewrite prompt.");
    assert.equal(config.stage3.user_prompt.length > 0, true);
    assert.equal(config.stage3.temperature, 0.2);
    assert.equal(config.stage3.max_tokens, 800);
    assert.deepEqual(config.stage3.filter, { bucket: ["feature"] });
    assert.deepEqual(config.stage3.ladders, { priority_tier: ["low", "high"] });
    assert.equal(config.stage3.bumps.priority_tier, 1);
    assert.equal(config.stage3.bumps.bucket, "archive");
    assert.deepEqual(config.stage3.preserve_fields, ["bucket", "priority_tier"]);
    assert.equal(config.stage3.include_routing_metadata, false);
  });

  it("keeps example stage3 maps when a local file omits them", () => {
    const merged = mergeConfig(
      {
        stage3: {
          filter: { bucket: ["feature"] },
          ladders: { priority_tier: ["low", "medium", "high"] },
          bumps: { priority_tier: 1 },
          preserve_fields: ["bucket"],
        },
      },
      { stage3: { temperature: 0.1 } },
    ) as {
      stage3: {
        temperature: number;
        filter: Record<string, string[]>;
        preserve_fields: string[];
      };
    };
    assert.equal(merged.stage3.temperature, 0.1);
    assert.deepEqual(merged.stage3.filter, { bucket: ["feature"] });
    assert.deepEqual(merged.stage3.preserve_fields, ["bucket"]);
  });

  it("applies stage3 defaults for omitted optional fields", () => {
    const config = validateConfig({
      stage1: loadConfig().stage1,
      stage2: {
        bucket: {
          type: "choice",
          instructions: "Choose a bucket.",
          criteria: { keep: "Keep", drop: "Drop" },
        },
      },
      stage3: {
        system_prompt: "Rewrite catalog captions.",
        user_prompt: "Produce a target prompt.",
      },
    });
    assert.equal(config.stage3.temperature, 0.4);
    assert.equal(config.stage3.max_tokens, 800);
    assert.deepEqual(config.stage3.filter, {});
    assert.deepEqual(config.stage3.ladders, {});
    assert.deepEqual(config.stage3.bumps, {});
    assert.deepEqual(config.stage3.preserve_fields, []);
    assert.equal(config.stage3.include_routing_metadata, true);
  });

  it("rejects invalid stage3 maps and integer bumps without ladders", () => {
    const base = {
      stage1: loadConfig().stage1,
      stage2: {
        bucket: {
          type: "choice",
          instructions: "Choose a bucket.",
          criteria: { keep: "Keep", drop: "Drop" },
        },
      },
    };
    assert.throws(
      () =>
        validateConfig({
          ...base,
          stage3: {
            system_prompt: "Rewrite.",
            user_prompt: "Rewrite.",
            filter: { bucket: 3 },
          },
        }),
      /stage3.filter.bucket/,
    );
    assert.throws(
      () =>
        validateConfig({
          ...base,
          stage3: {
            system_prompt: "Rewrite.",
            user_prompt: "Rewrite.",
            bumps: { priority_tier: 1 },
          },
        }),
      /stage3.ladders.priority_tier is missing/,
    );
    assert.throws(
      () =>
        validateConfig({
          ...base,
          stage3: {
            system_prompt: "Rewrite.",
            user_prompt: "Rewrite.",
            include_routing_metadata: "yes",
          },
        }),
      /include_routing_metadata must be a boolean/,
    );
  });
});
