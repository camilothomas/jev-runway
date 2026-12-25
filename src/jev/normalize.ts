import type {
  ChoiceAnswer,
  JevAnswer,
  JevQuestions,
  JevUsage,
  NoulAnswer,
  ScoreAnswer,
} from "./types.js";

export function normalizeAnswers(
  rawAnswers: unknown,
  questions: JevQuestions,
): Record<string, JevAnswer> {
  if (!rawAnswers || typeof rawAnswers !== "object") {
    throw new Error("Jev response is missing answers");
  }
  const source = rawAnswers as Record<string, unknown>;
  const answers: Record<string, JevAnswer> = {};
  for (const [name, question] of Object.entries(questions)) {
    const raw = source[name];
    if (!raw || typeof raw !== "object") {
      throw new Error(`Jev response is missing answer "${name}"`);
    }
    answers[name] = normalizeAnswer(raw as Record<string, unknown>, question.type, question);
  }
  return answers;
}

export function normalizeUsage(raw: unknown): JevUsage {
  if (!raw || typeof raw !== "object") {
    return { input_tokens: null, output_tokens: null, cost: null };
  }
  const usage = raw as Record<string, unknown>;
  return {
    input_tokens: asNumber(usage.input_tokens),
    output_tokens: asNumber(usage.output_tokens),
    cost: asNumber(usage.cost),
  };
}

function normalizeAnswer(
  raw: Record<string, unknown>,
  expected: "noul" | "choice" | "score",
  question: JevQuestions[string],
): JevAnswer {
  const type = typeof raw.type === "string" ? raw.type : expected;
  if (type === "noul" || expected === "noul") {
    return normalizeNoul(raw);
  }
  if (type === "choice" || expected === "choice") {
    return normalizeChoice(raw, question.type === "choice" ? Object.keys(question.criteria) : []);
  }
  return normalizeScore(raw, question.type === "score" ? question.criteria : []);
}

function normalizeNoul(raw: Record<string, unknown>): NoulAnswer {
  const noul = asNumber(raw.noul);
  if (noul === null) throw new Error("Noul answer is missing probability");
  const confidence = asNumber(raw.confidence) ?? clamp(Math.abs(noul - 0.5) * 2, 0, 1);
  return { type: "noul", noul, confidence };
}

function normalizeChoice(raw: Record<string, unknown>, labels: string[]): ChoiceAnswer {
  const choice = typeof raw.choice === "string" ? raw.choice : "";
  if (!choice) throw new Error("Choice answer is missing selected label");
  const probabilities = asNumberMap(raw.probabilities);
  if (Object.keys(probabilities).length === 0) {
    for (const label of labels) {
      probabilities[label] = label === choice ? 1 : 0;
    }
  }
  const confidence =
    asNumber(raw.confidence) ?? probabilities[choice] ?? Math.max(0, ...Object.values(probabilities));
  return { type: "choice", choice, confidence, probabilities };
}

function normalizeScore(raw: Record<string, unknown>, criteria: readonly string[]): ScoreAnswer {
  const score = asNumber(raw.score);
  if (score === null) throw new Error("Score answer is missing value");
  const probabilities = asNumberMap(raw.probabilities);
  const legend = asStringMap(raw.legend);
  if (Object.keys(legend).length === 0) {
    criteria.forEach((label, index) => {
      legend[String(index)] = label;
    });
  }
  const confidence = asNumber(raw.confidence) ?? peak(probabilities) ?? 0.5;
  return { type: "score", score, confidence, probabilities, legend };
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asNumberMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "number" && Number.isFinite(entry)) out[key] = entry;
  }
  return out;
}

function asStringMap(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

function peak(values: Record<string, number>): number | null {
  const nums = Object.values(values);
  return nums.length ? Math.max(...nums) : null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
