import assert from "node:assert/strict";
import { test } from "node:test";
import { createJevServer } from "../src/server.js";

test("local server reports demo mode and never returns an API key", async () => {
  const server = createJevServer();
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;

  try {
    const status = (await fetch(`${base}/api/status`).then((res) => res.json())) as {
      mode: string;
    };
    assert.equal(status.mode, "demo");
    assert.equal(JSON.stringify(status).includes("OPENROUTER_API_KEY"), false);

    const prediction = (await fetch(`${base}/api/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        state: "Please refund the duplicate invoice charge today.",
        demo: true,
      }),
    }).then((res) => res.json())) as {
      mode: string;
      answers: { category: { type: string } };
    };
    assert.equal(prediction.mode, "demo");
    assert.equal(prediction.answers.category.type, "choice");

    const html = await fetch(`${base}/`).then((res) => res.text());
    assert.match(html, /Jev Starter/);
    assert.equal(html.includes("sk-or-"), false);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    });
  }
});
