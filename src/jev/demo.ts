import type {
  ChoiceAnswer,
  ChoiceQuestion,
  JevAnswer,
  JevDecisionRequest,
  JevQuestion,
  JevState,
  NoulAnswer,
  NoulQuestion,
  ScoreAnswer,
  ScoreQuestion,
} from "./types.js";

const CATEGORY_KEYWORDS: Record<string, string[]> = {
  billing: ["charge", "invoice", "refund", "billing", "vat", "payment", "subscription", "seat", "chargeback", "tax id"],
  technical: ["blank screen", "http 500", " 500", "bug", "outage", "crash", "returns http", "checkout page", "broken"],
  account: ["password", "login", "sso", "okta", "sign in", "permission", "locked out", "reset"],
  product: ["how do i", "export", "feature request", "dark mode", "where is", "csv of"],
  other: [],
};

/** Deterministic Demo Mode answers so clones can run without an API key. */
export function demoDecide(request: JevDecisionRequest): {
  answers: Record<string, JevAnswer>;
  usage: { input_tokens: number; output_tokens: number; cost: number };
} {
  const text = stateText(request.state).toLowerCase();
  const answers: Record<string, JevAnswer> = {};
  for (const [name, question] of Object.entries(request.questions)) {
    answers[name] = answerQuestion(name, question, text);
  }
  const inputTokens = Math.max(48, Math.round(text.length / 4) + Object.keys(request.questions).length * 36);
  return {
    answers,
    usage: {
      input_tokens: inputTokens,
      output_tokens: 0,
      cost: 0,
    },
  };
}

function answerQuestion(name: string, question: JevQuestion, text: string): JevAnswer {
  if (question.type === "choice") return answerChoice(name, question, text);
  if (question.type === "noul") return answerNoul(name, question, text);
  return answerScore(name, question, text);
}

function answerChoice(name: string, question: ChoiceQuestion, text: string): ChoiceAnswer {
  const labels = Object.keys(question.criteria);
  const scores = labels.map((label) => choiceScore(label, text, name));
  const probabilities = softmax(scores);
  let bestIndex = 0;
  for (let i = 1; i < probabilities.length; i++) {
    if (probabilities[i]! > probabilities[bestIndex]!) bestIndex = i;
  }
  const mapped: Record<string, number> = {};
  labels.forEach((label, index) => {
    mapped[label] = round4(probabilities[index]!);
  });
  const top = mapped[labels[bestIndex]!] ?? 0;
  const second = [...probabilities].sort((a, b) => b - a)[1] ?? 0;
  return {
    type: "choice",
    choice: labels[bestIndex] ?? labels[0] ?? "other",
    confidence: round4(clamp(top - second + 0.42, 0.28, 0.98)),
    probabilities: mapped,
  };
}

function answerNoul(name: string, question: NoulQuestion, text: string): NoulAnswer {
  void question;
  const yesHints = [
    "refund",
    "chargeback",
    "legal",
    "outage",
    "http 500",
    "locked out",
    "production",
    "losing revenue",
    "escalate",
    "whole org",
    "nobody in our company",
    "cannot complete",
    "until this is fixed",
  ];
  const noHints = ["feature request", "not urgent", "how do i", "dark mode", "vat invoice", "where is"];
  let logit = -0.4;
  for (const hint of yesHints) {
    if (text.includes(hint)) logit += 0.85;
  }
  for (const hint of noHints) {
    if (text.includes(hint)) logit -= 1.1;
  }
  if (text.includes("enterprise") && logit > 0) logit += 0.25;
  const noul = round4(clamp(sigmoid(logit + jitter(text, name) * 0.08), 0.04, 0.97));
  return {
    type: "noul",
    noul,
    confidence: round4(clamp(Math.abs(noul - 0.5) * 2, 0.08, 0.98)),
  };
}

function answerScore(name: string, question: ScoreQuestion, text: string): ScoreAnswer {
  const levels = question.criteria.length;
  const logits = new Array<number>(levels).fill(-1.2);
  const urgent = ["right now", "production", "outage", "http 500", "locked out", "losing revenue", "chargeback", "legal team"];
  const soon = ["today", "asap", "blank screen", "cannot complete", "until this is fixed", "failing"];
  const later = ["password", "invoice", "refund", "vat"];
  const calm = ["feature request", "not urgent", "how do i", "dark mode"];

  if (calm.some((hint) => text.includes(hint))) {
    logits[0] = 2.4;
    if (levels > 1) logits[1] = 0.4;
  } else if (urgent.some((hint) => text.includes(hint))) {
    logits[levels - 1] = 2.6;
    logits[Math.max(0, levels - 2)] = 0.5;
  } else if (soon.some((hint) => text.includes(hint))) {
    logits[Math.min(levels - 1, 2)] = 2.1;
    if (levels > 3) logits[3] = 0.6;
  } else if (later.some((hint) => text.includes(hint))) {
    logits[Math.min(levels - 1, 1)] = 1.3;
    logits[Math.min(levels - 1, 2)] = 1.1;
  } else {
    logits[1] = 1.4;
    logits[0] = 0.6;
  }

  const probabilities = softmax(logits.map((logit, index) => logit + jitter(text, `${name}:${index}`) * 0.05));
  const legend: Record<string, string> = {};
  const mapped: Record<string, number> = {};
  let expected = 0;
  question.criteria.forEach((label, index) => {
    legend[String(index)] = label;
    mapped[String(index)] = round4(probabilities[index]!);
    expected += index * probabilities[index]!;
  });
  const peak = Math.max(...probabilities);
  return {
    type: "score",
    score: round4(expected),
    confidence: round4(clamp(peak, 0.35, 0.98)),
    probabilities: mapped,
    legend,
  };
}

function choiceScore(label: string, text: string, name: string): number {
  let score = 0.15 + jitter(text, `${name}:${label}`) * 0.04;
  const words = CATEGORY_KEYWORDS[label] ?? tokenize(label);
  for (const word of words) {
    if (text.includes(word)) score += 1.15;
  }
  if (label === "other") score -= 0.2;
  return score;
}

function tokenize(label: string): string[] {
  return label
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((part) => part.length > 2);
}

function stateText(state: JevState): string {
  if (typeof state === "string") return state;
  return JSON.stringify(state);
}

function softmax(values: number[]): number[] {
  const max = Math.max(...values);
  const exps = values.map((value) => Math.exp(value - max));
  const sum = exps.reduce((total, value) => total + value, 0);
  return exps.map((value) => value / sum);
}

function sigmoid(value: number): number {
  return 1 / (1 + Math.exp(-value));
}

function jitter(text: string, salt: string): number {
  const hash = fnv1a(`${salt}:${text}`);
  return (hash % 1000) / 1000;
}

function fnv1a(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}
