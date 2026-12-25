import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { parseCsv, stringifyCsv } from "../csv.js";
import { enrichTickets, ENRICHED_COLUMNS } from "../enrich.js";
import { loadEnv } from "../load-env.js";
import { modeLabel, resolveMode } from "../jev/client.js";
import { projectRoot } from "../paths.js";

interface CliArgs {
  demo: boolean;
  input: string;
  output: string;
}

async function main(): Promise<void> {
  loadEnv();
  const args = parseArgs(process.argv.slice(2));
  const demo = args.demo || resolveMode() === "demo";
  const mode = demo ? "demo" : "live";

  const csvText = await readFile(args.input, "utf8");
  const { headers, rows } = parseCsv(csvText);
  if (rows.length === 0) {
    throw new Error(`No ticket rows found in ${args.input}`);
  }

  console.log(`Jev CSV enrichment`);
  console.log(`Mode: ${modeLabel(mode)}`);
  console.log(`Input: ${args.input}`);
  console.log(`Rows: ${rows.length}`);

  const enriched = await enrichTickets(rows, { demo });
  const outputHeaders = [...headers, ...ENRICHED_COLUMNS.filter((column) => !headers.includes(column))];
  const outputRows = enriched.map((item) => item.row);

  await mkdir(dirname(args.output), { recursive: true });
  await writeFile(args.output, stringifyCsv(outputHeaders, outputRows), "utf8");

  const totalCost = enriched.reduce((sum, item) => sum + (item.result.usage.cost ?? 0), 0);
  const totalLatency = enriched.reduce((sum, item) => sum + item.result.latencyMs, 0);

  console.log(`Wrote ${outputRows.length} rows to ${args.output}`);
  console.log(`Total latency: ${totalLatency} ms`);
  console.log(`Total cost: $${totalCost.toFixed(8)}`);
  if (mode === "demo") {
    console.log("Demo Mode used deterministic local answers. Set OPENROUTER_API_KEY for Live Jev.");
  }
}

function parseArgs(argv: string[]): CliArgs {
  const root = projectRoot();
  const args: CliArgs = {
    demo: false,
    input: resolve(root, "data/sample_tickets.csv"),
    output: resolve(root, "data/enriched_tickets.csv"),
  };

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === "--demo") {
      args.demo = true;
      continue;
    }
    if (token === "--input") {
      args.input = resolve(argv[++i] ?? "");
      continue;
    }
    if (token === "--output") {
      args.output = resolve(argv[++i] ?? "");
      continue;
    }
    if (token === "--help" || token === "-h") {
      console.log(`Usage: npm run csv:enrich -- [--demo] [--input path] [--output path]`);
      process.exit(0);
    }
    throw new Error(`Unknown argument: ${token}`);
  }
  return args;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "CSV enrichment failed";
  console.error(message);
  process.exit(1);
});
