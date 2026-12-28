import type { RoutingMetadata, Stage1Extraction, Stage2State } from "./types.js";

const FORBIDDEN_KEYS = new Set([
  "detailed_caption",
  "caption",
  "image",
  "image_url",
  "image_data",
  "data_uri",
  "dataUri",
  "base64",
  "bytes",
  "raw",
]);

export type Stage2SanitizeOptions = {
  allowCaption?: boolean;
};

function looksLikeImagePayload(value: unknown): boolean {
  if (typeof value !== "string") return false;
  return (
    value.startsWith("data:image/") ||
    value.includes(";base64,") ||
    /^[A-Za-z0-9+/]{200,}={0,2}$/.test(value)
  );
}

export function assertNoSensitiveStage2Data(
  value: unknown,
  path = "state",
  options: Stage2SanitizeOptions = {},
): void {
  if (looksLikeImagePayload(value)) {
    throw new Error(`Stage 2 payload contains raw image data at ${path}`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      assertNoSensitiveStage2Data(item, `${path}[${index}]`, options),
    );
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      if (FORBIDDEN_KEYS.has(key) && !(options.allowCaption && key === "detailed_caption")) {
        throw new Error(`Stage 2 payload contains forbidden key ${key} at ${path}`);
      }
      assertNoSensitiveStage2Data(nested, `${path}.${key}`, options);
    }
  }
}

export function pickRoutingMetadata(
  metadata: RoutingMetadata,
  allowedFields: string[],
): RoutingMetadata {
  const picked: RoutingMetadata = {};
  for (const field of allowedFields) {
    if (field in metadata) {
      picked[field] = metadata[field];
    }
  }
  return picked;
}

export function toStage2State(
  extraction: Stage1Extraction,
  allowedFields: string[],
  extras: Omit<Stage2State, "routing_metadata" | "detailed_caption"> = {},
  options: Stage2SanitizeOptions = {},
): Stage2State {
  const state: Stage2State = {
    routing_metadata: pickRoutingMetadata(
      extraction.routing_metadata,
      allowedFields,
    ),
    ...extras,
  };
  if (options.allowCaption) {
    state.detailed_caption = extraction.detailed_caption;
  }
  assertNoSensitiveStage2Data(state, "state", options);
  if (!options.allowCaption) {
    const serialized = JSON.stringify(state);
    if (
      serialized.includes(extraction.detailed_caption) &&
      extraction.detailed_caption
    ) {
      throw new Error("Stage 2 payload leaked detailed_caption");
    }
  }
  return state;
}

export function parseStage1Extraction(
  raw: unknown,
  allowedFields: string[],
): Stage1Extraction {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Stage 1 response was not a JSON object");
  }
  const record = raw as Record<string, unknown>;
  if (typeof record.detailed_caption !== "string" || !record.detailed_caption.trim()) {
    throw new Error("Stage 1 response is missing detailed_caption");
  }
  if (typeof record.routing_metadata !== "object" || record.routing_metadata === null) {
    throw new Error("Stage 1 response is missing routing_metadata");
  }
  return {
    detailed_caption: record.detailed_caption,
    routing_metadata: pickRoutingMetadata(
      record.routing_metadata as RoutingMetadata,
      allowedFields,
    ),
  };
}
