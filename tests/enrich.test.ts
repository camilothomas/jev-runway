import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { test } from "node:test";
import { parseCsv } from "../src/csv.js";
import { enrichTickets } from "../src/enrich.js";

test("sample CSV has 8 to 10 tickets and enriches in demo mode", async () => {
  const text = await readFile(resolve("data/sample_tickets.csv"), "utf8");
  const { rows } = parseCsv(text);
  assert.ok(rows.length >= 8 && rows.length <= 10);
  const enriched = await enrichTickets(rows, { demo: true });
  assert.equal(enriched.length, rows.length);
  for (const item of enriched) {
    assert.ok(item.row.category);
    assert.ok(item.row.needs_escalation === "yes" || item.row.needs_escalation === "no");
    assert.ok(item.row.urgency);
    assert.equal(item.row.mode, "demo");
  }
});
