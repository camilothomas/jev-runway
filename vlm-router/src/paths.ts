import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

export const PACKAGE_DIR = path.resolve(here, "..");
export const REPO_ROOT = path.resolve(PACKAGE_DIR, "..");
export const EXAMPLE_CONFIG_PATH = path.join(PACKAGE_DIR, "config.example.json");
export const LOCAL_CONFIG_PATH = path.join(PACKAGE_DIR, "config.local.json");
export const DEFAULT_OUTPUT_PATH = path.join(REPO_ROOT, "output", "results.jsonl");
export const DEFAULT_FIXTURE_PATH = path.join(PACKAGE_DIR, "fixtures", "sample.png");
