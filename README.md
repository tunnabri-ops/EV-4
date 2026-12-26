# EV-4

**Did the new prompt break anything? Answer in one command — offline, deterministic, no API key.**

EV-4 is a local-first evaluation and trace lab for LLM and agent apps, in one
folder with zero dependencies. Score recorded outputs against a dataset with
deterministic checks, compare two runs to catch regressions before they ship,
and summarise agent traces to see where the time, tokens and errors went.

Inspired by [future-agi/future-agi](https://github.com/future-agi/future-agi),
the open-source LLM evaluation/observability platform trending on GitHub —
EV-4 is an original, single-folder take on the same idea: the eval loop
without the platform.

## Why

- **Deterministic.** The same dataset + outputs always produce the same
  scores, so runs diff cleanly in CI. No model judge, no flaky verdicts.
- **Offline by default.** Recorded outputs are scored locally. A live run
  against an OpenAI-compatible endpoint (Ollama, LM Studio, or a hosted
  provider you choose) is optional.
- **Private.** Outputs never leave your machine, and secret-looking strings
  are redacted before they are stored in a report.
- **Zero dependencies.** Node.js 18+ and this folder. That is the whole install.

## Quick start

```sh
git clone https://github.com/tunnabri-ops/EV-4.git
cd EV-4
node bin/ev4.js demo
node bin/ev4.js run examples/dataset.json examples/outputs.json --gate
node bin/ev4.js trace examples/trace.jsonl
node bin/ev4.js serve        # web studio on http://127.0.0.1:4174/
```

## Datasets

JSON array, JSONL, or CSV (`id,input,expected,tags`):

```json
[
  { "id": "capital", "input": "Capital of France?", "expected": "Paris",
    "tags": ["geo"],
    "checks": [{ "type": "contains", "value": "Paris" },
               { "type": "length", "max": 80 }] },
  { "id": "json", "input": "Return {\"ok\": true}", "tags": ["format"],
    "checks": [{ "type": "json_valid" },
               { "type": "json_path", "path": "ok", "value": true }] }
]
```

Cases without `checks` fall back to a similarity check against `expected`
plus a secret scan. `ev4 validate <dataset>` catches duplicate ids and
unknown check types before you run anything.

## Checks

| Check | Meaning |
|---|---|
| `exact` | Normalised output equals `value`/`expected` |
| `contains` / `not_contains` | Substring present / absent (`caseSensitive` optional) |
| `regex` | Output matches the pattern |
| `json_valid` | Output parses as JSON |
| `json_path` | Value at a dotted path (`user.tags.1`) deep-equals `value` |
| `numeric` | A number in the output is within `tolerance` of `value` |
| `similarity` | Token-F1 against `value`/`expected` (default threshold 0.8) |
| `length` | Character length within `min`..`max` |
| `starts_with` / `ends_with` | Normalised prefix / suffix |
| `no_pii` | No email or phone/card-like patterns |
| `no_secrets` | No API-key / bearer-token / private-key patterns |

Every check takes an optional `weight` (default 1) and `threshold`. A case
passes when its weighted score reaches `--pass-score` (default 0.8) and no
full-weight check failed. Missing outputs fail closed and are counted.

## Recorded outputs

JSON object, JSON array, or JSONL. Latency, tokens and cost are optional and
feed the run summary (p50/p95 latency, totals, per-tag pass rates):

```json
{ "capital": { "output": "Paris", "latencyMs": 210, "tokens": 12, "costUsd": 0.0001 } }
```

## Live runs (optional)

```sh
# Local Ollama (no key needed)
node bin/ev4.js live examples/dataset.json --model llama3.1 --out outputs.json

# Any OpenAI-compatible endpoint; the key comes from the environment only
EV4_API_KEY=... node bin/ev4.js live examples/dataset.json \
  --model your-model --base-url https://provider.example/v1 --out outputs.json

node bin/ev4.js run examples/dataset.json outputs.json --out report.json --md report.md --html report.html
```

## Regression gate

```sh
node bin/ev4.js run dataset.json outputs-v1.json --out before.json
# ... change the prompt or model, record new outputs ...
node bin/ev4.js run dataset.json outputs-v2.json --out after.json
node bin/ev4.js compare before.json after.json   # exit 1 on any regression
```

`compare` lists regressions and improvements case by case, the pass-rate and
mean-score deltas, and new/removed cases. The gate fails on any regressed
case or a pass-rate drop beyond `--max-drop` (default 0.02) — drop it into CI
as-is.

## Traces

Feed JSONL spans from an agent run and get latency percentiles, error rate,
token/cost totals, per-step breakdown and the slowest spans:

```sh
node bin/ev4.js trace examples/trace.jsonl
```

```json
{"name":"llm.call","durationMs":820,"inputTokens":480,"outputTokens":160,"costUsd":0.004}
{"name":"tool.search","durationMs":1900,"error":"timeout"}
```

## Web studio and MCP

`ev4 serve` opens a local studio (127.0.0.1) to paste a dataset + outputs,
score them, validate, and summarise traces. `ev4 mcp` starts an MCP-style
stdio server with four read/score-only tools — `validate_dataset`,
`run_eval`, `compare_runs`, `trace_summary` — so a coding agent can check
its own change before claiming it works. Neither surface calls a model or
writes files.

## Honest limits

- Deterministic checks only. EV-4 cannot judge tone, faithfulness or
  hallucination the way a model judge can — it tells you exactly what it
  checked, and nothing more.
- `similarity` is token overlap, not meaning. Two opposite sentences can
  score well; pair it with `contains`/`not_contains` for facts that matter.
- PII/secret scans are pattern-based tripwires, not a compliance guarantee.
- Traces are summarised from files you supply; EV-4 is not a tracing
  backend and does not collect spans from running processes.
- The studio is API-tested locally; it has not been visually tested in a
  real browser.

## Development

```sh
npm test        # node --test, 23 tests
npm run demo
```

MIT licensed. See [CHANGELOG.md](CHANGELOG.md) and [SKILL.md](SKILL.md)
(agent usage notes).
