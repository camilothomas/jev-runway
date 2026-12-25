import type { JevQuestions } from "./types.js";

export const TICKET_CATEGORIES = {
  billing: "Charges, invoices, refunds, subscriptions, and payment failures",
  technical: "Bugs, outages, errors, performance, and broken product behavior",
  account: "Login, password, permissions, SSO, profile, and access problems",
  product: "How-to questions, feature requests, and product guidance",
  other: "Anything that does not fit the categories above",
} as const;

export const URGENCY_RUBRIC = [
  "Can wait for the next planning cycle",
  "Should be handled within a few days",
  "Should be handled today",
  "Blocking work or revenue right now",
] as const;

export const TICKET_QUESTIONS: JevQuestions = {
  category: {
    type: "choice",
    instructions: "Which support category best fits this ticket?",
    criteria: { ...TICKET_CATEGORIES },
  },
  needs_escalation: {
    type: "noul",
    instructions:
      "Does this ticket need human escalation beyond standard support?",
    criteria: {
      true: "The customer reports production impact, legal or security risk, a lockout, repeated failure, or an explicit escalation.",
      false: "Standard support can handle the ticket without escalation.",
    },
  },
  urgency: {
    type: "score",
    instructions: "How urgent is this ticket?",
    criteria: [...URGENCY_RUBRIC],
  },
};

export const PRESET_STATES = [
  {
    id: "duplicate-charge",
    label: "Duplicate charge",
    state:
      "Our December invoice shows two charges for the Team plan. We only have one workspace. Please refund the extra charge today.",
  },
  {
    id: "checkout-blank",
    label: "Checkout outage",
    state:
      "My checkout page shows a blank screen after I click Pay. I have tried two browsers. We cannot complete orders until this is fixed.",
  },
  {
    id: "password-reset",
    label: "Password reset",
    state:
      "I requested a password reset twice this morning. The email never arrives, including spam. I can still receive other mail from you.",
  },
  {
    id: "feature-request",
    label: "Feature request",
    state:
      "Love the product. A dark mode option would make late-night reviews easier. Not urgent, just a feature request.",
  },
] as const;
