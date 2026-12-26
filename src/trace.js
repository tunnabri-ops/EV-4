// Trace summaries: ingest JSONL spans from an agent run and answer
// "where did the time, tokens and errors go?" without a tracing backend.

import { redactSecrets } from "./eval.js";

/** Parse JSONL spans: {name, durationMs|startMs+endMs, tokens?, costUsd?, error?, parent?} */
export function parseTrace(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) return JSON.parse(trimmed);
  return trimmed.split("\n").filter((l) => l.trim()).map((line, i) => {
    try { return JSON.parse(line); }
    catch { throw new Error(`trace line ${i + 1} is not valid JSON`); }
  });
}

function durationOf(span) {
  if (typeof span.durationMs === "number") return span.durationMs;
  if (typeof span.startMs === "number" && typeof span.endMs === "number") return Math.max(0, span.endMs - span.startMs);
  return null;
}

export function summarizeTrace(spans) {
  const list = (spans ?? []).map((span) => ({
    name: String(span.name ?? span.type ?? "span"),
    durationMs: durationOf(span),
    tokens: typeof span.tokens === "number" ? span.tokens
      : (span.inputTokens ?? 0) + (span.outputTokens ?? 0) || null,
    costUsd: typeof span.costUsd === "number" ? span.costUsd : null,
    error: span.error ? redactSecrets(String(span.error)) : null,
  }));
  const durations = list.map((s) => s.durationMs).filter((v) => v != null).sort((a, b) => a - b);
  const pct = (p) => durations.length
    ? durations[Math.min(durations.length - 1, Math.floor((p / 100) * durations.length))]
    : null;
  const byName = {};
  for (const span of list) {
    byName[span.name] ??= { spans: 0, errors: 0, totalMs: 0, tokens: 0, costUsd: 0 };
    const bucket = byName[span.name];
    bucket.spans += 1;
    bucket.errors += span.error ? 1 : 0;
    bucket.totalMs += span.durationMs ?? 0;
    bucket.tokens += span.tokens ?? 0;
    bucket.costUsd = Math.round((bucket.costUsd + (span.costUsd ?? 0)) * 1e6) / 1e6;
  }
  const errors = list.filter((s) => s.error);
  return {
    spans: list.length,
    errors: errors.length,
    errorRate: list.length ? Math.round((errors.length / list.length) * 1000) / 1000 : 0,
    totalMs: durations.reduce((s, v) => s + v, 0),
    latencyMs: { p50: pct(50), p95: pct(95), max: durations.at(-1) ?? null },
    totalTokens: list.reduce((s, x) => s + (x.tokens ?? 0), 0),
    totalCostUsd: Math.round(list.reduce((s, x) => s + (x.costUsd ?? 0), 0) * 1e6) / 1e6,
    slowest: [...list].filter((s) => s.durationMs != null)
      .sort((a, b) => b.durationMs - a.durationMs).slice(0, 5)
      .map((s) => ({ name: s.name, durationMs: s.durationMs, error: s.error })),
    byName,
    errorList: errors.map((s) => ({ name: s.name, error: s.error })),
  };
}
