import type { JevDecisions, Stage3Config } from "./types.js";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function argmaxKey(probabilities: Record<string, number>): string | undefined {
  let winner: string | undefined;
  let best = Number.NEGATIVE_INFINITY;
  for (const [key, value] of Object.entries(probabilities)) {
    if (typeof value === "number" && value > best) {
      best = value;
      winner = key;
    }
  }
  return winner;
}

export function winnerLabel(decision: unknown): string | undefined {
  if (!isPlainObject(decision)) return undefined;
  if (typeof decision.choice === "string" && decision.choice.trim() !== "") {
    return decision.choice;
  }
  if (typeof decision.noul === "number" && !Number.isNaN(decision.noul)) {
    return decision.noul >= 0.5 ? "true" : "false";
  }
  if (typeof decision.score === "number" && !Number.isNaN(decision.score)) {
    if (isPlainObject(decision.probabilities)) {
      const probabilities: Record<string, number> = {};
      for (const [key, value] of Object.entries(decision.probabilities)) {
        if (typeof value === "number") probabilities[key] = value;
      }
      const winner = argmaxKey(probabilities);
      if (winner) return winner;
    }
    return String(Math.round(decision.score));
  }
  return undefined;
}

export function collectWinners(
  decisions: unknown,
): Record<string, string> {
  if (!isPlainObject(decisions)) return {};
  const winners: Record<string, string> = {};
  for (const [questionId, decision] of Object.entries(decisions)) {
    const label = winnerLabel(decision);
    if (label) winners[questionId] = label;
  }
  return winners;
}

export type FilterResult =
  | { matched: true }
  | { matched: false; reason: string };

export function matchFilter(
  winners: Record<string, string>,
  filter: Stage3Config["filter"],
): FilterResult {
  for (const [questionId, allowed] of Object.entries(filter)) {
    const winner = winners[questionId];
    if (!winner) {
      return {
        matched: false,
        reason: `filter: missing Stage 2 winner for ${questionId}`,
      };
    }
    if (!allowed.includes(winner)) {
      return {
        matched: false,
        reason: `filter: ${questionId}=${winner} is not in [${allowed.join(", ")}]`,
      };
    }
  }
  return { matched: true };
}

export function clampIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(Math.max(index, 0), length - 1);
}

export function applyBump(
  questionId: string,
  current: string | undefined,
  bump: number | string,
  ladders: Stage3Config["ladders"],
): string {
  if (typeof bump === "string") {
    return bump;
  }
  const ladder = ladders[questionId];
  if (!ladder || ladder.length === 0) {
    throw new Error(`No ladder configured for ${questionId}`);
  }
  if (!current) {
    throw new Error(`Missing Stage 2 winner for ladder field ${questionId}`);
  }
  const index = ladder.indexOf(current);
  if (index < 0) {
    throw new Error(
      `Stage 2 winner ${current} for ${questionId} is not on the configured ladder`,
    );
  }
  const next = ladder[clampIndex(index + bump, ladder.length)];
  if (!next) {
    throw new Error(`Unable to resolve bumped tier for ${questionId}`);
  }
  return next;
}

export type RewritePlan = {
  skipped: boolean;
  reason?: string;
  target_attributes: Record<string, string>;
  preserved_attributes: Record<string, string>;
};

export function planRewrite(
  decisions: JevDecisions | unknown,
  stage3: Stage3Config,
): RewritePlan {
  const winners = collectWinners(decisions);
  const filterResult = matchFilter(winners, stage3.filter);
  if (!filterResult.matched) {
    return {
      skipped: true,
      reason: filterResult.reason,
      target_attributes: {},
      preserved_attributes: {},
    };
  }

  const target_attributes: Record<string, string> = {};
  for (const [questionId, bump] of Object.entries(stage3.bumps)) {
    if (typeof bump === "number" && !winners[questionId]) {
      continue;
    }
    target_attributes[questionId] = applyBump(
      questionId,
      winners[questionId],
      bump,
      stage3.ladders,
    );
  }

  const preserved_attributes: Record<string, string> = {};
  for (const questionId of stage3.preserve_fields) {
    if (questionId in target_attributes) continue;
    const winner = winners[questionId];
    if (winner) preserved_attributes[questionId] = winner;
  }

  return {
    skipped: false,
    target_attributes,
    preserved_attributes,
  };
}

export function buildRewriteUserContent(options: {
  stage3: Stage3Config;
  detailedCaption: string;
  routingMetadata?: unknown;
  plan: RewritePlan;
}): string {
  const sections = [
    options.stage3.user_prompt,
    "",
    "detailed_caption:",
    options.detailedCaption,
  ];
  if (options.stage3.include_routing_metadata) {
    sections.push(
      "",
      "routing_metadata:",
      JSON.stringify(options.routingMetadata ?? {}, null, 2),
    );
  }
  if (Object.keys(options.plan.target_attributes).length > 0) {
    sections.push(
      "",
      "target_attributes:",
      JSON.stringify(options.plan.target_attributes, null, 2),
    );
  }
  if (Object.keys(options.plan.preserved_attributes).length > 0) {
    sections.push(
      "",
      "preserved_attributes:",
      JSON.stringify(options.plan.preserved_attributes, null, 2),
    );
  }
  sections.push("", "Return only the rewritten prompt text.");
  return sections.join("\n");
}
