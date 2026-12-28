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
  Stage2Execution,
  Stage2Provider,
  Stage2QuestionConfig,
  Stage3Bump,
  Stage3Bumps,
  Stage3Config,
  Stage3Filter,
  Stage3Ladders,
} from "./types.js";

const QUESTION_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STAGE2_SETTING_KEYS = new Set([
  "provider",
  "include_caption",
  "calibration_temperature",
  "shuffle_reads",
  "execution",
  "endpoint_id",
  "openjev_endpoint_id",
  "base_url",
  "model",
  "openjev_repeat",
  "openjev_temperature",
  "questions",
]);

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
  replaceIfProvided(merged, override, "stage3", "filter");
  replaceIfProvided(merged, override, "stage3", "ladders");
  replaceIfProvided(merged, override, "stage3", "bumps");
  replaceIfProvided(merged, override, "stage3", "preserve_fields");

  if (isPlainObject(override.stage2) && isPlainObject(merged.stage2)) {
    replaceQuestionCriteria(merged.stage2, override.stage2);
    if (isPlainObject(override.stage2.questions) && isPlainObject(merged.stage2.questions)) {
      replaceQuestionCriteria(merged.stage2.questions, override.stage2.questions);
    }
  }

  return merged;
}

function replaceQuestionCriteria(
  mergedStage2: Record<string, unknown>,
  overrideStage2: Record<string, unknown>,
): void {
  for (const [questionId, question] of Object.entries(overrideStage2)) {
    if (STAGE2_SETTING_KEYS.has(questionId)) continue;
    if (!isPlainObject(question) || !("criteria" in question)) continue;
    const mergedQuestion = mergedStage2[questionId];
    if (isPlainObject(mergedQuestion)) {
      mergedQuestion.criteria = question.criteria;
    }
  }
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

function optionalString(value: unknown, label: string): string | undefined {
  if (value === undefined) return undefined;
  return assertString(value, label);
}

function validateProvider(value: unknown): Stage2Provider {
  if (value === undefined) return "vllm-logprobs";
  if (value === "vllm-logprobs" || value === "openjev" || value === "openrouter") {
    return value;
  }
  throw new Error(
    'stage2.provider must be "vllm-logprobs", "openjev", or "openrouter"',
  );
}

function validateExecution(value: unknown): Stage2Execution {
  if (value === undefined) return "sequential";
  if (value === "sequential" || value === "concurrent") return value;
  throw new Error('stage2.execution must be "sequential" or "concurrent"');
}

function collectQuestions(stage2: Record<string, unknown>): Record<string, unknown> {
  const questions: Record<string, unknown> = {};
  if (isPlainObject(stage2.questions)) {
    Object.assign(questions, stage2.questions);
  }
  for (const [key, value] of Object.entries(stage2)) {
    if (STAGE2_SETTING_KEYS.has(key)) continue;
    questions[key] = value;
  }
  return questions;
}

function validateStage2(stage2: unknown): Stage2Config {
  if (!isPlainObject(stage2)) {
    throw new Error("Config is missing stage2");
  }
  const rawQuestions = collectQuestions(stage2);
  if (Object.keys(rawQuestions).length === 0) {
    throw new Error("Config is missing stage2 questions");
  }
  const questions: Record<string, Stage2QuestionConfig> = {};
  for (const [questionId, question] of Object.entries(rawQuestions)) {
    if (!QUESTION_ID.test(questionId)) {
      throw new Error(
        `Stage 2 question id ${questionId} must be 1-64 letters, digits, underscores, or hyphens`,
      );
    }
    questions[questionId] = validateQuestion(question, `stage2.${questionId}`);
  }

  const includeCaption = stage2.include_caption;
  if (includeCaption !== undefined && typeof includeCaption !== "boolean") {
    throw new Error("stage2.include_caption must be a boolean");
  }
  const calibration =
    stage2.calibration_temperature === undefined
      ? 1
      : assertNumber(stage2.calibration_temperature, "stage2.calibration_temperature");
  if (calibration <= 0) {
    throw new Error("stage2.calibration_temperature must be greater than 0");
  }
  const shuffleReads =
    stage2.shuffle_reads === undefined
      ? 1
      : assertNumber(stage2.shuffle_reads, "stage2.shuffle_reads");
  if (!Number.isInteger(shuffleReads) || shuffleReads < 1) {
    throw new Error("stage2.shuffle_reads must be an integer >= 1");
  }

  const openjevRepeat = stage2.openjev_repeat;
  if (openjevRepeat !== undefined && typeof openjevRepeat !== "boolean") {
    throw new Error("stage2.openjev_repeat must be a boolean");
  }
  const openjevTemperature =
    stage2.openjev_temperature === undefined
      ? 0.85
      : assertNumber(stage2.openjev_temperature, "stage2.openjev_temperature");
  if (openjevTemperature <= 0) {
    throw new Error("stage2.openjev_temperature must be greater than 0");
  }

  const config: Stage2Config = {
    provider: validateProvider(stage2.provider),
    include_caption: includeCaption === true,
    calibration_temperature: calibration,
    shuffle_reads: shuffleReads,
    execution: validateExecution(stage2.execution),
    openjev_repeat: openjevRepeat !== false,
    openjev_temperature: openjevTemperature,
    questions,
  };
  const endpointId = optionalString(stage2.endpoint_id, "stage2.endpoint_id");
  const openjevEndpointId = optionalString(
    stage2.openjev_endpoint_id,
    "stage2.openjev_endpoint_id",
  );
  const baseUrl = optionalString(stage2.base_url, "stage2.base_url");
  const model = optionalString(stage2.model, "stage2.model");
  if (endpointId) config.endpoint_id = endpointId;
  if (openjevEndpointId) config.openjev_endpoint_id = openjevEndpointId;
  if (baseUrl) config.base_url = baseUrl;
  if (model) config.model = model;
  return config;
}

export function applyStage2EnvOverrides(config: RouterConfig): RouterConfig {
  const provider = process.env.STAGE2_PROVIDER?.trim();
  if (!provider) return config;
  if (
    provider !== "vllm-logprobs" &&
    provider !== "openjev" &&
    provider !== "openrouter"
  ) {
    throw new Error(
      'STAGE2_PROVIDER must be "vllm-logprobs", "openjev", or "openrouter"',
    );
  }
  return {
    ...config,
    stage2: {
      ...config.stage2,
      provider,
    },
  };
}

function assertQuestionId(value: string, label: string): string {
  if (!QUESTION_ID.test(value)) {
    throw new Error(
      `${label} must be 1-64 letters, digits, underscores, or hyphens`,
    );
  }
  return value;
}

function validateStringList(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error(`Config field ${label} must be a non-empty array of strings`);
  }
  return value.map((item, index) => assertString(item, `${label}[${index}]`));
}

function validateFilter(value: unknown): Stage3Filter {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new Error("stage3.filter must be an object");
  }
  const filter: Stage3Filter = {};
  for (const [questionId, allowed] of Object.entries(value)) {
    assertQuestionId(questionId, `stage3.filter.${questionId}`);
    if (typeof allowed === "string") {
      filter[questionId] = [assertString(allowed, `stage3.filter.${questionId}`)];
      continue;
    }
    filter[questionId] = validateStringList(allowed, `stage3.filter.${questionId}`);
  }
  return filter;
}

function validateLadders(value: unknown): Stage3Ladders {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new Error("stage3.ladders must be an object");
  }
  const ladders: Stage3Ladders = {};
  for (const [questionId, tiers] of Object.entries(value)) {
    assertQuestionId(questionId, `stage3.ladders.${questionId}`);
    const parsed = validateStringList(tiers, `stage3.ladders.${questionId}`);
    if (new Set(parsed).size !== parsed.length) {
      throw new Error(`stage3.ladders.${questionId} must not contain duplicate tiers`);
    }
    ladders[questionId] = parsed;
  }
  return ladders;
}

function parseBump(value: unknown, label: string): Stage3Bump {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      throw new Error(`Config field ${label} must be a signed integer or a string override`);
    }
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") {
      throw new Error(`Config field ${label} must be a signed integer or a string override`);
    }
    if (/^[+-]?\d+$/.test(trimmed)) {
      return Number(trimmed);
    }
    return trimmed;
  }
  throw new Error(`Config field ${label} must be a signed integer or a string override`);
}

function validateBumps(value: unknown, ladders: Stage3Ladders): Stage3Bumps {
  if (value === undefined) return {};
  if (!isPlainObject(value)) {
    throw new Error("stage3.bumps must be an object");
  }
  const bumps: Stage3Bumps = {};
  for (const [questionId, bump] of Object.entries(value)) {
    assertQuestionId(questionId, `stage3.bumps.${questionId}`);
    const parsed = parseBump(bump, `stage3.bumps.${questionId}`);
    if (typeof parsed === "number" && !(questionId in ladders)) {
      throw new Error(
        `stage3.bumps.${questionId} is a step shift but stage3.ladders.${questionId} is missing`,
      );
    }
    bumps[questionId] = parsed;
  }
  return bumps;
}

function validatePreserveFields(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new Error("stage3.preserve_fields must be an array of Stage 2 question IDs");
  }
  return value.map((item, index) => {
    const questionId = assertString(item, `stage3.preserve_fields[${index}]`);
    return assertQuestionId(questionId, `stage3.preserve_fields[${index}]`);
  });
}

function validateStage3(stage3: unknown): Stage3Config {
  if (!isPlainObject(stage3)) {
    throw new Error("Config is missing stage3");
  }
  const temperature =
    stage3.temperature === undefined
      ? 0.4
      : assertNumber(stage3.temperature, "stage3.temperature");
  const maxTokens =
    stage3.max_tokens === undefined
      ? 800
      : assertNumber(stage3.max_tokens, "stage3.max_tokens");
  if (!Number.isInteger(maxTokens) || maxTokens < 1) {
    throw new Error("stage3.max_tokens must be an integer >= 1");
  }
  const includeRoutingMetadata = stage3.include_routing_metadata;
  if (
    includeRoutingMetadata !== undefined &&
    typeof includeRoutingMetadata !== "boolean"
  ) {
    throw new Error("stage3.include_routing_metadata must be a boolean");
  }
  const ladders = validateLadders(stage3.ladders);
  return {
    system_prompt: assertString(stage3.system_prompt, "stage3.system_prompt"),
    user_prompt: assertString(stage3.user_prompt, "stage3.user_prompt"),
    temperature,
    max_tokens: maxTokens,
    filter: validateFilter(stage3.filter),
    ladders,
    bumps: validateBumps(stage3.bumps, ladders),
    preserve_fields: validatePreserveFields(stage3.preserve_fields),
    include_routing_metadata: includeRoutingMetadata !== false,
  };
}

export function validateConfig(raw: unknown): RouterConfig {
  if (!isPlainObject(raw)) {
    throw new Error("Config must be a JSON object");
  }
  return {
    stage1: validateStage1(raw.stage1),
    stage2: validateStage2(raw.stage2),
    stage3: validateStage3(raw.stage3),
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
  return applyStage2EnvOverrides(validateConfig(merged));
}
