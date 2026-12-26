import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { handleRequest } from "../src/mcp.js";
import { startStudio } from "../src/server.js";

const exec = promisify(execFile);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const cli = join(root, "bin", "ev4.js");

async function runCli(args) {
  try {
    const { stdout, stderr } = await exec(process.execPath, [cli, ...args], { cwd: root });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

test("CLI demo passes all cases", async () => {
  const { code, stdout } = await runCli(["demo"]);
  assert.equal(code, 0);
  assert.match(stdout, /4\/4 passed/);
});

test("CLI validate + run + trace on the bundled examples", async () => {
  const validate = await runCli(["validate", "examples/dataset.json"]);
  assert.equal(validate.code, 0);
  assert.match(validate.stdout, /"ok": true/);

  const run = await runCli(["run", "examples/dataset.json", "examples/outputs.json", "--gate"]);
  assert.equal(run.code, 0);
  assert.match(run.stdout, /5\/5 passed/);

  const trace = await runCli(["trace", "examples/trace.jsonl"]);
  assert.equal(trace.code, 0);
  const summary = JSON.parse(trace.stdout);
  assert.equal(summary.spans, 6);
  assert.equal(summary.errors, 1);
});

test("CLI compare exits 1 when the gate fails", async () => {
  const { writeFile, mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "ev4-"));
  const before = { name: "before", summary: { passRate: 1, meanScore: 1 },
    cases: [{ id: "a", score: 1, pass: true }] };
  const after = { name: "after", summary: { passRate: 0, meanScore: 0 },
    cases: [{ id: "a", score: 0, pass: false }] };
  await writeFile(join(dir, "before.json"), JSON.stringify(before));
  await writeFile(join(dir, "after.json"), JSON.stringify(after));
  const cmp = await runCli(["compare", join(dir, "before.json"), join(dir, "after.json")]);
  assert.equal(cmp.code, 1);
  assert.match(cmp.stdout, /Gate: FAIL/);
});

test("CLI unknown command exits 2", async () => {
  const { code } = await runCli(["frobnicate"]);
  assert.equal(code, 2);
});

test("MCP initialize, tools/list and tools/call", async () => {
  const init = await handleRequest({ id: 1, method: "initialize" });
  assert.equal(init.result.serverInfo.name, "ev4");
  const list = await handleRequest({ id: 2, method: "tools/list" });
  assert.deepEqual(list.result.tools.map((t) => t.name),
    ["validate_dataset", "run_eval", "compare_runs", "trace_summary"]);
  const call = await handleRequest({
    id: 3, method: "tools/call",
    params: { name: "run_eval", arguments: {
      dataset: "[{\"id\":\"a\",\"checks\":[{\"type\":\"contains\",\"value\":\"yes\"}]}]",
      outputs: "{\"a\":\"yes\"}",
    } },
  });
  const run = JSON.parse(call.result.content[0].text);
  assert.equal(run.summary.passed, 1);
  const bad = await handleRequest({ id: 4, method: "tools/call", params: { name: "nope", arguments: {} } });
  assert.ok(bad.error);
});

test("studio server serves the page and the scoring API", async () => {
  const server = await startStudio(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const page = await fetch(`${base}/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /EV-4 studio/);

    const health = await (await fetch(`${base}/api/health`)).json();
    assert.equal(health.ok, true);

    const res = await fetch(`${base}/api/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        dataset: "[{\"id\":\"a\",\"checks\":[{\"type\":\"contains\",\"value\":\"yes\"}]}]",
        outputs: "{\"a\":\"no\"}",
      }),
    });
    const data = await res.json();
    assert.equal(data.run.summary.passed, 0);
    assert.match(data.markdown, /0\/1 passed/);

    const trace = await fetch(`${base}/api/trace`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trace: "{\"name\":\"llm.call\",\"durationMs\":500}" }),
    });
    assert.equal((await trace.json()).spans, 1);

    const missing = await fetch(`${base}/api/nope`, { method: "POST", body: "{}" });
    assert.equal(missing.status, 404);
  } finally {
    server.close();
  }
});
