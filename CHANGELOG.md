# Changelog

## 1.0.0 — 2026-12-26

First release.

- Deterministic eval engine: 13 checks (exact, contains, not_contains,
  regex, json_valid, json_path, numeric, similarity, length, starts_with,
  ends_with, no_pii, no_secrets) with weights and thresholds.
- Datasets as JSON, JSONL or CSV; recorded outputs as JSON object, array
  or JSONL, with latency/token/cost summaries and per-tag pass rates.
- Secret redaction before outputs are stored in a report; missing outputs
  fail closed.
- Run comparison with per-case regressions/improvements and a CI gate
  (exit 1 on regression or pass-rate drop beyond allowance).
- Trace summaries from JSONL spans: latency percentiles, error rate,
  token/cost totals, per-step breakdown, slowest spans.
- Optional live runner against any OpenAI-compatible endpoint (key from
  the environment only, never stored).
- CLI (`validate`, `run`, `live`, `compare`, `trace`, `demo`, `serve`,
  `mcp`), local web studio on 127.0.0.1, MCP stdio server with four
  read/score-only tools.
- Markdown and standalone HTML reports. Zero dependencies, Node.js 18+.
