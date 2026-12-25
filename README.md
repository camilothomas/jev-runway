# Project Runway: Jev Starter

Local starter for [TypeSafe Jev](https://openrouter.ai/typesafe/jev-1.16) through OpenRouter. It includes a shared TypeScript client, a CSV enrichment CLI, and a small interactive web UI. Clone it, run it on your machine, and keep the API key on the server.

This repository is public. It ships with empty placeholders only. Demo Mode lets you try both examples before you add a key.

## What you get

- Shared Jev client in `src/jev/client.ts` using `@typesafe-ai/sdk`
- Deterministic **Demo Mode** when `OPENROUTER_API_KEY` is unset
- **Live Jev (OpenRouter)** mode when a key is present
- `npm run csv:enrich` writes `data/enriched_tickets.csv`
- `npm run dev` serves a local UI on [http://127.0.0.1:3000](http://127.0.0.1:3000)

Jev is a System One decision model. You send `state` plus typed `questions` (`choice`, `noul`, `score`) and get typed `answers` with probabilities, confidence, and usage. It returns labels and scores, not chat text.

## Local setup

```bash
git clone https://github.com/camilothomas/jev-runway.git
cd jev-runway
npm install
cp .env.example .env
```

Leave `OPENROUTER_API_KEY=` empty to stay in Demo Mode. For Live Jev Mode, put your OpenRouter key in `.env`:

```bash
OPENROUTER_API_KEY=your_key_here
JEV_MODEL=typesafe/jev-1.16
```

`~typesafe/jev-latest` is also supported through `JEV_MODEL`.

Never commit `.env`. The key is read only by the CLI and the local Node server.

## Run the examples

CSV enrichment:

```bash
npm run csv:enrich
npm run csv:enrich -- --demo
```

The CLI reads `data/sample_tickets.csv`, asks Jev for `category` (`choice`), `needs_escalation` (`noul`), and `urgency` (`score`), then writes predicted labels, probabilities, and confidence to `data/enriched_tickets.csv`. If no key is set, Demo Mode starts automatically.

Local web UI:

```bash
npm run dev
```

Then open [http://127.0.0.1:3000](http://127.0.0.1:3000). The Predict tab runs one ticket. The CSV tab previews the sample file, enriches rows, and downloads the result. The header shows **Demo Mode** or **Live Jev (OpenRouter)**.

Production-style local run:

```bash
npm run build
npm start
```

## Architecture

```
Browser UI  --->  local Node server  --->  src/jev/client.ts
CSV CLI     --->                         |
                                         +--> Demo Mode (no key)
                                         +--> @typesafe-ai/sdk
                                         +--> POST /api/v1/systemone
                                         +--> POST /api/v1/decisions
```

`@typesafe-ai/sdk` talks to OpenRouter like this:

```ts
import { TypeSafeClient } from "@typesafe-ai/sdk";

const client = new TypeSafeClient({
  apiKey: process.env.OPENROUTER_API_KEY,
  baseURL: "https://openrouter.ai/api",
});

const result = await client.systemOne({
  model: "typesafe/jev-1.16",
  state: "I was charged twice.",
  questions: {
    refund: { type: "noul", instructions: "Is the customer asking for money back?" },
  },
});
```

The SDK appends `/v1/systemone`, so the live request goes to `https://openrouter.ai/api/v1/systemone`. If that SDK path fails, the shared client retries the same payload against `POST https://openrouter.ai/api/v1/systemone`, then `POST https://openrouter.ai/api/v1/decisions`.

The browser never receives `OPENROUTER_API_KEY`. Status, prediction, and CSV routes return answers, usage, and a mode label only.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm run csv:enrich` | Enrich the sample tickets CSV |
| `npm run dev` | Start the local UI with reload |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Serve the compiled local UI |
| `npm test` | Run unit tests |
| `npm run typecheck` | Typecheck the project |

## Security notes

- `.env`, `.env.local`, and `.env.*.local` are gitignored
- `.env.example` contains empty placeholders only
- Error messages redact credential-looking strings
- Demo Mode answers are local and deterministic; they are labeled separately from Live Jev results
