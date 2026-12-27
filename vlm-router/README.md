# vlm-router

Two-stage local CLI:

1. Stage 1 extracts `detailed_caption` and `routing_metadata` from a RunPod Serverless vLLM worker.
2. Stage 2 answers configured `choice`, `noul`, and `score` questions.

## Stage 2 providers

Default provider: `vllm-logprobs`.

- Calls `https://api.runpod.ai/v2/<endpoint_id>/openai/v1/chat/completions`
- Uses `RUNPOD_ENDPOINT_ID` and `RUNPOD_API_KEY` unless `stage2.endpoint_id`, `stage2.base_url`, or `stage2.model` override them
- Scores options from single-token `logprobs` (`max_tokens: 1`, `temperature: 0`, `top_logprobs: 20`)
- Optional `stage2.include_caption` can add `detailed_caption` to self-hosted Stage 2 state

Optional fallback: set `stage2.provider` or `STAGE2_PROVIDER` to `openrouter`.

- Requires `OPENROUTER_API_KEY`
- Never sends `detailed_caption` to OpenRouter, even if `include_caption` is true

See the repository README for macOS setup and run commands.
