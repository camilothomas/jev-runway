import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { collectImagePaths, encodeImage } from "./images.js";
import type { Stage1Client } from "./stage1.js";
import type { Stage2Client } from "./stage2.js";
import type { EncodedImage, PipelineRecord, RouterConfig, Stage1Extraction } from "./types.js";

export type PipelineClients = {
  stage1: Stage1Client;
  stage2: Stage2Client;
};

export type PipelineLog = (message: string) => void;

const TRANSIENT_STAGE1_PATTERN =
  /timed out|timeout|TIMED_OUT|FAILED|CANCELLED|HTTP (408|429|500|502|503|504)|ECONNRESET|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isTransientStage1Error(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return TRANSIENT_STAGE1_PATTERN.test(message);
}

export function formatDuration(ms: number): string {
  return `${(ms / 1000).toFixed(1)}s`;
}

export function formatProgressLine(options: {
  index: number;
  total: number;
  filename: string;
  elapsedMs: number;
  error?: string;
}): string {
  const prefix = `[${options.index}/${options.total}] ${options.filename}`;
  if (options.error) {
    return `${prefix} — FAILED: ${options.error}`;
  }
  return `${prefix} — ${formatDuration(options.elapsedMs)}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function completedKeysFromRecord(record: Record<string, unknown>): string[] {
  const keys: string[] = [];
  if (typeof record.source_path === "string" && record.source_path.trim() !== "") {
    keys.push(path.resolve(record.source_path));
  }
  if (typeof record.source === "string" && record.source.trim() !== "") {
    keys.push(record.source);
    keys.push(path.basename(record.source));
  }
  return keys;
}

export function readCompletedImageKeys(outputPath: string): Set<string> {
  const completed = new Set<string>();
  if (!existsSync(outputPath)) return completed;
  const contents = readFileSync(outputPath, "utf8");
  for (const raw of contents.split(/\r?\n/)) {
    if (raw.trim() === "") continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!isPlainObject(parsed)) continue;
      if (typeof parsed.error === "string" && parsed.error.trim() !== "") continue;
      for (const key of completedKeysFromRecord(parsed)) {
        completed.add(key);
      }
    } catch {
      // Ignore malformed lines so a partial write cannot block resume.
    }
  }
  return completed;
}

export function imageAlreadyCompleted(
  imagePath: string,
  completed: Set<string>,
): boolean {
  const resolved = path.resolve(imagePath);
  return completed.has(resolved) || completed.has(path.basename(resolved));
}

export function selectPipelineImages(options: {
  inputPath: string;
  outputPath: string;
  resume?: boolean;
  limit?: number;
}): string[] {
  const images = collectImagePaths(options.inputPath);
  const resume = options.resume === true && existsSync(options.outputPath);
  const pending = resume
    ? images.filter(
        (imagePath) =>
          !imageAlreadyCompleted(imagePath, readCompletedImageKeys(options.outputPath)),
      )
    : images;
  if (options.limit === undefined) return pending;
  return pending.slice(0, options.limit);
}

async function extractWithRetry(
  client: Stage1Client,
  image: EncodedImage,
): Promise<Stage1Extraction> {
  try {
    return await client.extract(image);
  } catch (error) {
    if (!isTransientStage1Error(error)) throw error;
    return await client.extract(image);
  }
}

function successRecord(
  imagePath: string,
  filename: string,
  extraction: Stage1Extraction,
  decisions: PipelineRecord["decisions"],
): PipelineRecord {
  return {
    source: filename,
    source_path: path.resolve(imagePath),
    detailed_caption: extraction.detailed_caption,
    routing_metadata: extraction.routing_metadata,
    decisions,
  };
}

function failureRecord(imagePath: string, message: string): PipelineRecord {
  return {
    source: path.basename(imagePath),
    source_path: path.resolve(imagePath),
    detailed_caption: "",
    routing_metadata: {},
    decisions: {},
    error: message,
  };
}

function appendRecord(outputPath: string, record: PipelineRecord): void {
  appendFileSync(outputPath, `${JSON.stringify(record)}\n`, "utf8");
}

export async function runPipeline(options: {
  inputPath: string;
  outputPath: string;
  config: RouterConfig;
  clients: PipelineClients;
  resume?: boolean;
  limit?: number;
  log?: PipelineLog;
}): Promise<PipelineRecord[]> {
  const log = options.log ?? console.log;
  const resume = options.resume === true && existsSync(options.outputPath);
  const images = selectPipelineImages({
    inputPath: options.inputPath,
    outputPath: options.outputPath,
    ...(options.resume !== undefined ? { resume: options.resume } : {}),
    ...(options.limit !== undefined ? { limit: options.limit } : {}),
  });

  mkdirSync(path.dirname(options.outputPath), { recursive: true });
  if (!resume) {
    writeFileSync(options.outputPath, "", "utf8");
  }

  const records: PipelineRecord[] = [];
  const total = images.length;

  for (let index = 0; index < images.length; index += 1) {
    const imagePath = images[index]!;
    const filename = path.basename(imagePath);
    const started = Date.now();
    let record: PipelineRecord;
    try {
      const encoded = encodeImage(imagePath);
      const extraction = await extractWithRetry(options.clients.stage1, encoded);
      const decisions = await options.clients.stage2.decide(extraction);
      record = successRecord(imagePath, encoded.filename, extraction, decisions);
    } catch (error) {
      record = failureRecord(imagePath, errorMessage(error));
    }

    appendRecord(options.outputPath, record);
    records.push(record);

    const elapsedMs = Date.now() - started;
    if (record.error) {
      log(
        formatProgressLine({
          index: index + 1,
          total,
          filename,
          elapsedMs,
          error: record.error,
        }),
      );
    } else {
      log(
        formatProgressLine({
          index: index + 1,
          total,
          filename,
          elapsedMs,
        }),
      );
    }
  }

  return records;
}
