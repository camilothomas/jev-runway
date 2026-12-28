import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readRuntimeEnv } from "../src/cli.js";

describe("runtime env validation", () => {
  it("does not require OPENROUTER_API_KEY for vllm-logprobs", () => {
    const previous = {
      RUNPOD_API_KEY: process.env.RUNPOD_API_KEY,
      RUNPOD_ENDPOINT_ID: process.env.RUNPOD_ENDPOINT_ID,
      VLM_MODEL_NAME: process.env.VLM_MODEL_NAME,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    };
    process.env.RUNPOD_API_KEY = "runpod-key";
    process.env.RUNPOD_ENDPOINT_ID = "endpoint-placeholder";
    process.env.VLM_MODEL_NAME = "example-vlm";
    delete process.env.OPENROUTER_API_KEY;
    try {
      const env = readRuntimeEnv("vllm-logprobs");
      assert.equal(env.runpodApiKey, "runpod-key");
      assert.equal(env.openrouterApiKey, undefined);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("does not require OPENROUTER_API_KEY for openjev", () => {
    const previous = {
      RUNPOD_API_KEY: process.env.RUNPOD_API_KEY,
      RUNPOD_ENDPOINT_ID: process.env.RUNPOD_ENDPOINT_ID,
      VLM_MODEL_NAME: process.env.VLM_MODEL_NAME,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
      OPENJEV_ENDPOINT_ID: process.env.OPENJEV_ENDPOINT_ID,
    };
    process.env.RUNPOD_API_KEY = "runpod-key";
    process.env.RUNPOD_ENDPOINT_ID = "endpoint-placeholder";
    process.env.VLM_MODEL_NAME = "example-vlm";
    process.env.OPENJEV_ENDPOINT_ID = "openjev-endpoint-placeholder";
    delete process.env.OPENROUTER_API_KEY;
    try {
      const env = readRuntimeEnv("openjev");
      assert.equal(env.openjevEndpointId, "openjev-endpoint-placeholder");
      assert.equal(env.openrouterApiKey, undefined);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("requires OPENJEV_ENDPOINT_ID for the openjev provider", () => {
    const previous = {
      RUNPOD_API_KEY: process.env.RUNPOD_API_KEY,
      RUNPOD_ENDPOINT_ID: process.env.RUNPOD_ENDPOINT_ID,
      VLM_MODEL_NAME: process.env.VLM_MODEL_NAME,
      OPENJEV_ENDPOINT_ID: process.env.OPENJEV_ENDPOINT_ID,
    };
    process.env.RUNPOD_API_KEY = "runpod-key";
    process.env.RUNPOD_ENDPOINT_ID = "endpoint-placeholder";
    process.env.VLM_MODEL_NAME = "example-vlm";
    delete process.env.OPENJEV_ENDPOINT_ID;
    try {
      assert.throws(() => readRuntimeEnv("openjev"), /OPENJEV_ENDPOINT_ID/);
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("requires OPENROUTER_API_KEY for the openrouter provider", () => {
    const previous = {
      RUNPOD_API_KEY: process.env.RUNPOD_API_KEY,
      RUNPOD_ENDPOINT_ID: process.env.RUNPOD_ENDPOINT_ID,
      VLM_MODEL_NAME: process.env.VLM_MODEL_NAME,
      OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    };
    process.env.RUNPOD_API_KEY = "runpod-key";
    process.env.RUNPOD_ENDPOINT_ID = "endpoint-placeholder";
    process.env.VLM_MODEL_NAME = "example-vlm";
    delete process.env.OPENROUTER_API_KEY;
    try {
      assert.throws(
        () => readRuntimeEnv("openrouter"),
        /OPENROUTER_API_KEY/,
      );
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
