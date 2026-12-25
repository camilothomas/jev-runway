import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Repository root, whether running from `src/` via tsx or `dist/` after build. */
export function projectRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}
