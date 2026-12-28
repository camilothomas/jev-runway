import type { FetchLike } from "./types.js";

const RETRYABLE = new Set([408, 429, 502, 503, 504]);

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function fetchWithRetry(
  fetchImpl: FetchLike,
  url: string,
  init: RequestInit,
  options: {
    label: string;
    retries?: number;
    sleepImpl?: (ms: number) => Promise<void>;
  },
): Promise<Response> {
  const retries = options.retries ?? 5;
  const sleepImpl = options.sleepImpl ?? sleep;
  let delay = 1000;
  let lastError: Error | undefined;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const response = await fetchImpl(url, init);
      if (response.ok || !RETRYABLE.has(response.status) || attempt === retries) {
        return response;
      }
      lastError = new Error(`${options.label} failed with HTTP ${response.status}`);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      if (attempt === retries) throw lastError;
    }
    await sleepImpl(delay);
    delay = Math.min(delay * 2, 8000);
  }

  throw lastError ?? new Error(`${options.label} failed`);
}
