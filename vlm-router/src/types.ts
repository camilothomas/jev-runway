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

export type Stage2State = {
  routing_metadata: RoutingMetadata;
  bucket?: string;
  second_pass_probability?: number;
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

export type JevDecisions = {
  bucket: ChoiceAnswer;
  second_pass: NoulAnswer;
  priority: ScoreAnswer;
};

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
  instructions: string;
  criteria: Record<string, string>;
};

export type NoulQuestionConfig = {
  instructions: string;
  criteria?: { true?: string; false?: string };
};

export type ScoreQuestionConfig = {
  instructions: string;
  criteria: string[];
};

export type Stage2Config = {
  bucket: ChoiceQuestionConfig;
  second_pass: NoulQuestionConfig;
  priority: ScoreQuestionConfig;
};

export type RouterConfig = {
  stage1: Stage1Config;
  stage2: Stage2Config;
};

export type RuntimeEnv = {
  runpodApiKey: string;
  runpodEndpointId: string;
  vlmModelName: string;
  openrouterApiKey: string;
  jevModel: string;
};

export type FetchLike = typeof fetch;
