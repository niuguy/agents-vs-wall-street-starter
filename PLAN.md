# Agents vs Wall Street implementation plan

## Goal and definition of done

Build one reproducible command that, from the declared Git commit, researches all four companies, produces a timestamped and cited decision trail, calculates 12 forecasts, validates them, and writes these files:

```text
submission/HD-FY2026Q2.xlsx
submission/ADI-FY2026Q3.xlsx
submission/HAS-FY2026.xlsx
submission/DE-FY2026Q3.xlsx
```

The system is done only when a clean rehearsal finishes within the 45-minute final-run window, `npm run check:submission` passes, and the architecture page accurately describes the run.

## Working rules

- Work in this repository and keep `main` releasable. Use a short-lived feature branch.
- Do not commit `entry.json`, generated research, secrets, or real forecast workbooks before the submission deadline.
- Make one focused commit per completed step below.
- Do not commit a step until its validation gate passes. If it fails, fix it or remove the failed implementation; record meaningful rejected approaches in the architecture notes.
- Every fact used by a forecast must retain company, target period, metric, value, units, accounting basis, evidence type, publication timestamp, source path or URL, and extraction confidence.
- Every run and backtest must have an explicit `asOf` cutoff. Evidence published after the cutoff is forbidden.
- Keep reported values, management guidance, external indicators, assumptions, and calculated forecasts separate.
- Final point forecasts must be produced by visible calculations or backtest-selected rules. Model prose alone is not a calculation.
- Prefer deterministic local processing for retrieval, normalization, calculations, validation, and workbook writing. Use model calls for interpretation and structured extraction where they add measurable value.

## Target architecture

```text
challenge/companies.json
          |
          v
document inventory -> event bundles -> normalized evidence
                                         |
historical labels -> leakage-safe backtests -> selected forecast methods
                                         |
latest evidence + assumptions -> forecast calculations
                                         |
                                 challenge/consistency checks
                                         |
                                 staged workbook generation
                                         |
                              submission checks + timestamped log
```

Suggested repository layout:

```text
src/
  config/             challenge and run configuration
  data/               inventory, event grouping and retrieval
  evidence/           extraction, normalization and schemas
  forecasting/        company-specific models and shared baselines
  validation/         freshness, leakage, units and consistency checks
  workbooks/          template-preserving workbook writer
  run.mjs             final orchestration entry point
backtests/
  labels/             audited historical actuals with citations
  fixtures/           small deterministic test fixtures
tests/
architecture/
logs/                 generated clear-run logs
research/             generated evidence bundles; Git-ignored
submission/           generated workbooks; Git-ignored
```

Node ESM should be the default implementation language because the repository already uses Node and includes the `xlsx` dependency. The supplied Python search helper remains a reference and fallback; do not create a second production pipeline unless a measured need justifies it.

## Step 0 — Establish the reproducible baseline

### Deliverables

- Create a feature branch.
- Run `npm ci` and confirm the supplied tests and validators behave as documented.
- Add standard scripts for `test`, `lint` or syntax checking, and the future `forecast` command.
- Document required runtime versions and environment variables without placing secrets in the repository.
- Capture the initial commit, clean status, corpus document count, and corpus freeze date.

### Validation gate

```bash
npm ci
npm run test:starter
git status --short
```

Pass when dependencies install from the lockfile, all five starter tests pass, the baseline corpus contains 1,139 documents frozen on 2026-08-14, and no unexplained files are staged.

### Commit checkpoint

```text
chore: establish reproducible project baseline
```

## Step 1 — Define data contracts and build the document inventory

### Deliverables

- Define schemas for `Document`, `Evidence`, `Assumption`, `Forecast`, `ValidationResult`, and `RunManifest`.
- Parse the frontmatter for every corpus document.
- Build a reusable inventory keyed by company, publication date, type, reporting period, event, and source authority.
- Group near-duplicate documents from the same earnings event without discarding their provenance.
- Give primary earnings releases and regulatory results higher authority than transcripts, slides, proxy material, and administrative filings.
- Reject malformed dates, unknown tickers, missing files, and publications after the run cutoff.

### Validation gate

Automated tests must prove:

- Exactly 1,139 corpus documents are inventoried: 507 filings, 538 transcript sections, and 94 slides.
- Company totals match `challenge/offline-data/INDEX.md`.
- All documents have the eight expected metadata fields.
- All indexed paths exist and all publication dates are parseable.
- A cutoff query never returns a later document.
- Known same-event variants are grouped but remain individually citable.

```bash
npm test -- document-inventory
```

### Commit checkpoint

```text
feat: add typed corpus inventory and temporal filtering
```

## Step 2 — Build deterministic event-bundle retrieval

### Deliverables

- Retrieve an explicit evidence bundle rather than searching the whole corpus independently for each metric.
- For a challenge run, include the latest results release, regulatory report, prepared remarks, Q&A, slides, and three to five matching historical periods.
- Filter low-value administrative filings unless a forecast specifically needs them, such as Hays share-count changes.
- Rank passages by target period, metric synonym, source authority, recency, and whether the text represents reported results or forward guidance.
- Cache parsed documents so the corpus is read once per run.
- Preserve exact source paths and nearby text for citations.

### Validation gate

Create golden retrieval tests showing that the top bundle includes:

- HD: the 2026 Q1 release and call plus prior Q2 releases.
- ADI: the 2026 Q2 release and Q&A containing Q3 guidance and the gross-margin discussion.
- Hays: the 2026 half-year report and Q4 trading update.
- Deere: the 2026 Q2 release and call plus prior Q3 releases.

The tests must also show that Deere GAAP EPS retrieval no longer promotes irrelevant 2018 results over current evidence, repeated passages are collapsed in the display, and all four default bundles build comfortably within the final-run budget.

```bash
npm test -- retrieval
npm run benchmark:retrieval
```

### Commit checkpoint

```text
feat: retrieve authoritative company event bundles
```

## Step 3 — Extract and normalize forecast evidence

### Deliverables

- Extract structured facts for the exact 12 challenge metrics and their main drivers.
- Normalize `USDm`, `GBPm`, dollars per share, pence per share, and percentage points.
- Classify each value as reported actual, management guidance, historical comparison, external indicator, or assumption.
- Preserve GAAP versus adjusted and quarterly versus annual distinctions.
- Store evidence in machine-readable JSON alongside a human-readable cited research report.
- Add conflict handling: retain conflicting candidates, prefer the authoritative source, and log the resolution.
- Require evidence for every forecast input; unsupported values fail closed.

### Validation gate

- Golden fixtures reproduce audited values from the latest and prior-year releases.
- Percentage tests prove that `4.5` means 4.5 percentage points, not `0.045` or `450`.
- Hays EPS remains in pence and is never converted to pounds in the workbook value.
- GAAP Deere EPS cannot satisfy an adjusted-EPS request, and adjusted HD/ADI metrics cannot be filled by GAAP values.
- Conflicting or ambiguous candidates produce a visible validation result rather than silent selection.
- Every extracted value links to an existing source and publication date.

```bash
npm test -- evidence units accounting-basis
```

### Commit checkpoint

```text
feat: extract normalized and cited financial evidence
```

## Step 4 — Create leakage-safe historical labels and backtests

### Deliverables

- Audit historical actuals for the corresponding HD Q2, ADI Q3, Hays FY, and Deere Q3 metrics, preferably 2021–2025 and at least three usable years per metric.
- Store each label with its original results-document citation and reporting date.
- For each backtest, set the information cutoff to before the result publication date and exclude the result release and all later documents.
- Implement simple baselines: previous-year actual, seasonal trend, and management-guidance midpoint where available.
- Implement the competition-style relative score using each baseline in place of the hidden Wall Street benchmark.
- Report absolute error, percentage error, relative score, directional accuracy, and interval coverage.

### Validation gate

- Every historical label is independently reconciled to its cited release.
- An automated leakage assertion proves no evidence timestamp reaches or exceeds the held-out result date.
- A deliberately leaked fixture fails the test.
- All baselines produce finite results for every usable label.
- Backtest reports are reproducible from the same commit and configuration.

```bash
npm test -- backtests leakage scoring
npm run backtest -- --baseline
```

### Commit checkpoint

```text
feat: add audited labels and leakage-safe backtesting
```

## Step 5 — Implement and select metric-specific forecasting models

### Deliverables

Implement transparent models, starting from the simplest defensible calculation:

- **ADI:** management ranges for revenue and adjusted EPS; Q2 adjusted gross margin bridged by management's stated one-time benefit, mix, and utilization.
- **Hays:** H1 actuals plus H2/Q3/Q4 fee trends; operating-profit consensus and cost-saving bridge; EPS derived through pre-exceptional PBT, finance costs, tax, and weighted-average shares. Treat disposals and continuing operations explicitly.
- **HD:** prior Q2 seasonality plus current Q1/FY guidance; separate core comparable sales from GMS/SRS and other acquisition contributions; bridge adjusted EPS through sales, margin, interest, tax, and shares.
- **Deere:** prior Q3 and current Q2/YTD results; segment sales, price, currency, volume and production-cost bridge; exclude non-recurring Q2 tariff refunds unless evidence supports recurrence; reconcile enterprise earnings with annual net-income guidance.

Each model must emit a point estimate, reasonable interval, formula or calculation trace, assumptions, sensitivity drivers, and cited evidence. More complex adjustments are adopted only when backtests improve on the simpler model.

### Validation gate

- Each metric has at least one deterministic baseline and one fully traceable selected method.
- The selected method beats the previous-year baseline on aggregate backtest score; otherwise the simpler baseline remains selected.
- No forecast is outside management's range without a cited and quantified reason.
- Sensitivity tests move forecasts in financially correct directions.
- Repeated calculation runs with identical evidence produce identical numeric results.
- All 12 challenge outputs are finite and use the exact configured units.

```bash
npm test -- forecasting sensitivities
npm run backtest -- --compare-models
```

### Commit checkpoint

```text
feat: add backtested company forecasting models
```

## Deferred optimization — context-rot robustness

After the deterministic forecasting pipeline and submission path are complete, add controlled robustness tests for any LLM-assisted interpretation. Hold the historical event and task fixed while varying context size, evidence position, ordering, and realistic financial distractors such as wrong-period actuals, GAAP versus adjusted values, superseded guidance, and segment-versus-company metrics. Compare focused, standard event-bundle, distractor-stress, and large-context conditions. Record extraction accuracy, citation accuracy, forecast error, abstentions, latency, and token cost by model version. This optimization must not delay the deterministic four-company implementation or the 45-minute run gate.

## Step 6 — Add bias, freshness, and financial-consistency gates

### Deliverables

- Run a final source-freshness check immediately before calculations.
- Detect whether a newer company result, guidance update, or material filing supersedes the offline bundle.
- Make live-source failure explicit and retain the frozen corpus as a declared fallback.
- Add a challenge pass that records bullish evidence, bearish evidence, management-guidance bias, and the largest uncertainty for every metric.
- Validate implied margins, EPS/profit/share relationships, YTD plus remaining-quarter reconciliation, segment-to-enterprise relationships, and acquisition versus organic growth.
- Compare independent methods and require an explanation for material disagreement.
- Fail rather than fabricate a source, metric definition, or unsupported adjustment.

### Validation gate

- Tests catch stale, future-dated, unsupported, wrong-unit, and wrong-accounting-basis evidence.
- Tests catch intentionally inconsistent revenue/margin/profit and profit/tax/share/EPS fixtures.
- Every forecast has at least one counterargument and one named sensitivity.
- A simulated live-data outage produces a successful declared-offline fallback, not an apparently fresh run.
- A simulated material update invalidates and reruns the affected company.

```bash
npm test -- freshness consistency bias-gates
```

### Commit checkpoint

```text
feat: enforce freshness and financial consistency gates
```

## Step 7 — Generate and verify workbooks

### Deliverables

- Copy each supplied template into a staging directory.
- Write only the three numeric forecast cells on `Summary`.
- Preserve the sheet name, metric labels, units, fiscal-period header, cell styles, widths, merges, and explanatory text.
- Promote all four staged workbooks to `submission/` only after every workbook passes validation.
- Never publish a partial set after a failed run.

### Validation gate

- A semantic template-diff test proves that only `C7:C9` values changed.
- All four workbooks reopen successfully and contain finite numeric values.
- Percentage and Hays EPS workbook values use the required presentation units.
- The organiser's validator passes against fixture forecasts.

```bash
npm test -- workbooks
npm run check:forecasts
```

### Commit checkpoint

```text
feat: generate template-preserving forecast workbooks
```

Do not commit the generated forecast workbooks.

## Step 8 — Assemble the single final command and clear-run log

### Deliverables

- Implement `npm run forecast` as the only required final command.
- Process all four companies, sequentially or with bounded parallelism.
- Add timeouts, retries, structured errors, and cached model responses where permitted.
- Write a timestamped log containing commit hash, `asOf` time, configuration, model identifiers, source manifest and hashes, evidence decisions, calculations, validation results, runtime, and final file hashes.
- Ensure secrets and personal information are redacted.
- Exit non-zero and leave the previous valid submission untouched when any company fails.

### Validation gate

- A deterministic fixture run succeeds without network access.
- Simulated model timeout, malformed response, missing source, and single-company failure behave as documented.
- Two fixture runs produce identical workbook values and equivalent manifests.
- A full rehearsal produces all four files and finishes in less than 30 minutes, leaving at least 15 minutes of deadline margin.
- `npm run check:forecasts` passes immediately after the rehearsal.

```bash
npm test
npm run forecast -- --fixture --as-of 2026-08-16T17:15:00+01:00
npm run check:forecasts
```

### Commit checkpoint

```text
feat: orchestrate reproducible four-company forecast runs
```

## Step 9 — Complete architecture, entry metadata, and clean-clone rehearsal

### Deliverables

- Replace the placeholder architecture HTML with an accurate self-contained explanation of the implemented system, diagram, tests, trade-offs, rejected approaches, and known weaknesses.
- Keep the HTML under 2 MB with no external runtime assets or network requests.
- Run `npm run setup:entry` and complete private `entry.json` with the real repository, models, human input, final command, and team details.
- Document installation, configuration, final-run, recovery, and manual-upload instructions.
- Rehearse from a clean checkout or Git archive of the intended commit, not from uncommitted local state.

### Validation gate

- A technically minded reviewer can follow the architecture page and reproduce the command.
- The diagram and stated components match the actual code and logs.
- `entry.json` contains no secrets, is ignored by Git, and passes `npm run check:entry`.
- The architecture file is complete, self-contained, and under 2 MB.
- From a clean checkout supplied with the private `entry.json`: `npm ci`, tests, fixture run, and `npm run check:submission` all pass.
- `git status --short` shows no unexplained tracked changes.

```bash
npm ci
npm test
npm run check:entry
npm run check:submission
git status --short
```

### Commit checkpoint

```text
docs: complete reproducible architecture and runbook
```

Record this commit hash in `entry.json` only after the commit exists.

## Step 10 — Execute the final run and submit

### Before 17:15

- Freeze the architecture HTML and intended final commit.
- Confirm credentials, API limits, available disk space, system clock, and network fallback.
- Confirm `entry.json` references the intended repository, commit, and `npm run forecast` command.
- Keep a tested prior valid submission available until the new staged run passes.

### Final validation gate

From the declared commit:

```bash
set -o pipefail
npm run forecast 2>&1 | tee "logs/final-$(date +%Y%m%d-%H%M%S).log"
npm run check:submission
git rev-parse HEAD
```

Pass only when:

- One clear run processed all four companies.
- All 12 values have citations, calculations, assumptions, and validation results.
- The four exact workbooks exist and pass the organiser checks.
- The log identifies the actual commit and contains no secrets.
- `entry.json` identifies that same commit and command.
- The architecture still matches the system that produced the files.

If code changes after a failed run, commit the fix, update `entry.json`, and repeat the entire clear run from the new commit.

### Submission actions

- Upload each workbook manually to the matching OpenStocks Forecast Model after 17:30.
- Upload the private `entry.json` and `architecture/index.html` together through the hackathon form.
- Finish all uploads before 18:00 and retain confirmation plus the final clear-run log.

The final run does not require another code commit. Do not commit real forecasts publicly before the deadline.

## Minimum viable path if time becomes constrained

Do not skip temporal safety, evidence citations, units, workbook preservation, or the clear-run log. Reduce scope in this order:

1. Use deterministic term/event retrieval instead of a more sophisticated index.
2. Use the best backtested simple baseline instead of an unproven complex model.
3. Run companies sequentially instead of implementing concurrency.
4. Keep the architecture page visually simple while remaining accurate and self-contained.

The minimum acceptable system still needs one final command, all 12 numeric forecasts, traceable calculations, all four valid workbooks, and a reproducible log.
