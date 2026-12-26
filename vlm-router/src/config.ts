import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { EXAMPLE_CONFIG_PATH, LOCAL_CONFIG_PATH } from "./paths.js";
import type {
  RouterConfig,
  RoutingFieldSchema,
  Stage1Config,
  Stage2Config,
} from "./types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return (override === undefined ? base : override) as T;
  }
  const merged: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = merged[key];
    merged[key] =
      isPlainObject(current) && isPlainObject(value)
        ? deepMerge(current, value)
        : value;
  }
  return merged as T;
}

function readJsonFile(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function assertString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`Config field ${label} must be a non-empty string`);
  }
  return value;
}

function assertNumber(value: unknown, label: string): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new Error(`Config field ${label} must be a number`);
  }
  return value;
}

function validateRoutingFields(
  fields: unknown,
): Record<string, RoutingFieldSchema> {
  if (!isPlainObject(fields) || Object.keys(fields).length === 0) {
    throw new Error("stage1.routing_metadata_fields must be a non-empty object");
  }
  const validated: Record<string, RoutingFieldSchema> = {};
  for (const [name, schema] of Object.entries(fields)) {
    if (!isPlainObject(schema) || typeof schema.type !== "string") {
      throw new Error(`routing_metadata field ${name} must declare a type`);
    }
    if (!["string", "number", "boolean", "array"].includes(schema.type)) {
      throw new Error(`routing_metadata field ${name} has unsupported type`);
    }
    validated[name] = schema as RoutingFieldSchema;
  }
  return validated;
}

function validateStage1(stage1: unknown): Stage1Config {
  if (!isPlainObject(stage1)) {
    throw new Error("Config is missing stage1");
  }
  return {
    system_prompt: assertString(stage1.system_prompt, "stage1.system_prompt"),
    user_prompt: assertString(stage1.user_prompt, "stage1.user_prompt"),
    temperature: assertNumber(stage1.temperature, "stage1.temperature"),
    max_tokens: assertNumber(stage1.max_tokens, "stage1.max_tokens"),
    routing_metadata_fields: validateRoutingFields(stage1.routing_metadata_fields),
  };
}

function validateChoice(value: unknown, label: string) {
  if (!isPlainObject(value) || !isPlainObject(value.criteria)) {
    throw new Error(`Config field ${label} must include instructions and criteria`);
  }
  const criteria: Record<string, string> = {};
  for (const [key, description] of Object.entries(value.criteria)) {
    criteria[key] = assertString(description, `${label}.criteria.${key}`);
  }
  if (Object.keys(criteria).length < 2) {
    throw new Error(`${label}.criteria must contain at least two options`);
  }
  return {
    instructions: assertString(value.instructions, `${label}.instructions`),
    criteria,
  };
}

function validateNoul(value: unknown, label: string) {
  if (!isPlainObject(value)) {
    throw new Error(`Config field ${label} must be an object`);
  }
  const result: Stage2Config["second_pass"] = {
    instructions: assertString(value.instructions, `${label}.instructions`),
  };
  if (isPlainObject(value.criteria)) {
    result.criteria = {
      ...(typeof value.criteria.true === "string"
        ? { true: value.criteria.true }
        : {}),
      ...(typeof value.criteria.false === "string"
        ? { false: value.criteria.false }
        : {}),
    };
  }
  return result;
}

function validateScore(value: unknown, label: string) {
  if (!isPlainObject(value) || !Array.isArray(value.criteria)) {
    throw new Error(`Config field ${label} must include ordered criteria`);
  }
  if (value.criteria.length < 2 || value.criteria.length > 10) {
    throw new Error(`${label}.criteria must contain between 2 and 10 levels`);
  }
  return {
    instructions: assertString(value.instructions, `${label}.instructions`),
    criteria: value.criteria.map((level, index) =>
      assertString(level, `${label}.criteria[${index}]`),
    ),
  };
}

function validateStage2(stage2: unknown): Stage2Config {
  if (!isPlainObject(stage2)) {
    throw new Error("Config is missing stage2");
  }
  return {
    bucket: validateChoice(stage2.bucket, "stage2.bucket"),
    second_pass: validateNoul(stage2.second_pass, "stage2.second_pass"),
    priority: validateScore(stage2.priority, "stage2.priority"),
  };
}

export function validateConfig(raw: unknown): RouterConfig {
  if (!isPlainObject(raw)) {
    throw new Error("Config must be a JSON object");
  }
  return {
    stage1: validateStage1(raw.stage1),
    stage2: validateStage2(raw.stage2),
  };
}

export function loadConfig(explicitPath?: string): RouterConfig {
  const example = readJsonFile(EXAMPLE_CONFIG_PATH);
  let merged = example;
  const localPath = explicitPath
    ? path.resolve(explicitPath)
    : LOCAL_CONFIG_PATH;
  if (explicitPath && !existsSync(localPath)) {
    throw new Error(`Config file not found: ${localPath}`);
  }
  if (existsSync(localPath)) {
    merged = deepMerge(example, readJsonFile(localPath));
  }
  return validateConfig(merged);
}
