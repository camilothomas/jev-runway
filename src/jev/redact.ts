const SECRET_PATTERNS = [
  /sk-or-[A-Za-z0-9_-]+/g,
  /Bearer\s+\S+/gi,
  /OPENROUTER_API_KEY\s*=\s*\S+/gi,
];

/** Strip credential-looking substrings from messages that may reach logs or HTTP clients. */
export function redactSecrets(value: string): string {
  let out = value;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, "[redacted]");
  }
  return out;
}

export function publicErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return redactSecrets(error.message);
  }
  return "Request failed";
}
