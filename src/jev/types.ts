export type JsonValue =
  | string
  | number
  | boolean
  | null
  | JsonValue[]
  | { [key: string]: JsonValue };

export type JevState = string | JsonValue[] | { [key: string]: JsonValue };

export type ChoiceCriteria = Record<string, string | null>;
export type ScoreCriteria = [string, string, ...string[]];

export interface NoulQuestion {
  type: "noul";
  instructions: string;
  criteria?: {
    true?: string;
    false?: string;
  };
}

export interface ChoiceQuestion {
  type: "choice";
  instructions: string;
  criteria: ChoiceCriteria;
}

export interface ScoreQuestion {
  type: "score";
  instructions: string;
  criteria: ScoreCriteria;
}

export type JevQuestion = NoulQuestion | ChoiceQuestion | ScoreQuestion;
export type JevQuestions = Record<string, JevQuestion>;

export interface NoulAnswer {
  type: "noul";
  noul: number;
  confidence: number;
}

export interface ChoiceAnswer {
  type: "choice";
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface ScoreAnswer {
  type: "score";
  score: number;
  confidence: number;
  probabilities: Record<string, number>;
  legend: Record<string, string>;
}

export type JevAnswer = NoulAnswer | ChoiceAnswer | ScoreAnswer;

export interface JevUsage {
  input_tokens: number | null;
  output_tokens: number | null;
  cost: number | null;
}

export type JevMode = "demo" | "live";
export type JevTransport = "demo" | "sdk" | "systemone" | "decisions";

export interface JevDecisionRequest {
  state: JevState;
  questions: JevQuestions;
  model?: string;
}

export interface JevDecisionResult {
  mode: JevMode;
  transport: JevTransport;
  model: string;
  answers: Record<string, JevAnswer>;
  usage: JevUsage;
  latencyMs: number;
  id?: string;
  provider?: string;
  raw: unknown;
}

export interface DecideOptions {
  demo?: boolean;
  apiKey?: string;
  model?: string;
  fetch?: typeof fetch;
}
