import { extractTopLogprobs, softmaxWithTemperature, type TopLogprob } from "./logprobs.js";
import type { Stage2QuestionConfig, Stage2State } from "./types.js";

export const OPENJEV_LETTERS = [
  ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ".split(""),
  ..."abcdefghijklmnopqrstuvwxyz".split(""),
];
export const OPENJEV_READOUT_T = 0.85;
export const OPENJEV_NOUL_T = 1.829074;
export const OPENJEV_NOUL_BIAS = 0;
export const OPENJEV_CONTEXT_WINDOW = 16384;
export const OPENJEV_SCORE_SUFFIX =
  " Rate along the ordered levels below (lowest first).";

export type OpenJevOption = {
  letter: string;
  key: string;
  description: string;
  tokenId: number;
};

export function letterTokenId(letter: string): number {
  if (letter >= "A" && letter <= "Z") {
    return 32 + (letter.charCodeAt(0) - 65);
  }
  if (letter >= "a" && letter <= "z") {
    return 64 + (letter.charCodeAt(0) - 97);
  }
  throw new Error(`Unsupported OpenJev option letter: ${letter}`);
}

export function openjevLetters(count: number): string[] {
  if (count < 1) {
    throw new Error("An OpenJev decision needs at least one option");
  }
  if (count > OPENJEV_LETTERS.length) {
    throw new Error(`OpenJev supports at most ${OPENJEV_LETTERS.length} options`);
  }
  return OPENJEV_LETTERS.slice(0, count);
}

export function formatOptionLine(option: OpenJevOption): string {
  return option.description
    ? `[${option.letter}] ${option.key}: ${option.description}`
    : `[${option.letter}] ${option.key}`;
}

export function buildOpenJevPrompt(
  state: Stage2State,
  instructions: string,
  options: OpenJevOption[],
): string {
  return [
    "State:",
    JSON.stringify(state),
    "",
    `Question: ${instructions}`,
    "Options:",
    ...options.map(formatOptionLine),
    "",
    "Answer with the letter of the best option only.",
  ].join("\n");
}

export function maybeRepeatPrompt(
  prompt: string,
  repeat: boolean,
  contextWindow = OPENJEV_CONTEXT_WINDOW,
): string {
  if (!repeat) return prompt;
  const twice = `${prompt}\n\n${prompt}`;
  const estimatedTokens = Math.ceil(twice.length / 3) + 16;
  if (twice.length > contextWindow * 128 || estimatedTokens > contextWindow) {
    return prompt;
  }
  return twice;
}

export function optionsForQuestion(question: Stage2QuestionConfig): OpenJevOption[] {
  if (question.type === "choice") {
    const entries = Object.entries(question.criteria);
    const letters = openjevLetters(entries.length);
    return entries.map(([key, description], index) => {
      const letter = letters[index]!;
      return {
        letter,
        key,
        description: description ?? "",
        tokenId: letterTokenId(letter),
      };
    });
  }
  if (question.type === "noul") {
    return [
      {
        letter: "A",
        key: "yes",
        description: question.criteria?.true || "The statement is true.",
        tokenId: letterTokenId("A"),
      },
      {
        letter: "B",
        key: "no",
        description: question.criteria?.false || "The statement is false.",
        tokenId: letterTokenId("B"),
      },
    ];
  }
  const letters = openjevLetters(question.criteria.length);
  return question.criteria.map((description, index) => {
    const letter = letters[index]!;
    return {
      letter,
      key: String(index),
      description,
      tokenId: letterTokenId(letter),
    };
  });
}

export function instructionsForQuestion(question: Stage2QuestionConfig): string {
  if (question.type === "score") {
    return `${question.instructions}${OPENJEV_SCORE_SUFFIX}`;
  }
  return question.instructions;
}

function parseTokenId(token: string): number | undefined {
  const match = token.trim().match(/^token_id:(\d+)$/);
  return match ? Number(match[1]) : undefined;
}

function letterFromToken(token: string): string | undefined {
  const trimmed = token.trim();
  if (OPENJEV_LETTERS.includes(trimmed)) return trimmed;
  if (OPENJEV_LETTERS.includes(token)) return token;
  return undefined;
}

export function logprobsForOptions(
  topLogprobs: TopLogprob[],
  options: OpenJevOption[],
): number[] {
  const byTokenId = new Map<number, number>();
  const byLetter = new Map<string, number>();
  let sawTokenIds = false;

  for (const entry of topLogprobs) {
    if (typeof entry.token !== "string" || typeof entry.logprob !== "number") {
      continue;
    }
    const tokenId = parseTokenId(entry.token);
    if (tokenId !== undefined) {
      sawTokenIds = true;
      const current = byTokenId.get(tokenId);
      if (current === undefined || entry.logprob > current) {
        byTokenId.set(tokenId, entry.logprob);
      }
      continue;
    }
    const letter = letterFromToken(entry.token);
    if (!letter) continue;
    const current = byLetter.get(letter);
    if (current === undefined || entry.token === letter || entry.logprob > current) {
      byLetter.set(letter, entry.logprob);
    }
  }

  return options.map((option) => {
    if (sawTokenIds) {
      const targeted = byTokenId.get(option.tokenId);
      if (targeted !== undefined) return targeted;
    }
    return byLetter.get(option.letter) ?? -30;
  });
}

export function readoutProbabilities(
  topLogprobs: TopLogprob[],
  options: OpenJevOption[],
  temperature: number,
): number[] {
  const raw = logprobsForOptions(topLogprobs, options);
  return softmaxWithTemperature(raw, temperature);
}

export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function choiceConfidence(probabilities: number[]): number {
  if (probabilities.length === 1) return 1;
  const uniform = 1 / probabilities.length;
  return Math.max(0, (Math.max(...probabilities) - uniform) / (1 - uniform));
}

export function scoreConfidence(probabilities: number[]): number {
  if (probabilities.length === 1) return 1;
  let mode = 0;
  for (let i = 1; i < probabilities.length; i += 1) {
    if ((probabilities[i] ?? 0) > (probabilities[mode] ?? 0)) mode = i;
  }
  const dist = probabilities.reduce(
    (total, probability, index) => total + probability * Math.abs(index - mode),
    0,
  );
  const center = (probabilities.length - 1) / 2;
  const umad =
    probabilities.reduce((total, _, index) => total + Math.abs(index - center), 0) /
    probabilities.length;
  return Math.max(0, 1 - dist / umad);
}

export function calibrateNoul(yesProbability: number): number {
  const py = Math.min(Math.max(yesProbability, 1e-4), 1 - 1e-4);
  const z = Math.log(py / (1 - py)) / OPENJEV_NOUL_T + OPENJEV_NOUL_BIAS;
  return round4(1 / (1 + Math.exp(-z)));
}

export function extractOpenJevLogprobs(payload: unknown): TopLogprob[] {
  return extractTopLogprobs(payload);
}
