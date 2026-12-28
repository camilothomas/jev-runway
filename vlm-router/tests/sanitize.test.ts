import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  assertNoSensitiveStage2Data,
  parseStage1Extraction,
  toStage2State,
} from "../src/sanitize.js";

const allowed = ["framing", "lighting", "palette", "setting", "tags", "quality_notes"];

describe("Stage 2 sanitization", () => {
  it("forwards only routing_metadata and drops detailed_caption", () => {
    const extraction = parseStage1Extraction(
      {
        detailed_caption: "A long local-only caption that must stay on disk.",
        routing_metadata: {
          framing: "medium",
          lighting: "even",
          palette: "cool neutrals",
          setting: "studio",
          tags: ["catalog"],
          quality_notes: "sharp",
          extra_unused: "drop-me",
        },
        image_data: "data:image/png;base64,AAAA",
      },
      allowed,
    );

    const state = toStage2State(extraction, allowed);
    assert.deepEqual(Object.keys(state), ["routing_metadata"]);
    assert.equal("detailed_caption" in state, false);
    assert.equal("extra_unused" in state.routing_metadata, false);
    assert.equal(
      JSON.stringify(state).includes("long local-only caption"),
      false,
    );
    assertNoSensitiveStage2Data(state);
  });

  it("rejects Stage 2 payloads that still contain captions or image data", () => {
    assert.throws(
      () =>
        assertNoSensitiveStage2Data({
          routing_metadata: { framing: "close" },
          detailed_caption: "should never be forwarded",
        }),
      /forbidden key detailed_caption/,
    );
    assert.throws(
      () =>
        assertNoSensitiveStage2Data({
          routing_metadata: { preview: "data:image/jpeg;base64,abcd" },
        }),
      /raw image data/,
    );
  });
});
