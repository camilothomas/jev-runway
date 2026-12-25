import assert from "node:assert/strict";
import { test } from "node:test";
import { parseCsv, stringifyCsv } from "../src/csv.js";

test("parseCsv handles quoted commas and escaped quotes", () => {
  const csv = 'id,body\n1,"hello, world"\n2,"she said ""hi"""\n';
  const parsed = parseCsv(csv);
  assert.deepEqual(parsed.headers, ["id", "body"]);
  assert.equal(parsed.rows[0]?.body, "hello, world");
  assert.equal(parsed.rows[1]?.body, 'she said "hi"');
});

test("stringifyCsv round-trips special characters", () => {
  const headers = ["id", "body"];
  const rows = [{ id: "1", body: 'Needs "quotes", and commas' }];
  const parsed = parseCsv(stringifyCsv(headers, rows));
  assert.deepEqual(parsed.rows, rows);
});
