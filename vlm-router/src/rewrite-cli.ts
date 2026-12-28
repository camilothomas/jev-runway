#!/usr/bin/env node
import { existsSync } from "node:fs";
import path from "node:path";
import { loadConfig } from "./config.js";
import { loadEnvFiles, optionalEnv, requireEnv } from "./load-env.js";
import { PACKAGE_DIR, REPO_ROOT } from "./paths.js";
import { defaultRewriteOutputPath, runRewrite } from "./rewrite.js";
import { createMockStage3Client, createRunPodStage3Client } from "./stage3.js";
import type { RuntimeEnv } from "./types.js";

type CliArgs = {
  inputPath?: string;
  outputPath?: string;
  configPath?: string;
  dryRun: boolean;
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
  console.log(`Usage: vlm-rewrite <input.jsonl> [options]

Rewrite Stage 1+2 JSONL captions into target prompts with the existing
RunPod Serverless vLLM endpoint in text-only mode.

Options:
  --output <path>     JSONL output path (default: <name>.rewritten.jsonl)
  --config <path>     Optional local config override
  --dry-run           Mock Stage 3; no API keys required
  --limit <n>         Process at most n input records
  --help              Show this help
`);
}

export function parseRewriteArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--help" || token === "-h") {
      args.help = true;
    } else if (token === "--dry-run") {
      args.dryRun = true;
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

export function readRewriteEnv(): RuntimeEnv {
  return {
    runpodApiKey: requireEnv("RUNPOD_API_KEY"),
    runpodEndpointId: requireEnv("RUNPOD_ENDPOINT_ID"),
    vlmModelName: requireEnv("VLM_MODEL_NAME"),
    jevModel: optionalEnv("JEV_MODEL", "typesafe/jev-1.16"),
  };
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  loadEnvFiles();
  const args = parseRewriteArgs(argv);
  if (args.help) {
    printHelp();
    return 0;
  }

  if (!args.inputPath) {
    printHelp();
    throw new Error("Provide a Stage 1+2 JSONL file");
  }

  const inputPath = resolveExistingPath(args.inputPath);
  if (!existsSync(inputPath)) {
    throw new Error(`Input JSONL not found: ${inputPath}`);
  }

  const outputPath = args.outputPath ?? defaultRewriteOutputPath(inputPath);
  const config = loadConfig(args.configPath);
  const client = args.dryRun
    ? createMockStage3Client()
    : createRunPodStage3Client({
        env: readRewriteEnv(),
        stage3: config.stage3,
      });

  const records = await runRewrite({
    inputPath,
    outputPath,
    config,
    client,
    ...(args.limit !== undefined ? { limit: args.limit } : {}),
  });

  const rewritten = records.filter((record) => record.stage3.rewritten_prompt).length;
  const skipped = records.filter((record) => record.stage3.skipped).length;
  const failed = records.filter((record) => record.stage3.error).length;
  console.log(
    `${args.dryRun ? "Dry-run wrote" : "Wrote"} ${records.length} record(s) to ${outputPath}` +
      ` (${rewritten} rewritten, ${skipped} skipped, ${failed} failed)`,
  );
  return 0;
}

const isDirectRun =
  process.argv[1]?.includes("rewrite-cli.ts") ||
  process.argv[1]?.includes("rewrite-cli.js");
if (isDirectRun) {
  main().catch((error: unknown) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(message);
    process.exit(1);
  });
}
