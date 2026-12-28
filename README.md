# jev-runway

Local-first CLI that catalogs a local image (or a directory of images) with a vision-language model, then routes each item with a Stage 2 decision engine. A standalone Stage 3 rewriter can turn finished JSONL captions into editorial target prompts.

Stage 1 writes a full caption to a local results file. Stage 2 defaults to a RunPod Serverless vLLM `logprobs` engine and receives compact `routing_metadata`. OpenJev and hosted OpenRouter Jev remain available as optional providers. Stage 3 reuses the same RunPod endpoint in text-only mode.

## Setup (macOS)

```bash
# Node.js 22+
brew install node

git clone https://github.com/camilothomas/jev-runway.git
cd jev-runway
npm install

cp .env.example .env
# Edit .env with RUNPOD_API_KEY, RUNPOD_ENDPOINT_ID, and VLM_MODEL_NAME
# OPENJEV_ENDPOINT_ID is required only when STAGE2_PROVIDER=openjev
# OPENROUTER_API_KEY is required only when STAGE2_PROVIDER=openrouter
```

Optional local prompt overrides (gitignored):

```bash
cp vlm-router/config.example.json vlm-router/config.local.json
```

`config.local.json` can replace `stage1.routing_metadata_fields` and Stage 2 question criteria wholesale, and can add extra `choice`, `noul`, or `score` questions. It can also override the `stage3` rewrite prompts, filter, ladders, bumps, and preserved fields.

## Run

Dry-run the full pipeline with mocked Stage 1 and Stage 2 responses (no API keys required):

```bash
npm run vlm-router -- --dry-run vlm-router/fixtures/sample.png
```

Process one image or a directory:

```bash
npm run vlm-router -- ./photos/example.jpg
npm run vlm-router -- ./photos
```

Each finished image is appended to the JSONL immediately. For large batches, resume unfinished work and cap a run:

```bash
npm run vlm-router -- --resume --limit 10 --output output/results.jsonl ./photos
```

`--resume` skips images that already have a successful record, matched by resolved path or filename, and retries records that contain an `error` field. `--limit` applies after that filtering.

From the package directory:

```bash
cd vlm-router
npm start -- --dry-run fixtures/sample.png
npm start -- ../photos
```

Results are written to `output/results.jsonl`.

Rewrite a finished Stage 1+2 JSONL file into editorial target prompts:

```bash
npm run vlm-rewrite -- --dry-run output/results.jsonl
npm run vlm-rewrite -- output/results.jsonl --output output/results.rewritten.jsonl
```

`--dry-run` needs no API keys. The default output path is `<name>.rewritten.jsonl` beside the input file, so the source JSONL is left unchanged. Records that miss the optional `stage3.filter` are skipped without calling RunPod.

## Tests

```bash
npm test
npm run typecheck
```

## Environment

| Variable | Purpose |
| --- | --- |
| `RUNPOD_API_KEY` | RunPod API key |
| `RUNPOD_ENDPOINT_ID` | Serverless vLLM endpoint ID used by Stage 1, default Stage 2, and Stage 3 |
| `VLM_MODEL_NAME` | Model name served by the worker |
| `STAGE2_PROVIDER` | Optional. `vllm-logprobs` (default), `openjev`, or `openrouter` |
| `OPENJEV_ENDPOINT_ID` | Required only for the OpenJev provider |
| `OPENROUTER_API_KEY` | Required only for the OpenRouter fallback |
| `JEV_MODEL` | Optional. Defaults to `typesafe/jev-1.16` |

See `vlm-router/` for the pipeline implementation.
