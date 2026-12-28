import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildRewriteUserContent, planRewrite } from "./stage3-plan.js";
import type { Stage3Client } from "./stage3.js";
import type { RewriteRecord, RouterConfig, Stage3Result } from "./types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function defaultRewriteOutputPath(inputPath: string): string {
  const resolved = path.resolve(inputPath);
  const dir = path.dirname(resolved);
  const ext = path.extname(resolved);
  const base = path.basename(resolved, ext);
  const suffix = ext === "" ? ".jsonl" : ext;
  return path.join(dir, `${base}.rewritten${suffix}`);
}

export function readJsonlRecords(inputPath: string): Array<{
  lineNumber: number;
  raw: string;
  record?: Record<string, unknown>;
  error?: string;
}> {
  const contents = readFileSync(inputPath, "utf8");
  const lines = contents.split(/\r?\n/);
  const records: Array<{
    lineNumber: number;
    raw: string;
    record?: Record<string, unknown>;
    error?: string;
  }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index] ?? "";
    if (raw.trim() === "") continue;
    const lineNumber = index + 1;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isPlainObject(parsed)) {
        records.push({
          lineNumber,
          raw,
          error: `Line ${lineNumber} is not a JSON object`,
        });
        continue;
      }
      records.push({ lineNumber, raw, record: parsed });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      records.push({
        lineNumber,
        raw,
        error: `Line ${lineNumber} is not valid JSON: ${message}`,
      });
    }
  }
  return records;
}

function attachStage3(
  record: Record<string, unknown>,
  stage3: Stage3Result,
): RewriteRecord {
  return {
    ...(record as RewriteRecord),
    stage3,
  };
}

function errorRecord(
  source: Record<string, unknown> | undefined,
  raw: string,
  message: string,
): RewriteRecord {
  if (source) {
    return attachStage3(source, { skipped: false, error: message });
  }
  return {
    source: "",
    detailed_caption: "",
    routing_metadata: {},
    decisions: {},
    raw,
    stage3: { skipped: false, error: message },
  };
}

export async function runRewrite(options: {
  inputPath: string;
  outputPath: string;
  config: RouterConfig;
  client: Stage3Client;
  limit?: number;
}): Promise<RewriteRecord[]> {
  const inputResolved = path.resolve(options.inputPath);
  const outputResolved = path.resolve(options.outputPath);
  if (inputResolved === outputResolved) {
    throw new Error("Refusing to overwrite the input JSONL; choose a different --output path");
  }

  const loaded = readJsonlRecords(options.inputPath);
  const selected =
    options.limit === undefined ? loaded : loaded.slice(0, options.limit);

  mkdirSync(path.dirname(outputResolved), { recursive: true });
  writeFileSync(outputResolved, "", "utf8");

  const written: RewriteRecord[] = [];
  for (const item of selected) {
    let output: RewriteRecord;
    try {
      if (item.error || !item.record) {
        output = errorRecord(item.record, item.raw, item.error ?? "Invalid JSONL record");
      } else {
        output = await rewriteOne(item.record, options.config, options.client);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      output = errorRecord(item.record, item.raw, message);
    }
    appendFileSync(outputResolved, `${JSON.stringify(output)}\n`, "utf8");
    written.push(output);
  }
  return written;
}

async function rewriteOne(
  record: Record<string, unknown>,
  config: RouterConfig,
  client: Stage3Client,
): Promise<RewriteRecord> {
  if (typeof record.detailed_caption !== "string" || record.detailed_caption.trim() === "") {
    throw new Error("Record is missing detailed_caption");
  }

  const plan = planRewrite(record.decisions, config.stage3);
  if (plan.skipped) {
    const stage3: Stage3Result = {
      skipped: true,
      target_attributes: plan.target_attributes,
      preserved_attributes: plan.preserved_attributes,
    };
    if (plan.reason) stage3.reason = plan.reason;
    return attachStage3(record, stage3);
  }

  const userContent = buildRewriteUserContent({
    stage3: config.stage3,
    detailedCaption: record.detailed_caption,
    routingMetadata: record.routing_metadata,
    plan,
    stage2Questions: config.stage2.questions,
  });
  if (userContent.includes("data:image/") || userContent.includes("image_url")) {
    throw new Error("Stage 3 rewrite prompt must be text-only");
  }

  const rewritten = await client.rewrite(userContent);
  return attachStage3(record, {
    skipped: false,
    target_attributes: plan.target_attributes,
    preserved_attributes: plan.preserved_attributes,
    rewritten_prompt: rewritten,
  });
}
