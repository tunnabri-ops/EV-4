// Local web studio server (127.0.0.1 by default). Read/score only:
// it never calls a model and never writes files.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { parseDataset, parseOutputs, runEval, compareRuns, validateDataset } from "./eval.js";
import { parseTrace, summarizeTrace } from "./trace.js";
import { runToMarkdown, runToHtml } from "./report.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const MAX_BODY = 2 * 1024 * 1024;

function sendJson(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Error("request body too large (2 MB limit)");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

const asDataset = (value) => (typeof value === "string" ? parseDataset(value) : value);
const asOutputs = (value) => (typeof value === "string" ? parseOutputs(value) : value ?? {});

export function createStudioServer() {
  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://127.0.0.1");
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        const html = await readFile(join(root, "public", "index.html"), "utf8");
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/health") {
        sendJson(res, 200, { ok: true, tool: "EV-4", version: "1.0.0" });
        return;
      }
      if (req.method !== "POST") { sendJson(res, 404, { error: "not found" }); return; }
      const body = await readJsonBody(req);
      if (url.pathname === "/api/validate") {
        sendJson(res, 200, validateDataset(asDataset(body.dataset)));
      } else if (url.pathname === "/api/run") {
        const run = runEval(asDataset(body.dataset), asOutputs(body.outputs), {
          name: body.name ?? "studio run",
          passScore: body.passScore,
        });
        sendJson(res, 200, { run, markdown: runToMarkdown(run), html: runToHtml(run) });
      } else if (url.pathname === "/api/compare") {
        sendJson(res, 200, compareRuns(body.before, body.after, { maxDrop: body.maxDrop }));
      } else if (url.pathname === "/api/trace") {
        const spans = typeof body.trace === "string" ? parseTrace(body.trace) : body.trace ?? [];
        sendJson(res, 200, summarizeTrace(spans));
      } else {
        sendJson(res, 404, { error: "not found" });
      }
    } catch (err) {
      sendJson(res, 400, { error: err.message });
    }
  });
}

export function startStudio(port = 4174, host = "127.0.0.1") {
  const server = createStudioServer();
  return new Promise((resolve) => {
    server.listen(port, host, () => resolve(server));
  });
}
