import { config } from "dotenv";
import { resolve } from "node:path";
import { projectRoot } from "./paths.js";

/** Load `.env` from the repo root. Missing files are ignored. Values are never logged. */
export function loadEnv(): void {
  config({ path: resolve(projectRoot(), ".env"), quiet: true });
}
