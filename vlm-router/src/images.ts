import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { EncodedImage } from "./types.js";

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const MAX_PAYLOAD_BYTES = 10 * 1024 * 1024;

export function mimeTypeForPath(filePath: string): string | undefined {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()];
}

export function collectImagePaths(inputPath: string): string[] {
  const resolved = path.resolve(inputPath);
  const stats = statSync(resolved);
  if (stats.isFile()) {
    if (!mimeTypeForPath(resolved)) {
      throw new Error(`Unsupported image type: ${resolved}`);
    }
    return [resolved];
  }
  if (!stats.isDirectory()) {
    throw new Error(`Path is neither a file nor a directory: ${resolved}`);
  }
  const files = readdirSync(resolved)
    .map((name) => path.join(resolved, name))
    .filter((filePath) => {
      try {
        return statSync(filePath).isFile() && Boolean(mimeTypeForPath(filePath));
      } catch {
        return false;
      }
    })
    .sort((a, b) => a.localeCompare(b));
  if (files.length === 0) {
    throw new Error(`No supported images found in directory: ${resolved}`);
  }
  return files;
}

export function encodeImage(filePath: string): EncodedImage {
  const mimeType = mimeTypeForPath(filePath);
  if (!mimeType) {
    throw new Error(`Unsupported image type: ${filePath}`);
  }
  const bytes = readFileSync(filePath);
  const base64 = bytes.toString("base64");
  const dataUri = `data:${mimeType};base64,${base64}`;
  if (Buffer.byteLength(dataUri, "utf8") > MAX_PAYLOAD_BYTES) {
    throw new Error(
      `Encoded image exceeds the 10 MB RunPod payload limit: ${filePath}`,
    );
  }
  return {
    sourcePath: filePath,
    filename: path.basename(filePath),
    mimeType,
    dataUri,
  };
}
