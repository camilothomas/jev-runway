export type JsonSchema = {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  required?: string[];
  additionalProperties?: boolean;
  enum?: unknown[];
};

export type RoutingFieldSchema = {
  type: "string" | "number" | "boolean" | "array";
  description?: string;
  items?: { type: "string" | "number" | "boolean" };
};

export type RoutingMetadata = Record<string, unknown>;

export type Stage1Extraction = {
  detailed_caption: string;
  routing_metadata: RoutingMetadata;
};

export type JevAnswer = ChoiceAnswer | NoulAnswer | ScoreAnswer;

export type Stage2State = {
  routing_metadata: RoutingMetadata;
  detailed_caption?: string;
  previous_decisions?: Record<string, JevAnswer>;
};

export type ChoiceAnswer = {
  type: "choice";
  choice: string;
  probabilities?: Record<string, number>;
  confidence?: number;
};

export type NoulAnswer = {
  type: "noul";
  noul: number;
};

export type ScoreAnswer = {
  type: "score";
  score: number;
  probabilities?: Record<string, number>;
  legend?: Record<string, string>;
  confidence?: number;
};

export type JevDecisions = Record<string, JevAnswer>;

export type PipelineRecord = {
  source: string;
  detailed_caption: string;
  routing_metadata: RoutingMetadata;
  decisions: JevDecisions;
};

export type EncodedImage = {
  sourcePath: string;
  filename: string;
  mimeType: string;
  dataUri: string;
};

export type Stage1Config = {
  system_prompt: string;
  user_prompt: string;
  temperature: number;
  max_tokens: number;
  routing_metadata_fields: Record<string, RoutingFieldSchema>;
};

export type ChoiceQuestionConfig = {
  type: "choice";
  instructions: string;
  criteria: Record<string, string>;
};

export type NoulQuestionConfig = {
  type: "noul";
  instructions: string;
  criteria?: { true?: string; false?: string };
};

export type ScoreQuestionConfig = {
  type: "score";
  instructions: string;
  criteria: string[];
};

export type Stage2QuestionConfig =
  | ChoiceQuestionConfig
  | NoulQuestionConfig
  | ScoreQuestionConfig;

export type Stage2Provider = "vllm-logprobs" | "openjev" | "openrouter";

export type Stage2Execution = "sequential" | "concurrent";

export type Stage2Config = {
  provider: Stage2Provider;
  include_caption: boolean;
  calibration_temperature: number;
  shuffle_reads: number;
  execution: Stage2Execution;
  endpoint_id?: string;
  openjev_endpoint_id?: string;
  base_url?: string;
  model?: string;
  openjev_repeat: boolean;
  openjev_temperature: number;
  questions: Record<string, Stage2QuestionConfig>;
};

export type RouterConfig = {
  stage1: Stage1Config;
  stage2: Stage2Config;
};

export type RuntimeEnv = {
  runpodApiKey: string;
  runpodEndpointId: string;
  vlmModelName: string;
  openrouterApiKey?: string;
  openjevEndpointId?: string;
  jevModel: string;
};

export type FetchLike = typeof fetch;
