import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { deepMerge, loadConfig } from "../src/config.js";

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
    assert.deepEqual(Object.keys(config.stage2.bucket.criteria), [
      "archive",
      "feature",
      "review",
      "skip",
    ]);
  });

  it("lets a local override replace prompts and choices", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "vlm-router-config-"));
    const overridePath = path.join(dir, "config.local.json");
    writeFileSync(
      overridePath,
      JSON.stringify({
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
      }),
    );
    const config = loadConfig(overridePath);
    assert.equal(config.stage1.system_prompt, "Local catalog prompt.");
    assert.equal(config.stage2.bucket.criteria.archive, "Store it.");
    assert.equal(config.stage1.user_prompt.length > 0, true);
  });

  it("deep-merges nested objects", () => {
    const merged = deepMerge(
      { stage1: { temperature: 0.1, max_tokens: 500 } },
      { stage1: { temperature: 0 } },
    );
    assert.deepEqual(merged, { stage1: { temperature: 0, max_tokens: 500 } });
  });
});
