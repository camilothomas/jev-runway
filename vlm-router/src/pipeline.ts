import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { collectImagePaths, encodeImage } from "./images.js";
import type { Stage1Client } from "./stage1.js";
import type { Stage2Client } from "./stage2.js";
import type { PipelineRecord, RouterConfig } from "./types.js";

export type PipelineClients = {
  stage1: Stage1Client;
  stage2: Stage2Client;
};

export async function runPipeline(options: {
  inputPath: string;
  outputPath: string;
  config: RouterConfig;
  clients: PipelineClients;
}): Promise<PipelineRecord[]> {
  const images = collectImagePaths(options.inputPath);
  const records: PipelineRecord[] = [];

  for (const imagePath of images) {
    const encoded = encodeImage(imagePath);
    const extraction = await options.clients.stage1.extract(encoded);
    const decisions = await options.clients.stage2.decide(extraction);
    records.push({
      source: encoded.filename,
      detailed_caption: extraction.detailed_caption,
      routing_metadata: extraction.routing_metadata,
      decisions,
    });
  }

  mkdirSync(path.dirname(options.outputPath), { recursive: true });
  writeFileSync(
    options.outputPath,
    records.map((record) => JSON.stringify(record)).join("\n") + "\n",
    "utf8",
  );
  return records;
}
