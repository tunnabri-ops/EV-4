// Minimal MCP-style stdio server (JSON-RPC 2.0, newline-delimited).
// Tools are read/score only: an agent can validate a dataset, score
// recorded outputs, compare two runs, and summarise a trace. Nothing
// here calls a model or writes files.

import { createInterface } from "node:readline";
import { parseDataset, parseOutputs, runEval, compareRuns, validateDataset } from "./eval.js";
import { parseTrace, summarizeTrace } from "./trace.js";

const TOOLS = [
  {
    name: "validate_dataset",
    description: "Validate an EV-4 eval dataset (JSON array text, JSONL, or CSV with id,input,expected,tags).",
    inputSchema: { type: "object", properties: { dataset: { type: "string" } }, required: ["dataset"] },
  },
  {
    name: "run_eval",
    description: "Score recorded outputs against a dataset with deterministic checks. Returns pass rate, per-case scores and failed checks.",
    inputSchema: {
      type: "object",
      properties: {
        dataset: { type: "string" },
        outputs: { type: "string" },
        name: { type: "string" },
        passScore: { type: "number" },
      },
      required: ["dataset", "outputs"],
    },
  },
  {
    name: "compare_runs",
    description: "Compare two EV-4 run reports (JSON text). Returns regressions, improvements and a CI gate verdict.",
    inputSchema: {
      type: "object",
      properties: { before: { type: "string" }, after: { type: "string" }, maxDrop: { type: "number" } },
      required: ["before", "after"],
    },
  },
  {
    name: "trace_summary",
    description: "Summarise agent trace spans (JSONL text): latency percentiles, errors, tokens, cost, slowest spans.",
    inputSchema: { type: "object", properties: { trace: { type: "string" } }, required: ["trace"] },
  },
];

export async function handleRequest(request) {
  const { id, method, params = {} } = request ?? {};
  const reply = (result) => ({ jsonrpc: "2.0", id, result });
  const fail = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
  try {
    if (method === "initialize") {
      return reply({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "ev4", version: "1.0.0" },
      });
    }
    if (method === "tools/list") return reply({ tools: TOOLS });
    if (method === "tools/call") {
      const { name, arguments: args = {} } = params;
      let value;
      if (name === "validate_dataset") value = validateDataset(parseDataset(args.dataset));
      else if (name === "run_eval") {
        value = runEval(parseDataset(args.dataset), parseOutputs(args.outputs), {
          name: args.name ?? "mcp run", passScore: args.passScore,
        });
      } else if (name === "compare_runs") {
        value = compareRuns(JSON.parse(args.before), JSON.parse(args.after), { maxDrop: args.maxDrop });
      } else if (name === "trace_summary") value = summarizeTrace(parseTrace(args.trace));
      else return fail(-32602, `unknown tool: ${name}`);
      return reply({ content: [{ type: "text", text: JSON.stringify(value, null, 2) }] });
    }
    return fail(-32601, `unknown method: ${method}`);
  } catch (err) {
    return fail(-32000, err.message);
  }
}

export function startMcp() {
  const rl = createInterface({ input: process.stdin });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let request;
    try { request = JSON.parse(line); }
    catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } }) + "\n");
      return;
    }
    if (request.id == null) return; // notification
    process.stdout.write(JSON.stringify(await handleRequest(request)) + "\n");
  });
}
