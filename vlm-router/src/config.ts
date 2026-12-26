import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { EXAMPLE_CONFIG_PATH, LOCAL_CONFIG_PATH } from "./paths.js";
import type {
  ChoiceQuestionConfig,
  NoulQuestionConfig,
  RouterConfig,
  RoutingFieldSchema,
  ScoreQuestionConfig,
  Stage1Config,
  Stage2Config,
  Stage2QuestionConfig,
} from "./types.js";

const QUESTION_ID = /^[A-Za-z0-9_-]{1,64}$/;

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

function replaceIfProvided(
  merged: Record<string, unknown>,
  override: Record<string, unknown>,
  section: string,
  key: string,
): void {
  const overrideSection = override[section];
  if (!isPlainObject(overrideSection) || !(key in overrideSection)) return;
  const mergedSection = merged[section];
  if (!isPlainObject(mergedSection)) return;
  mergedSection[key] = overrideSection[key];
}

export function mergeConfig(base: unknown, override: unknown): unknown {
  const merged = deepMerge(base, override);
  if (!isPlainObject(merged) || !isPlainObject(override)) {
    return merged;
  }

  replaceIfProvided(merged, override, "stage1", "routing_metadata_fields");

  if (isPlainObject(override.stage2) && isPlainObject(merged.stage2)) {
    for (const [questionId, question] of Object.entries(override.stage2)) {
      if (!isPlainObject(question) || !("criteria" in question)) continue;
      const mergedQuestion = merged.stage2[questionId];
      if (isPlainObject(mergedQuestion)) {
        mergedQuestion.criteria = question.criteria;
      }
    }
  }

  return merged;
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

function inferQuestionType(value: Record<string, unknown>): "choice" | "noul" | "score" {
  if (value.type === "choice" || value.type === "noul" || value.type === "score") {
    return value.type;
  }
  if (Array.isArray(value.criteria)) return "score";
  if (isPlainObject(value.criteria)) {
    const keys = Object.keys(value.criteria);
    if (keys.length > 0 && keys.every((key) => key === "true" || key === "false")) {
      return "noul";
    }
    return "choice";
  }
  return "noul";
}

function validateChoice(value: Record<string, unknown>, label: string): ChoiceQuestionConfig {
  if (!isPlainObject(value.criteria)) {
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
    type: "choice",
    instructions: assertString(value.instructions, `${label}.instructions`),
    criteria,
  };
}

function validateNoul(value: Record<string, unknown>, label: string): NoulQuestionConfig {
  const result: NoulQuestionConfig = {
    type: "noul",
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

function validateScore(value: Record<string, unknown>, label: string): ScoreQuestionConfig {
  if (!Array.isArray(value.criteria)) {
    throw new Error(`Config field ${label} must include ordered criteria`);
  }
  if (value.criteria.length < 2 || value.criteria.length > 10) {
    throw new Error(`${label}.criteria must contain between 2 and 10 levels`);
  }
  return {
    type: "score",
    instructions: assertString(value.instructions, `${label}.instructions`),
    criteria: value.criteria.map((level, index) =>
      assertString(level, `${label}.criteria[${index}]`),
    ),
  };
}

function validateQuestion(value: unknown, label: string): Stage2QuestionConfig {
  if (!isPlainObject(value)) {
    throw new Error(`Config field ${label} must be an object`);
  }
  const type = inferQuestionType(value);
  if (type === "choice") return validateChoice(value, label);
  if (type === "score") return validateScore(value, label);
  return validateNoul(value, label);
}

function validateStage2(stage2: unknown): Stage2Config {
  if (!isPlainObject(stage2) || Object.keys(stage2).length === 0) {
    throw new Error("Config is missing stage2 questions");
  }
  const questions: Stage2Config = {};
  for (const [questionId, question] of Object.entries(stage2)) {
    if (!QUESTION_ID.test(questionId)) {
      throw new Error(
        `Stage 2 question id ${questionId} must be 1-64 letters, digits, underscores, or hyphens`,
      );
    }
    questions[questionId] = validateQuestion(question, `stage2.${questionId}`);
  }
  return questions;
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
    merged = mergeConfig(example, readJsonFile(localPath));
  }
  return validateConfig(merged);
}
