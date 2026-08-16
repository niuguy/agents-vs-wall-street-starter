# Forecast Agent runbook

This runbook covers a clean fixture run, failure recovery, event replay and manual submission. The competition run is deliberately network-independent and uses the frozen corpus.

## Install and verify

Requirements: Node.js 20.11 or newer, npm, Python 3 and Git.

```bash
npm ci
npm test
npm run lint
```

No API key is required for the deterministic or recorded-response test runs. Required LLM mode uses the OpenAI Responses API and reads the key already present in the environment:

```bash
export OPENAI_API_KEY="..."
```

The defaults are `gpt-5.6-luna`, low reasoning, the official `/v1/responses` endpoint, a 6,000-token response cap per API turn and a 20,000-total-token validation cap per company. Optionally set `OPENAI_MODEL`, `OPENAI_REASONING_EFFORT`, `OPENAI_BASE_URL`, `OPENAI_MAX_OUTPUT_TOKENS` or `LLM_CACHE_DIR`. The legacy provider-compatible `LLM_API_URL`, `LLM_API_KEY` and `LLM_MODEL` variables remain supported. Do not put secrets in `entry.json`, command arguments, source files, model prompts or cached responses.

## Private entry setup

```bash
npm run setup:entry
```

Complete the ignored `entry.json` with the real team names and emails, consent confirmation, HTTPS fork URL, final commit, technical setup and final command. Then run:

```bash
npm run check:entry
```

The implemented technical values are:

- Build style: `hybrid`
- Harness/framework: bounded typed company-analysis agent plus deterministic Node.js pipeline
- Primary model: use the exact `OPENAI_MODEL` value (or the default `gpt-5.6-luna`) from the accepted live manifest; list deterministic recipes separately as the calculator/fallback
- Languages/frameworks: JavaScript ESM, Node.js, SheetJS; Python only for the supplied starter tests
- Human input during final run: invoke the command and manually upload the four validated workbooks
- Repository: `https://github.com/niuguy/agents-vs-wall-street-starter`

Use `git rev-parse HEAD` for the final commit after the last implementation commit.

## Final LLM-planned run

Start the run from the intended clean commit at or after the declared cutoff:

```bash
npm run forecast:llm -- --as-of=2026-08-16T17:15:00+01:00
npm run check:llm-run
npm run check:forecasts
```

`forecast:llm` enables `--planner=llm --require-llm-plans`. Publication stops unless all 12 plans came from the configured model, passed validation before calculation, and recorded `ACCEPTED`/`FINISH`. `check:llm-run` rejects deterministic and recorded-fixture model identifiers.

Before spending live tokens, rehearse the same strict boundary offline:

```bash
npm run forecast -- --planner=recorded --require-llm-plans --fixture --as-of=2026-08-16T17:15:00+01:00
npm run check:forecasts
```

This recorded mode validates ordering and failure behavior but does not qualify as a live LLM final run.

An isolated NOVA fixture tests an unseen company from structured cited data through the OpenAI-shaped planning boundary, plan validation, deterministic recipes, forecast versioning and workbook publication without changing the four-company submission configuration:

```bash
npm run fixture:synthetic-company
```

The normal fixture uses a recorded Responses API payload so it remains deterministic and network-independent. To exercise the same fixture with the environment's real `OPENAI_API_KEY`, run `npm run fixture:synthetic-company:live`. Both commands write only ignored artifacts under `research/synthetic-company-*`.

Success prints 12 finite forecasts, a `PASS final forecast run` line and a timestamped manifest path. It creates exactly:

```text
submission/ADI-FY2026Q3.xlsx
submission/DE-FY2026Q3.xlsx
submission/HAS-FY2026.xlsx
submission/HD-FY2026Q2.xlsx
```

Research artifacts go to `research/`; the clear-run manifest goes to `logs/`. Both directories and generated workbooks are ignored by Git.

## Event replay demonstration

```bash
npm run replay:event -- --fixture guidance-update
```

This constructs immutable F0, ingests a typed later guidance event and emits immutable F1 plus JSON and Markdown revision reports under `research/revisions/`. It must report ADI revenue changing from 3,900 to 4,000 USDm, a +100 delta, with the other 11 metrics unchanged.

The additional fixtures `irrelevant-news` and `ambiguous-rumor` demonstrate cited no-change and abstention behavior.

## Failure recovery

- If tests fail, do not run or upload the submission. Fix the failure and rerun the full gate.
- If a source or company stage fails, the pipeline exits non-zero before publication. An existing valid four-file submission remains intact.
- If the live freshness provider is unavailable, the result must explicitly report frozen-corpus fallback; never describe it as live-fresh.
- If `check:forecasts` fails, preserve the error output and timestamped failure log, remove no source data, and rerun only after correcting the cause.
- If a planner fails or emits malformed output, ordinary LLM mode records `DETERMINISTIC_FALLBACK`. Required LLM mode exits non-zero and preserves the previous submission. Never hand-edit a forecast into the workbook.

## Manual upload

After `npm run check:submission` passes, upload each workbook to its matching Forecast Model on OpenStocks. Check the company and period before upload. If uploading again, remember the last valid workbook before the deadline becomes the final forecast.

Retain the final Git commit, timestamped manifest, architecture HTML and private `entry.json` alongside the uploaded workbook set for the submission form.
