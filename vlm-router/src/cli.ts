#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { loadEnvFiles, optionalEnv, requireEnv } from "./load-env.js";
import { createMockStage1Client, createMockStage2Client } from "./mocks.js";
import {
  DEFAULT_FIXTURE_PATH,
  DEFAULT_OUTPUT_PATH,
  PACKAGE_DIR,
  REPO_ROOT,
} from "./paths.js";
import { runPipeline } from "./pipeline.js";
import { createRunPodStage1Client } from "./stage1.js";
import { createStage2Client } from "./stage2.js";
import type { RuntimeEnv, Stage2Provider } from "./types.js";

type CliArgs = {
  inputPath?: string;
  outputPath: string;
  configPath?: string;
  dryRun: boolean;
  resume: boolean;
  limit?: number;
  help: boolean;
};

function candidateBases(): string[] {
  const bases = [process.cwd()];
  if (process.env.INIT_CWD) bases.push(process.env.INIT_CWD);
  bases.push(REPO_ROOT, PACKAGE_DIR);
  return [...new Set(bases.map((base) => path.resolve(base)))];
}

function resolveExistingPath(inputPath: string): string {
  if (path.isAbsolute(inputPath)) return inputPath;
  for (const base of candidateBases()) {
    const candidate = path.resolve(base, inputPath);
    if (existsSync(candidate)) return candidate;
  }
  return path.resolve(process.cwd(), inputPath);
}

function resolveOutputPath(outputPath: string): string {
  if (path.isAbsolute(outputPath)) return outputPath;
  const base = process.env.INIT_CWD ?? process.cwd();
  return path.resolve(base, outputPath);
}

function printHelp(): void {
  console.log(`Usage: vlm-router <image-or-directory> [options]

Two-stage local pipeline:
  1. Extract a caption and routing_metadata with a RunPod vLLM worker
  2. Route with RunPod vLLM logprobs by default, OpenJev, or hosted Jev on OpenRouter

Options:
  --dry-run           Mock Stage 1 and Stage 2; no API keys required
  --output <path>     JSONL output path (default: output/results.jsonl)
  --config <path>     Optional local config override
  --resume            Skip images that already have a successful JSONL record
  --limit <n>         Process at most n images after resume filtering
  --help              Show this help
`);
}

export function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    outputPath: DEFAULT_OUTPUT_PATH,
    dryRun: false,
    resume: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
    } else if (token === "--resume") {
      args.resume = true;
    } else if (token === "--output") {
      const value = argv[++i];
      if (!value) throw new Error("--output requires a path");
      args.outputPath = resolveOutputPath(value);
    } else if (token === "--config") {
      const value = argv[++i];
      if (!value) throw new Error("--config requires a path");
      args.configPath = resolveExistingPath(value);
    } else if (token === "--limit") {
      const value = argv[++i];
      if (!value) throw new Error("--limit requires a number");
      const parsed = Number(value);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new Error("--limit must be an integer >= 1");
      }
      args.limit = parsed;
    } else if (token?.startsWith("-")) {
      throw new Error(`Unknown option: ${token}`);
    } else if (!args.inputPath && token) {
      args.inputPath = token;
    } else {
      throw new Error(`Unexpected argument: ${token}`);
    }
  }
  return args;
}

export function readRuntimeEnv(
  provider: Stage2Provider,
  stage2?: { endpoint_id?: string; openjev_endpoint_id?: string },
): RuntimeEnv {
  const env: RuntimeEnv = {
    runpodApiKey: requireEnv("RUNPOD_API_KEY"),
    runpodEndpointId: requireEnv("RUNPOD_ENDPOINT_ID"),
    vlmModelName: requireEnv("VLM_MODEL_NAME"),
    jevModel: optionalEnv("JEV_MODEL", "typesafe/jev-1.16"),
  };
  if (provider === "openrouter") {
    env.openrouterApiKey = requireEnv("OPENROUTER_API_KEY");
  }
  if (provider === "openjev") {
    const endpointId =
      stage2?.openjev_endpoint_id ||
      stage2?.endpoint_id ||
      process.env.OPENJEV_ENDPOINT_ID?.trim();
    if (!endpointId) {
      throw new Error("Missing required environment variable: OPENJEV_ENDPOINT_ID");
    }
    env.openjevEndpointId = endpointId;
  }
  return env;
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  loadEnvFiles();
  const args = parseArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  const rawInput = args.inputPath ?? (args.dryRun ? DEFAULT_FIXTURE_PATH : undefined);
  if (!rawInput) {
    printHelp();
    throw new Error("Provide a local image file or directory");
  }
  const inputPath = resolveExistingPath(rawInput);

  const config = loadConfig(args.configPath);
  const allowedFields = Object.keys(config.stage1.routing_metadata_fields);

  const clients = args.dryRun
    ? {
        stage1: createMockStage1Client(allowedFields),
        stage2: createMockStage2Client(allowedFields, config.stage2.questions),
      }
    : (() => {
        const env = readRuntimeEnv(config.stage2.provider, config.stage2);
        return {
          stage1: createRunPodStage1Client({ env, stage1: config.stage1 }),
          stage2: createStage2Client({
            env,
            stage2: config.stage2,
            allowedFields,
          }),
        };
      })();

  const records = await runPipeline({
    inputPath,
    outputPath: args.outputPath,
    config,
    clients,
    resume: args.resume,
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
  });

  const failed = records.filter((record) => record.error).length;
  const wrote = records.length - failed;
  const summary =
    `${args.dryRun ? "Dry-run wrote" : "Wrote"} ${records.length} record(s) to ${args.outputPath}` +
    (failed > 0 ? ` (${wrote} succeeded, ${failed} failed)` : "");
  console.log(summary);
  return 0;
}

const isDirectRun = process.argv[1]?.includes("cli.ts") || process.argv[1]?.includes("cli.js");
if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}
