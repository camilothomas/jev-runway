import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { parseCsv, stringifyCsv } from "./csv.js";
import { enrichTickets, ENRICHED_COLUMNS } from "./enrich.js";
import { decide, modeLabel, resolveMode, resolveModel } from "./jev/client.js";
import { PRESET_STATES, TICKET_QUESTIONS } from "./jev/questions.js";
import { publicErrorMessage } from "./jev/redact.js";
import type { JevDecisionRequest, JevQuestions, JevState } from "./jev/types.js";
import { loadEnv } from "./load-env.js";
import { projectRoot } from "./paths.js";

loadEnv();

const ROOT = projectRoot();
const PUBLIC_DIR = resolve(ROOT, "public");
const SAMPLE_CSV = resolve(ROOT, "data/sample_tickets.csv");
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon",
};

export function createJevServer(): Server {
  return createServer(async (req, res) => {
    try {
      await route(req, res);
    } catch (error) {
      sendJson(res, 500, { error: publicErrorMessage(error) });
    }
  });
}

export function startServer(port = PORT, host = HOST): Server {
  const server = createJevServer();
  server.listen(port, host, () => {
    const mode = resolveMode();
    console.log(`Jev Runway listening on http://${host}:${port}`);
    console.log(`Mode: ${modeLabel(mode)}`);
    console.log(`Model: ${resolveModel()}`);
  });
  return server;
}

const entry = process.argv[1] ?? "";
if (entry.endsWith("server.ts") || entry.endsWith("server.js")) {
  startServer();
}

async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const method = req.method ?? "GET";

  if (method === "GET" && url.pathname === "/favicon.ico") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (method === "GET" && url.pathname === "/api/status") {
    const mode = resolveMode();
    sendJson(res, 200, {
      mode,
      label: modeLabel(mode),
      model: resolveModel(),
      liveAvailable: mode === "live",
      presets: PRESET_STATES,
      questions: TICKET_QUESTIONS,
    });
    return;
  }

  if (method === "POST" && url.pathname === "/api/predict") {
    const body = await readJson(req);
    const demo = Boolean(body.demo) || resolveMode() === "demo";
    const request = parsePredictBody(body);
    const result = await decide(request, { demo });
    sendJson(res, 200, sanitizeResult(result));
    return;
  }

  if (method === "GET" && url.pathname === "/api/csv/sample") {
    const text = await readFile(SAMPLE_CSV, "utf8");
    const parsed = parseCsv(text);
    sendJson(res, 200, parsed);
    return;
  }

  if (method === "POST" && url.pathname === "/api/csv/enrich") {
    const body = await readJson(req);
    const demo = Boolean(body.demo) || resolveMode() === "demo";
    const text = typeof body.csv === "string" && body.csv.trim() ? body.csv : await readFile(SAMPLE_CSV, "utf8");
    const { headers, rows } = parseCsv(text);
    if (rows.length === 0) {
      sendJson(res, 400, { error: "CSV has no data rows" });
      return;
    }
    if (rows.length > 25) {
      sendJson(res, 400, { error: "CSV enrichment is limited to 25 rows in this starter" });
      return;
    }
    const enriched = await enrichTickets(rows, { demo });
    const outputHeaders = [...headers, ...ENRICHED_COLUMNS.filter((column) => !headers.includes(column))];
    const outputRows = enriched.map((item) => item.row);
    sendJson(res, 200, {
      mode: demo ? "demo" : "live",
      label: modeLabel(demo ? "demo" : "live"),
      headers: outputHeaders,
      sourceHeaders: headers,
      rows: outputRows,
      results: enriched.map((item) => sanitizeResult(item.result)),
      csv: stringifyCsv(outputHeaders, outputRows),
    });
    return;
  }

  if (method === "GET") {
    await serveStatic(url.pathname, res);
    return;
  }

  sendJson(res, 404, { error: "Not found" });
}

async function serveStatic(pathname: string, res: ServerResponse): Promise<void> {
  const relative = pathname === "/" ? "/index.html" : pathname;
  const safe = normalize(relative).replace(/^(\.\.[/\\])+/, "");
  const filePath = join(PUBLIC_DIR, safe);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    sendJson(res, 403, { error: "Forbidden" });
    return;
  }
  try {
    const data = await readFile(filePath);
    res.writeHead(200, {
      "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream",
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch {
    sendJson(res, 404, { error: "Not found" });
  }
}

function parsePredictBody(body: Record<string, unknown>): JevDecisionRequest {
  const state = body.state;
  if (typeof state !== "string" && (typeof state !== "object" || state === null)) {
    throw new Error("state must be a string or JSON object");
  }
  const questions = (body.questions as JevQuestions | undefined) ?? TICKET_QUESTIONS;
  return {
    state: state as JevState,
    questions,
    model: typeof body.model === "string" ? body.model : undefined,
  };
}

function sanitizeResult(result: Awaited<ReturnType<typeof decide>>) {
  return {
    mode: result.mode,
    label: modeLabel(result.mode),
    transport: result.transport,
    model: result.model,
    answers: result.answers,
    usage: result.usage,
    latencyMs: result.latencyMs,
    id: result.id,
    provider: result.provider,
    raw: result.raw,
  };
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > 200_000) throw new Error("Request body too large");
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8");
  const parsed = JSON.parse(text) as unknown;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("JSON body must be an object");
  }
  return parsed as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(body);
}
