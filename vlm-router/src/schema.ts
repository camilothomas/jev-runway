import type { JsonSchema, RoutingFieldSchema, Stage1Config } from "./types.js";

function fieldToSchema(field: RoutingFieldSchema): JsonSchema {
  if (field.type === "array") {
    const schema: JsonSchema = {
      type: "array",
      items: { type: field.items?.type ?? "string" },
    };
    if (field.description) schema.description = field.description;
    return schema;
  }
  const schema: JsonSchema = { type: field.type };
  if (field.description) schema.description = field.description;
  return schema;
}

export function buildStage1JsonSchema(stage1: Stage1Config): {
  name: string;
  strict: true;
  schema: JsonSchema;
} {
  const properties: Record<string, JsonSchema> = {};
  const required: string[] = [];
  for (const [name, field] of Object.entries(stage1.routing_metadata_fields)) {
    properties[name] = fieldToSchema(field);
    required.push(name);
  }
  return {
    name: "image_catalog_extraction",
    strict: true,
    schema: {
      type: "object",
      additionalProperties: false,
      required: ["detailed_caption", "routing_metadata"],
      properties: {
        detailed_caption: {
          type: "string",
          description:
            "Full prose description of the image. Saved locally and never forwarded to routing.",
        },
        routing_metadata: {
          type: "object",
          additionalProperties: false,
          required,
          properties,
          description:
            "Compact abstract attributes forwarded to the decision router.",
        },
      },
    },
  };
}
