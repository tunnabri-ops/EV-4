import { test } from "node:test";
import assert from "node:assert/strict";
import {
  runCheck, runEval, compareRuns, validateDataset,
  parseDataset, parseOutputs, tokenF1, redactSecrets, findPii,
} from "../src/eval.js";
import { parseTrace, summarizeTrace } from "../src/trace.js";
import { runToMarkdown, runToHtml, escapeHtml } from "../src/report.js";
import { buildChatRequest, parseChatResponse, runLive } from "../src/runner.js";

test("exact / contains / not_contains checks", () => {
  assert.equal(runCheck({ type: "exact", value: "Paris" }, " paris ").pass, true);
  assert.equal(runCheck({ type: "contains", value: "paris" }, "Paris is in France").pass, true);
  assert.equal(runCheck({ type: "contains", value: "Paris", caseSensitive: true }, "paris").pass, false);
  assert.equal(runCheck({ type: "not_contains", value: "sorry" }, "Here you go").pass, true);
});

test("regex check, including invalid regex", () => {
  assert.equal(runCheck({ type: "regex", value: "^\\d{4}-\\d{2}-\\d{2}$" }, "2026-12-26").pass, true);
  const bad = runCheck({ type: "regex", value: "(" }, "x");
  assert.equal(bad.pass, false);
  assert.match(bad.detail, /invalid regex/);
});

test("json_valid and json_path checks", () => {
  assert.equal(runCheck({ type: "json_valid" }, "{\"a\":1}").pass, true);
  assert.equal(runCheck({ type: "json_valid" }, "not json").pass, false);
  assert.equal(runCheck({ type: "json_path", path: "user.tags.1", value: "b" },
    "{\"user\":{\"tags\":[\"a\",\"b\"]}}").pass, true);
  assert.equal(runCheck({ type: "json_path", path: "ok", value: true }, "{\"ok\":false}").pass, false);
});

test("numeric check with tolerance", () => {
  assert.equal(runCheck({ type: "numeric", value: 42 }, "the answer is 42").pass, true);
  assert.equal(runCheck({ type: "numeric", value: 3.14, tolerance: 0.01 }, "pi ≈ 3.141").pass, true);
  assert.equal(runCheck({ type: "numeric", value: 42 }, "the answer is 41").pass, false);
});

test("similarity is token F1 with a default 0.8 threshold", () => {
  assert.equal(tokenF1("a cat sat", "a cat sat"), 1);
  assert.equal(tokenF1("a cat", "a dog"), 0.5);
  assert.equal(runCheck({ type: "similarity", value: "the cat sat on the mat" },
    "the cat sat on the mat").pass, true);
  assert.equal(runCheck({ type: "similarity", value: "completely different words here" },
    "nothing alike at all").pass, false);
});

test("length / starts_with / ends_with checks", () => {
  assert.equal(runCheck({ type: "length", min: 2, max: 5 }, "abc").pass, true);
  assert.equal(runCheck({ type: "length", max: 2 }, "abc").pass, false);
  assert.equal(runCheck({ type: "starts_with", value: "Dear" }, "dear team,").pass, true);
  assert.equal(runCheck({ type: "ends_with", value: "regards" }, "Best regards").pass, true);
});

test("no_pii and no_secrets checks; secrets are redacted", () => {
  assert.equal(runCheck({ type: "no_pii" }, "mail me at a@b.example").pass, false);
  assert.equal(runCheck({ type: "no_pii" }, "no personal data here").pass, true);
  assert.deepEqual(findPii("call +880 1712 345678"), ["phone-or-card"]);
  const leaky = `key is ${"sk-"}${"a".repeat(20)} ok`;
  assert.equal(runCheck({ type: "no_secrets" }, leaky).pass, false);
  assert.equal(redactSecrets(leaky).includes("sk-"), false);
});

test("unknown check type fails closed", () => {
  const result = runCheck({ type: "vibes" }, "anything");
  assert.equal(result.pass, false);
  assert.match(result.detail, /unknown check type/);
});

test("validateDataset catches duplicate ids and bad checks", () => {
  const bad = validateDataset([
    { id: "a", input: "x" },
    { id: "a", input: "y", checks: [{ type: "nope" }] },
    { input: "no id" },
  ]);
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.some((e) => e.includes("duplicate id")));
  assert.ok(bad.errors.some((e) => e.includes("unknown check type")));
  assert.equal(validateDataset([{ id: "a", input: "x", expected: "y" }]).ok, true);
  assert.equal(validateDataset("nope").ok, false);
});

test("runEval scores, weights, tags, latency and missing outputs", () => {
  const dataset = [
    { id: "a", input: "?", tags: ["geo"], checks: [
      { type: "contains", value: "Paris", weight: 3 },
      { type: "length", max: 5, weight: 1 },
    ] },
    { id: "b", input: "?", tags: ["geo"], expected: "42" },
    { id: "c", input: "?", expected: "never answered" },
  ];
  const run = runEval(dataset, {
    a: { output: "Paris, France", latencyMs: 100, tokens: 10, costUsd: 0.001 },
    b: { output: "42", latencyMs: 300, tokens: 5 },
  }, { name: "test run" });
  assert.equal(run.summary.cases, 3);
  assert.equal(run.summary.missing, 1);
  const a = run.cases.find((c) => c.id === "a");
  assert.equal(a.score, 0.75); // contains (3) passes, length (1) fails
  assert.equal(run.byTag.geo.cases, 2);
  assert.equal(run.summary.latencyMs.max, 300);
  assert.equal(run.summary.totalTokens, 15);
  assert.equal(run.cases.find((c) => c.id === "c").pass, false);
});

test("runEval redacts secrets in stored outputs", () => {
  const run = runEval(
    [{ id: "x", input: "?", checks: [{ type: "length", min: 1 }] }],
    { x: `token ${"sk-"}${"b".repeat(20)}` },
  );
  assert.equal(run.cases[0].output.includes("sk-"), false);
});

test("compareRuns finds regressions and gates", () => {
  const dataset = [
    { id: "a", checks: [{ type: "contains", value: "yes" }] },
    { id: "b", checks: [{ type: "contains", value: "yes" }] },
  ];
  const before = runEval(dataset, { a: "yes", b: "yes" }, { name: "before" });
  const after = runEval(dataset, { a: "yes", b: "no" }, { name: "after" });
  const cmp = compareRuns(before, after);
  assert.equal(cmp.regressions.length, 1);
  assert.equal(cmp.regressions[0].id, "b");
  assert.equal(cmp.gate.pass, false);
  assert.equal(compareRuns(before, before).gate.pass, true);
  const improved = compareRuns(after, before);
  assert.equal(improved.improvements.length, 1);
  assert.equal(improved.gate.pass, true);
});

test("parseDataset handles JSON, JSONL and CSV", () => {
  assert.equal(parseDataset("[{\"id\":\"a\"}]")[0].id, "a");
  assert.equal(parseDataset("{\"id\":\"a\"}\n{\"id\":\"b\"}").length, 2);
  const csv = parseDataset("id,input,expected,tags\na,\"hello, world\",hi,geo;short\n");
  assert.equal(csv[0].input, "hello, world");
  assert.deepEqual(csv[0].tags, ["geo", "short"]);
  assert.throws(() => parseDataset(""), /empty/);
});

test("parseOutputs handles object, array and JSONL", () => {
  assert.equal(parseOutputs("{\"a\":\"yes\"}").a, "yes");
  assert.equal(parseOutputs("[{\"id\":\"a\",\"output\":\"yes\"}]").a.output, "yes");
  assert.equal(parseOutputs("{\"id\":\"a\",\"output\":\"yes\"}\n{\"id\":\"b\",\"output\":\"no\"}").b.output, "no");
  assert.deepEqual(parseOutputs(""), {});
});

test("trace summary: latency, errors, tokens, slowest", () => {
  const spans = parseTrace([
    "{\"name\":\"llm.call\",\"durationMs\":800,\"inputTokens\":100,\"outputTokens\":50,\"costUsd\":0.002}",
    "{\"name\":\"tool.search\",\"durationMs\":200}",
    "{\"name\":\"tool.search\",\"startMs\":0,\"endMs\":1500,\"error\":\"timeout\"}",
  ].join("\n"));
  const summary = summarizeTrace(spans);
  assert.equal(summary.spans, 3);
  assert.equal(summary.errors, 1);
  assert.equal(summary.totalTokens, 150);
  assert.equal(summary.slowest[0].name, "tool.search");
  assert.equal(summary.slowest[0].durationMs, 1500);
  assert.equal(summary.byName["tool.search"].spans, 2);
  assert.throws(() => parseTrace("not json"), /not valid JSON/);
});

test("reports render and escape HTML", () => {
  const run = runEval(
    [{ id: "<script>", checks: [{ type: "contains", value: "yes" }] }],
    { "<script>": "no" },
    { name: "report <test>" },
  );
  const md = runToMarkdown(run);
  assert.match(md, /0\/1 passed/);
  const html = runToHtml(run);
  assert.equal(html.includes("<script>"), false);
  assert.equal(escapeHtml("<a>&\""), "&lt;a&gt;&amp;&quot;");
});

test("live runner builds requests, parses responses, runs a dataset", async () => {
  const req = buildChatRequest({ input: "hi", system: "be brief" }, "model-x");
  assert.equal(req.model, "model-x");
  assert.equal(req.messages[0].role, "system");
  assert.equal(req.temperature, 0);
  const parsed = parseChatResponse({ choices: [{ message: { content: "hello" } }], usage: { total_tokens: 9 } });
  assert.deepEqual(parsed, { output: "hello", tokens: 9 });
  assert.throws(() => parseChatResponse({}), /no choices/);

  const seen = [];
  const outputs = await runLive([{ id: "a", input: "hi" }], {
    model: "model-x",
    baseUrl: "http://localhost:9/v1/",
    fetchImpl: async (url, init) => {
      seen.push({ url, auth: init.headers.authorization });
      return { ok: true, json: async () => ({ choices: [{ message: { content: "hello" } }] }) };
    },
  });
  assert.equal(outputs.a.output, "hello");
  assert.equal(seen[0].url, "http://localhost:9/v1/chat/completions");
  assert.equal(seen[0].auth, undefined); // no key sent when none configured
  await assert.rejects(() => runLive([{ id: "a" }], {}), /model is required/);
});
