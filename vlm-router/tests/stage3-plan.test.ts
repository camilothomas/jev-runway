import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.js";
import {
  applyBump,
  buildRewriteUserContent,
  clampIndex,
  enrichAttributesWithCriteria,
  lookupCriteriaDescription,
  matchFilter,
  planRewrite,
  winnerLabel,
} from "../src/stage3-plan.js";
import type { Stage3Config } from "../src/types.js";

function stage3(overrides: Partial<Stage3Config> = {}): Stage3Config {
  return {
    ...loadConfig().stage3,
    ...overrides,
  };
}

describe("stage3 planning", () => {
  it("reads choice, noul, and score winners", () => {
    assert.equal(winnerLabel({ type: "choice", choice: "feature" }), "feature");
    assert.equal(winnerLabel({ type: "noul", noul: 0.73 }), "true");
    assert.equal(winnerLabel({ type: "noul", noul: 0.2 }), "false");
    assert.equal(
      winnerLabel({
        type: "score",
        score: 2.1,
        probabilities: { "0": 0.1, "1": 0.2, "2": 0.6, "3": 0.1 },
      }),
      "2",
    );
  });

  it("matches string and array filters and skips non-matching winners", () => {
    assert.deepEqual(matchFilter({ bucket: "feature" }, { bucket: ["feature"] }), {
      matched: true,
    });
    assert.deepEqual(
      matchFilter({ bucket: "archive" }, { bucket: ["feature", "archive"] }),
      { matched: true },
    );
    const skipped = matchFilter({ bucket: "skip" }, { bucket: ["feature", "archive"] });
    assert.equal(skipped.matched, false);
    if (!skipped.matched) {
      assert.match(skipped.reason, /bucket=skip/);
    }
  });

  it("bumps ladder tiers and clamps at the ends", () => {
    const ladders = { priority_tier: ["low", "medium", "high"] };
    assert.equal(applyBump("priority_tier", "low", 1, ladders), "medium");
    assert.equal(applyBump("priority_tier", "medium", 1, ladders), "high");
    assert.equal(applyBump("priority_tier", "high", 1, ladders), "high");
    assert.equal(applyBump("priority_tier", "low", -2, ladders), "low");
    assert.equal(clampIndex(8, 3), 2);
    assert.equal(clampIndex(-4, 3), 0);
  });

  it("applies explicit string overrides without using the ladder", () => {
    assert.equal(
      applyBump("priority_tier", "low", "high", {
        priority_tier: ["low", "medium", "high"],
      }),
      "high",
    );
    const plan = planRewrite(
      {
        bucket: { type: "choice", choice: "feature" },
        priority_tier: { type: "choice", choice: "low" },
      },
      stage3({
        filter: {},
        bumps: { priority_tier: "high" },
        preserve_fields: ["bucket"],
      }),
    );
    assert.equal(plan.skipped, false);
    assert.deepEqual(plan.target_attributes, { priority_tier: "high" });
    assert.deepEqual(plan.preserved_attributes, { bucket: "feature" });
  });

  it("plans a filtered rewrite with bumped targets and preserved traits", () => {
    const plan = planRewrite(
      {
        bucket: { type: "choice", choice: "feature" },
        priority_tier: { type: "choice", choice: "medium" },
      },
      stage3(),
    );
    assert.equal(plan.skipped, false);
    assert.deepEqual(plan.target_attributes, { priority_tier: "high" });
    assert.deepEqual(plan.preserved_attributes, { bucket: "feature" });
  });

  it("skips records that miss the configured filter", () => {
    const plan = planRewrite(
      { bucket: { type: "choice", choice: "skip" } },
      stage3(),
    );
    assert.equal(plan.skipped, true);
    assert.match(plan.reason ?? "", /bucket=skip/);
  });

  it("omits routing_metadata from the rewrite prompt when disabled", () => {
    const withMetadata = buildRewriteUserContent({
      stage3: stage3({ include_routing_metadata: true }),
      detailedCaption: "A studio catalog still life.",
      routingMetadata: { setting: "studio" },
      plan: {
        skipped: false,
        target_attributes: { priority_tier: "high" },
        preserved_attributes: { bucket: "feature" },
      },
    });
    assert.match(withMetadata, /routing_metadata/);
    assert.match(withMetadata, /studio/);
    assert.match(withMetadata, /priority_tier/);
    assert.match(withMetadata, /feature/);

    const withoutMetadata = buildRewriteUserContent({
      stage3: stage3({ include_routing_metadata: false }),
      detailedCaption: "A studio catalog still life.",
      routingMetadata: { setting: "studio" },
      plan: {
        skipped: false,
        target_attributes: {},
        preserved_attributes: {},
      },
    });
    assert.equal(withoutMetadata.includes("routing_metadata"), false);
    assert.equal(withoutMetadata.includes("data:image/"), false);
  });

  it("looks up choice, noul, and score criteria descriptions", () => {
    const questions = loadConfig().stage2.questions;
    assert.equal(
      lookupCriteriaDescription(questions.bucket, "feature"),
      "Strong candidate for featured or highlighted placement.",
    );
    assert.equal(
      lookupCriteriaDescription(questions.second_pass, "true"),
      "Quality notes, framing, or the assigned bucket indicate another pass is useful.",
    );
    assert.equal(
      lookupCriteriaDescription(questions.priority, "2"),
      "Normal priority.",
    );
    assert.equal(lookupCriteriaDescription(questions.bucket, "missing"), undefined);
  });

  it("enriches Stage 3 target and preserved attributes with criteria descriptions", () => {
    const config = loadConfig();
    const prompt = buildRewriteUserContent({
      stage3: stage3({ include_routing_metadata: false }),
      detailedCaption: "A studio catalog still life.",
      plan: {
        skipped: false,
        target_attributes: { bucket: "feature", priority: "4" },
        preserved_attributes: { second_pass: "true" },
      },
      stage2Questions: config.stage2.questions,
    });

    assert.match(prompt, /"label": "feature"/);
    assert.match(prompt, /Strong candidate for featured or highlighted placement/);
    assert.match(prompt, /"label": "4"/);
    assert.match(prompt, /Highest priority; handle first/);
    assert.match(prompt, /"label": "true"/);
    assert.match(
      prompt,
      /Quality notes, framing, or the assigned bucket indicate another pass is useful/,
    );
    assert.equal(prompt.includes("data:image/"), false);

    const bare = enrichAttributesWithCriteria(
      { priority_tier: "high" },
      config.stage2.questions,
    );
    assert.deepEqual(bare, { priority_tier: "high" });
  });
});
