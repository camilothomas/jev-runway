const MAX_OPTIONS = 20;
const LETTERS = "ABCDEFGHIJKLMNOPQRST";

export type LabeledOption = {
  letter: string;
  key: string;
  description: string;
};

export type TopLogprob = {
  token?: unknown;
  logprob?: unknown;
};

export function optionLetters(count: number): string[] {
  if (count < 2) {
    throw new Error("A logprobs decision needs at least two options");
  }
  if (count > MAX_OPTIONS) {
    throw new Error(`vllm-logprobs supports at most ${MAX_OPTIONS} options`);
  }
  return LETTERS.slice(0, count).split("");
}

export function tokenToLetter(token: string): string | undefined {
  const trimmed = token.trim();
  const match = trimmed.match(/^([A-Za-z])(?:$|[^A-Za-z].*)$/);
  if (!match?.[1]) return undefined;
  const letter = match[1].toUpperCase();
  return LETTERS.includes(letter) ? letter : undefined;
}

export function collectLetterLogprobs(
  topLogprobs: TopLogprob[],
  letters: string[],
): Record<string, number> {
  const found: Record<string, number> = {};
  for (const entry of topLogprobs) {
    if (typeof entry.token !== "string" || typeof entry.logprob !== "number") {
      continue;
    }
    const letter = tokenToLetter(entry.token);
    if (!letter || !letters.includes(letter)) continue;
    const current = found[letter];
    if (current === undefined || entry.logprob > current) {
      found[letter] = entry.logprob;
    }
  }
  return found;
}

export function softmaxWithTemperature(
  logprobs: number[],
  temperature: number,
): number[] {
  if (temperature <= 0) {
    throw new Error("calibration temperature must be greater than 0");
  }
  const scaled = logprobs.map((value) => value / temperature);
  const max = Math.max(...scaled);
  const exps = scaled.map((value) => Math.exp(value - max));
  const sum = exps.reduce((total, value) => total + value, 0);
  return exps.map((value) => value / sum);
}

export function probabilitiesFromTopLogprobs(
  topLogprobs: TopLogprob[],
  letters: string[],
  temperature: number,
): Record<string, number> {
  const found = collectLetterLogprobs(topLogprobs, letters);
  const observed = Object.values(found);
  const floor = (observed.length > 0 ? Math.min(...observed) : 0) - 20;
  const ordered = letters.map((letter) => found[letter] ?? floor);
  const probs = softmaxWithTemperature(ordered, temperature);
  const result: Record<string, number> = {};
  letters.forEach((letter, index) => {
    result[letter] = probs[index] ?? 0;
  });
  return result;
}

export function buildOptionOrderings(
  optionCount: number,
  reads: number,
): number[][] {
  const identity = Array.from({ length: optionCount }, (_, index) => index);
  const orderings: number[][] = [identity];
  for (let read = 1; read < reads; read += 1) {
    if (read % 2 === 1) {
      const shift = read % optionCount;
      orderings.push(identity.map((_, index) => identity[(index + shift) % optionCount]!));
    } else {
      const reversed = [...identity].reverse();
      const shift = Math.max(0, read / 2 - 1) % optionCount;
      orderings.push(reversed.map((_, index) => reversed[(index + shift) % optionCount]!));
    }
  }
  return orderings;
}

export function averageProbabilityMaps(
  maps: Array<Record<string, number>>,
): Record<string, number> {
  if (maps.length === 0) {
    throw new Error("Cannot average an empty probability set");
  }
  const totals: Record<string, number> = {};
  for (const map of maps) {
    for (const [key, value] of Object.entries(map)) {
      totals[key] = (totals[key] ?? 0) + value;
    }
  }
  const averaged: Record<string, number> = {};
  for (const [key, value] of Object.entries(totals)) {
    averaged[key] = value / maps.length;
  }
  return averaged;
}

export function argmaxKey(probabilities: Record<string, number>): string {
  let winner: string | undefined;
  let best = Number.NEGATIVE_INFINITY;
  for (const [key, value] of Object.entries(probabilities)) {
    if (value > best) {
      winner = key;
      best = value;
    }
  }
  if (!winner) {
    throw new Error("No winning option could be selected");
  }
  return winner;
}

export function extractTopLogprobs(payload: unknown): TopLogprob[] {
  if (typeof payload !== "object" || payload === null) {
    throw new Error("vLLM logprobs response was not an object");
  }
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new Error("vLLM logprobs response did not include choices");
  }
  const first = choices[0] as {
    logprobs?: { content?: Array<{ top_logprobs?: unknown }> };
  };
  const top = first.logprobs?.content?.[0]?.top_logprobs;
  if (!Array.isArray(top)) {
    throw new Error(
      "vLLM logprobs response was missing choices[0].logprobs.content[0].top_logprobs",
    );
  }
  return top as TopLogprob[];
}
