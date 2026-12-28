# vlm-router

Two-stage local CLI, plus a standalone Stage 3 rewriter:

1. Stage 1 extracts `detailed_caption` and `routing_metadata` from a RunPod Serverless vLLM worker.
2. Stage 2 answers configured `choice`, `noul`, and `score` questions.
3. Stage 3 (`vlm-rewrite`) rewrites each matching `detailed_caption` into a target prompt.

## Batch runs

`vlm-router` appends each image record as soon as it finishes. Use `--resume` to continue an existing `--output` JSONL: successful records are skipped by resolved image path or filename, and records with an `error` field are retried. `--limit <n>` caps how many images a run processes after resume filtering. Transient Stage 1 RunPod failures and timeouts are retried once; a remaining per-image error is written to the JSONL and the rest of the batch continues. Each completed image prints a progress line such as `[3/10] image.jpg — 18.4s`.

## Stage 2 providers

Default provider: `vllm-logprobs`.

- Reuses the Stage 1 RunPod endpoint unless `stage2.endpoint_id`, `stage2.base_url`, or `stage2.model` override it
- Calls `https://api.runpod.ai/v2/<endpoint_id>/openai/v1/chat/completions`
- Scores options from single-token `logprobs` (`max_tokens: 1`, `temperature: 0`, `top_logprobs: 20`)
- Optional `stage2.include_caption` can add `detailed_caption` to self-hosted Stage 2 state

Optional OpenJev provider: set `stage2.provider` or `STAGE2_PROVIDER` to `openjev`.

- Uses `stage2.openjev_endpoint_id`, `stage2.endpoint_id`, or `OPENJEV_ENDPOINT_ID`
- Authenticates with `RUNPOD_API_KEY`
- Defaults `model` to `qwen`
- Uses the OpenJev 1.1 letter-readout prompt, targeted token-id logprobs, and calibration (`openjev_temperature` default `0.85`)
- `OPENROUTER_API_KEY` is not required
- `include_caption` is allowed

Optional fallback: set `stage2.provider` or `STAGE2_PROVIDER` to `openrouter`.

- Requires `OPENROUTER_API_KEY`
- Never sends `detailed_caption` to OpenRouter, even if `include_caption` is true

## Stage 3 rewrite

`vlm-rewrite` reads a finished Stage 1+2 JSONL file and writes a new JSONL file. Each output record keeps the original fields and adds a `stage3` object.

- Uses `RUNPOD_API_KEY`, `RUNPOD_ENDPOINT_ID`, and `VLM_MODEL_NAME`
- Sends text only: `detailed_caption`, optional `routing_metadata`, target attributes, and preserved attributes
- Optional `stage3.filter` skips records whose Stage 2 winners are outside the allowed labels
- Optional `stage3.ladders` and `stage3.bumps` shift or override ordered labels before rewriting when the named Stage 2 decision is present
- Optional `stage3.preserve_fields` passes selected Stage 2 winners through as traits to keep intact
- Target and preserved attributes include the matching `stage2.questions[questionId].criteria` description when one is available, so the rewriter sees what each label means
- `--dry-run` needs no API keys and writes mock rewritten records

```bash
npm run vlm-rewrite -- --dry-run ../output/results.jsonl
```

From the repository root, the same command is `npm run vlm-rewrite -- --dry-run output/results.jsonl`.

See the repository README for macOS setup and run commands.
