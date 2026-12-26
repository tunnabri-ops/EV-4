# EV-4 — agent skill

Use EV-4 to check whether a prompt, model or agent change broke anything,
before claiming it works. Scores are deterministic; there is no model judge.

## When to use

- You changed a prompt/model/agent and have recorded outputs from before
  and after: run both, then `compare` — report regressions by case id.
- A user asks "is this output right / safe / valid JSON / leaking anything":
  score it with the matching checks instead of eyeballing it.
- An agent run was slow or errored and a JSONL trace exists: `trace` it and
  name the slowest spans and errors.

## How

```sh
node bin/ev4.js validate dataset.json
node bin/ev4.js run dataset.json outputs.json --out after.json --gate
node bin/ev4.js compare before.json after.json   # exit 1 = regression
node bin/ev4.js trace trace.jsonl
node bin/ev4.js mcp   # tools: validate_dataset, run_eval, compare_runs, trace_summary
```

Dataset cases: `{id, input, expected?, tags?, checks?}`. Checks: `exact`,
`contains`, `not_contains`, `regex`, `json_valid`, `json_path` (dotted
`path` + `value`), `numeric` (`value`, `tolerance`), `similarity`
(token-F1, threshold default 0.8), `length` (`min`/`max`), `starts_with`,
`ends_with`, `no_pii`, `no_secrets`. Each check may carry `weight` and
`threshold`. Outputs: `{caseId: "text"}` or `{caseId: {output, latencyMs,
tokens, costUsd}}`.

## Rules

- Never invent a score. If there is no recorded output for a case, EV-4
  counts it missing and failed — say so.
- Similarity is token overlap, not meaning. For facts that matter, require
  `contains`/`json_path`/`numeric` checks too.
- A green gate means "no deterministic check regressed", not "the model is
  good". Say exactly that.
- Live runs (`ev4 live`) call the endpoint the user configured; the key
  comes from `EV4_API_KEY` in the environment. Never put a key in a
  dataset, output file, or report.
