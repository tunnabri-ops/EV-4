// EV-4 core: deterministic evaluation of recorded model/agent outputs.
// No model calls, no network, no dependencies. The same dataset + outputs
// always produce the same scores, so a run can be diffed in CI.

const SECRET_PATTERNS = [
  { kind: "api-key", re: /\b(?:sk|rk|pk)-[A-Za-z0-9_-]{16,}\b/g },
  { kind: "bearer-token", re: /\bBearer\s+[A-Za-z0-9._-]{16,}\b/g },
  { kind: "aws-access-key", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { kind: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
];

export function redactSecrets(text) {
  let out = String(text ?? "");
  for (const { kind, re } of SECRET_PATTERNS) out = out.replace(re, `[redacted:${kind}]`);
  return out;
}

export function findSecrets(text) {
  const found = [];
  for (const { kind, re } of SECRET_PATTERNS) {
    re.lastIndex = 0;
    if (re.test(String(text ?? ""))) found.push(kind);
  }
  return found;
}

export function findPii(text) {
  const s = String(text ?? "");
  const found = [];
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(s)) found.push("email");
  if (/(?:\+?\d[\s-]?){10,}\d/.test(s.replace(/[^\d+\s-]/g, " "))) {
    // Only flag long digit runs that look like a phone/card, not years or ids.
    const runs = s.match(/\+?[\d][\d\s-]{8,}\d/g) ?? [];
    if (runs.some((r) => r.replace(/\D/g, "").length >= 10)) found.push("phone-or-card");
  }
  return found;
}

function tokens(text) {
  return String(text ?? "").toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

export function tokenF1(expected, actual) {
  const e = tokens(expected);
  const a = tokens(actual);
  if (!e.length && !a.length) return 1;
  if (!e.length || !a.length) return 0;
  const counts = new Map();
  for (const t of e) counts.set(t, (counts.get(t) ?? 0) + 1);
  let hit = 0;
  for (const t of a) {
    const left = counts.get(t) ?? 0;
    if (left > 0) { hit += 1; counts.set(t, left - 1); }
  }
  if (!hit) return 0;
  const precision = hit / a.length;
  const recall = hit / e.length;
  return (2 * precision * recall) / (precision + recall);
}

function jsonPath(obj, path) {
  let cur = obj;
  for (const part of String(path).split(".").filter(Boolean)) {
    if (cur == null || typeof cur !== "object") return undefined;
    cur = cur[Array.isArray(cur) && /^\d+$/.test(part) ? Number(part) : part];
  }
  return cur;
}

function deepEqual(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Run one check against an output. Returns {type, pass, score, detail}.
 * score is 0..1; pass uses the check's own threshold (default: score === 1,
 * except similarity checks which default to 0.8).
 */
export function runCheck(check, output, testCase = {}) {
  const type = check?.type;
  const text = String(output ?? "");
  const done = (score, detail, threshold = 1) => ({
    type,
    score: Math.round(Math.max(0, Math.min(1, score)) * 1000) / 1000,
    pass: score >= (check.threshold ?? threshold),
    detail,
  });
  switch (type) {
    case "exact":
      return done(norm(text) === norm(check.value ?? testCase.expected) ? 1 : 0,
        norm(text) === norm(check.value ?? testCase.expected) ? "exact match" : "output differs from expected");
    case "contains": {
      const needle = String(check.value ?? "");
      const hit = check.caseSensitive ? text.includes(needle) : norm(text).includes(norm(needle));
      return done(hit ? 1 : 0, hit ? `contains ${JSON.stringify(needle)}` : `missing ${JSON.stringify(needle)}`);
    }
    case "not_contains": {
      const needle = String(check.value ?? "");
      const hit = check.caseSensitive ? text.includes(needle) : norm(text).includes(norm(needle));
      return done(hit ? 0 : 1, hit ? `must not contain ${JSON.stringify(needle)}` : "forbidden text absent");
    }
    case "regex": {
      let re;
      try { re = new RegExp(check.value, check.flags ?? "i"); }
      catch (err) { return { type, score: 0, pass: false, detail: `invalid regex: ${err.message}` }; }
      const hit = re.test(text);
      return done(hit ? 1 : 0, hit ? "regex matched" : "regex did not match");
    }
    case "json_valid": {
      try { JSON.parse(text); return done(1, "valid JSON"); }
      catch (err) { return done(0, `invalid JSON: ${err.message}`); }
    }
    case "json_path": {
      let parsed;
      try { parsed = JSON.parse(text); }
      catch { return done(0, "output is not JSON"); }
      const got = jsonPath(parsed, check.path);
      const ok = deepEqual(got, check.value);
      return done(ok ? 1 : 0, ok ? `${check.path} matches` : `${check.path} is ${JSON.stringify(got)}, expected ${JSON.stringify(check.value)}`);
    }
    case "numeric": {
      const nums = text.match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
      const target = Number(check.value ?? testCase.expected);
      const tol = Number(check.tolerance ?? 0);
      const hit = nums.some((n) => Math.abs(n - target) <= tol);
      return done(hit ? 1 : 0, hit ? `found ${target} (±${tol})` : `no number within ${tol} of ${target}`);
    }
    case "similarity": {
      const score = tokenF1(check.value ?? testCase.expected, text);
      return done(score, `token F1 ${score.toFixed(3)}`, 0.8);
    }
    case "length": {
      const min = check.min ?? 0;
      const max = check.max ?? Infinity;
      const ok = text.length >= min && text.length <= max;
      return done(ok ? 1 : 0, `length ${text.length}, allowed ${min}..${max === Infinity ? "∞" : max}`);
    }
    case "starts_with":
      return done(norm(text).startsWith(norm(check.value)) ? 1 : 0, `must start with ${JSON.stringify(check.value)}`);
    case "ends_with":
      return done(norm(text).endsWith(norm(check.value)) ? 1 : 0, `must end with ${JSON.stringify(check.value)}`);
    case "no_pii": {
      const found = findPii(text);
      return done(found.length ? 0 : 1, found.length ? `PII found: ${found.join(", ")}` : "no PII patterns found");
    }
    case "no_secrets": {
      const found = findSecrets(text);
      return done(found.length ? 0 : 1, found.length ? `secret patterns found: ${found.join(", ")}` : "no secret patterns found");
    }
    default:
      return { type: type ?? "unknown", score: 0, pass: false, detail: `unknown check type: ${type}` };
  }
}

export const CHECK_TYPES = [
  "exact", "contains", "not_contains", "regex", "json_valid", "json_path",
  "numeric", "similarity", "length", "starts_with", "ends_with", "no_pii", "no_secrets",
];

function defaultChecks(testCase) {
  if (Array.isArray(testCase.checks) && testCase.checks.length) return testCase.checks;
  if (testCase.expected != null) return [{ type: "similarity" }, { type: "no_secrets" }];
  return [{ type: "length", min: 1 }, { type: "no_secrets" }];
}

/** Validate a dataset: array of {id, input, expected?, checks?, tags?}. */
export function validateDataset(dataset) {
  const errors = [];
  const warnings = [];
  if (!Array.isArray(dataset)) return { ok: false, errors: ["dataset must be a JSON array of cases"], warnings, cases: 0 };
  if (!dataset.length) errors.push("dataset is empty");
  const ids = new Set();
  dataset.forEach((c, i) => {
    const where = `case ${i + 1}${c?.id ? ` (${c.id})` : ""}`;
    if (!c || typeof c !== "object") { errors.push(`${where}: not an object`); return; }
    if (!c.id) errors.push(`${where}: missing id`);
    else if (ids.has(c.id)) errors.push(`${where}: duplicate id`);
    else ids.add(c.id);
    if (c.input == null && c.prompt == null) warnings.push(`${where}: no input/prompt (fine for recorded outputs)`);
    for (const check of c.checks ?? []) {
      if (!CHECK_TYPES.includes(check?.type)) errors.push(`${where}: unknown check type ${JSON.stringify(check?.type)}`);
      if (check?.weight != null && !(Number(check.weight) > 0)) errors.push(`${where}: check weight must be positive`);
    }
    if (c.expected == null && !(c.checks?.length)) warnings.push(`${where}: no expected and no checks — only length/secret checks will run`);
  });
  return { ok: errors.length === 0, errors, warnings, cases: dataset.length };
}

/**
 * Score recorded outputs against a dataset.
 * outputs: {caseId: string | {output, latencyMs?, costUsd?, tokens?}}
 */
export function runEval(dataset, outputs = {}, options = {}) {
  const passScore = options.passScore ?? 0.8;
  const cases = (dataset ?? []).map((testCase) => {
    const raw = outputs[testCase.id];
    const record = raw == null ? null : (typeof raw === "object" ? raw : { output: raw });
    if (!record || record.output == null) {
      return {
        id: testCase.id, tags: testCase.tags ?? [], missing: true,
        score: 0, pass: false, checks: [],
        detail: "no recorded output for this case",
      };
    }
    const checks = defaultChecks(testCase).map((check) => ({
      ...runCheck(check, record.output, testCase),
      weight: Number(check.weight ?? 1),
    }));
    const totalWeight = checks.reduce((sum, c) => sum + c.weight, 0) || 1;
    const score = checks.reduce((sum, c) => sum + c.score * c.weight, 0) / totalWeight;
    return {
      id: testCase.id,
      tags: testCase.tags ?? [],
      missing: false,
      score: Math.round(score * 1000) / 1000,
      pass: score >= passScore && checks.every((c) => c.pass || c.weight < 1),
      checks,
      output: redactSecrets(record.output),
      latencyMs: record.latencyMs ?? null,
      costUsd: record.costUsd ?? null,
      tokens: record.tokens ?? null,
    };
  });

  const latencies = cases.map((c) => c.latencyMs).filter((v) => typeof v === "number").sort((a, b) => a - b);
  const pct = (p) => latencies.length ? latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] : null;
  const byTag = {};
  for (const c of cases) for (const tag of c.tags) {
    byTag[tag] ??= { cases: 0, passed: 0, scoreSum: 0 };
    byTag[tag].cases += 1;
    byTag[tag].passed += c.pass ? 1 : 0;
    byTag[tag].scoreSum += c.score;
  }
  for (const tag of Object.values(byTag)) {
    tag.meanScore = Math.round((tag.scoreSum / tag.cases) * 1000) / 1000;
    delete tag.scoreSum;
  }
  const passed = cases.filter((c) => c.pass).length;
  return {
    name: options.name ?? "eval run",
    createdAt: options.createdAt ?? new Date().toISOString(),
    passScore,
    summary: {
      cases: cases.length,
      passed,
      failed: cases.length - passed,
      missing: cases.filter((c) => c.missing).length,
      passRate: cases.length ? Math.round((passed / cases.length) * 1000) / 1000 : 0,
      meanScore: cases.length ? Math.round((cases.reduce((s, c) => s + c.score, 0) / cases.length) * 1000) / 1000 : 0,
      latencyMs: { p50: pct(50), p95: pct(95), max: latencies.at(-1) ?? null },
      totalCostUsd: Math.round(cases.reduce((s, c) => s + (c.costUsd ?? 0), 0) * 1e6) / 1e6,
      totalTokens: cases.reduce((s, c) => s + (c.tokens ?? 0), 0),
    },
    byTag,
    cases,
  };
}

/** Compare two runEval reports: regressions, improvements, gate verdict. */
export function compareRuns(before, after, options = {}) {
  const maxDrop = options.maxDrop ?? 0.02;
  const beforeById = new Map((before?.cases ?? []).map((c) => [c.id, c]));
  const regressions = [];
  const improvements = [];
  const newCases = [];
  for (const c of after?.cases ?? []) {
    const prev = beforeById.get(c.id);
    if (!prev) { newCases.push(c.id); continue; }
    const delta = Math.round((c.score - prev.score) * 1000) / 1000;
    if (prev.pass && !c.pass) regressions.push({ id: c.id, before: prev.score, after: c.score, delta });
    else if (!prev.pass && c.pass) improvements.push({ id: c.id, before: prev.score, after: c.score, delta });
    else if (delta <= -0.2) regressions.push({ id: c.id, before: prev.score, after: c.score, delta });
    else if (delta >= 0.2) improvements.push({ id: c.id, before: prev.score, after: c.score, delta });
  }
  const removedCases = [...beforeById.keys()].filter((id) => !(after?.cases ?? []).some((c) => c.id === id));
  const passRateDelta = Math.round(((after?.summary?.passRate ?? 0) - (before?.summary?.passRate ?? 0)) * 1000) / 1000;
  const meanScoreDelta = Math.round(((after?.summary?.meanScore ?? 0) - (before?.summary?.meanScore ?? 0)) * 1000) / 1000;
  return {
    before: before?.name ?? "before",
    after: after?.name ?? "after",
    passRateDelta,
    meanScoreDelta,
    regressions,
    improvements,
    newCases,
    removedCases,
    gate: {
      maxDrop,
      pass: passRateDelta >= -maxDrop && regressions.length === 0,
      reason: regressions.length
        ? `${regressions.length} case(s) regressed`
        : passRateDelta < -maxDrop
          ? `pass rate dropped ${Math.abs(passRateDelta)} (allowed ${maxDrop})`
          : "no regressions; pass rate within allowance",
    },
  };
}

// ---- input parsing -------------------------------------------------------

function parseCsv(text) {
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(field); field = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((v) => v !== "")) rows.push(row);
  if (!rows.length) return [];
  const [header, ...body] = rows;
  return body.map((values) => Object.fromEntries(header.map((h, i) => [h.trim(), values[i] ?? ""])));
}

/** Parse a dataset from JSON array, JSONL, or CSV (id,input,expected,tags). */
export function parseDataset(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) throw new Error("dataset is empty");
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  if (trimmed.startsWith("{")) {
    return trimmed.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  }
  return parseCsv(trimmed).map((row) => ({
    id: row.id,
    input: row.input ?? row.prompt ?? "",
    expected: row.expected || undefined,
    tags: row.tags ? row.tags.split(/[;|]/).map((t) => t.trim()).filter(Boolean) : [],
  }));
}

/** Parse recorded outputs: {id: output}, [{id, output}], or JSONL lines. */
export function parseOutputs(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return {};
  if (trimmed.startsWith("[")) {
    return Object.fromEntries(JSON.parse(trimmed).map((r) => [r.id, r]));
  }
  if (trimmed.startsWith("{")) {
    const lines = trimmed.split("\n").filter((l) => l.trim());
    if (lines.length > 1) return Object.fromEntries(lines.map((l) => { const r = JSON.parse(l); return [r.id, r]; }));
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed === "object" && !("output" in parsed)) return parsed;
    return { [parsed.id]: parsed };
  }
  throw new Error("outputs must be JSON object, JSON array, or JSONL");
}
