import { decide, ticketState } from "./jev/client.js";
import { TICKET_QUESTIONS, URGENCY_RUBRIC } from "./jev/questions.js";
import type { ChoiceAnswer, JevDecisionResult, NoulAnswer, ScoreAnswer } from "./jev/types.js";
import type { CsvRow } from "./csv.js";

export const ENRICHED_COLUMNS = [
  "mode",
  "model",
  "category",
  "category_confidence",
  "category_probabilities",
  "needs_escalation",
  "needs_escalation_probability",
  "needs_escalation_confidence",
  "urgency",
  "urgency_label",
  "urgency_confidence",
  "urgency_probabilities",
  "latency_ms",
  "input_tokens",
  "output_tokens",
  "cost_usd",
] as const;

export interface EnrichedTicket {
  source: CsvRow;
  result: JevDecisionResult;
  row: CsvRow;
}

export async function enrichTicket(
  row: CsvRow,
  options: { demo?: boolean } = {},
): Promise<EnrichedTicket> {
  const result = await decide(
    {
      state: ticketState(row),
      questions: TICKET_QUESTIONS,
    },
    { demo: options.demo },
  );
  return {
    source: row,
    result,
    row: flattenTicket(row, result),
  };
}

export async function enrichTickets(
  rows: CsvRow[],
  options: { demo?: boolean } = {},
): Promise<EnrichedTicket[]> {
  const enriched: EnrichedTicket[] = [];
  for (const row of rows) {
    enriched.push(await enrichTicket(row, options));
  }
  return enriched;
}

export function flattenTicket(source: CsvRow, result: JevDecisionResult): CsvRow {
  const category = result.answers.category as ChoiceAnswer;
  const escalation = result.answers.needs_escalation as NoulAnswer;
  const urgency = result.answers.urgency as ScoreAnswer;
  const nearest = nearestRubric(urgency.score);

  return {
    ...source,
    mode: result.mode,
    model: result.model,
    category: category.choice,
    category_confidence: formatNumber(category.confidence),
    category_probabilities: JSON.stringify(category.probabilities),
    needs_escalation: escalation.noul >= 0.5 ? "yes" : "no",
    needs_escalation_probability: formatNumber(escalation.noul),
    needs_escalation_confidence: formatNumber(escalation.confidence),
    urgency: formatNumber(urgency.score),
    urgency_label: URGENCY_RUBRIC[nearest] ?? "",
    urgency_confidence: formatNumber(urgency.confidence),
    urgency_probabilities: JSON.stringify(urgency.probabilities),
    latency_ms: String(result.latencyMs),
    input_tokens: result.usage.input_tokens == null ? "" : String(result.usage.input_tokens),
    output_tokens: result.usage.output_tokens == null ? "" : String(result.usage.output_tokens),
    cost_usd: result.usage.cost == null ? "" : String(result.usage.cost),
  };
}

function nearestRubric(score: number): number {
  const max = URGENCY_RUBRIC.length - 1;
  return Math.min(max, Math.max(0, Math.round(score)));
}

function formatNumber(value: number): string {
  return Number.isFinite(value) ? value.toFixed(4) : "";
}
