# Agents vs Wall Street implementation plan

## Goal and definition of done

Build one reproducible command that, from the declared Git commit, researches all four companies, uses a bounded reusable company-analysis agent to produce a timestamped and cited forecast plan, calculates 12 forecasts, validates them, and writes these files:

```text
submission/HD-FY2026Q2.xlsx
submission/ADI-FY2026Q3.xlsx
submission/HAS-FY2026.xlsx
submission/DE-FY2026Q3.xlsx
```

The system is done only when a clean rehearsal finishes within the 45-minute final-run window, `npm run check:submission` passes, and the architecture page accurately describes the run. The accompanying demonstration must also replay at least one post-forecast event and show an auditable, financially consistent forecast revision or a justified no-change decision.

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
- Treat the LLM as a bounded analyst and planner, not as the calculator or source of record. Require schema-valid outputs, evidence IDs for every factual claim, tool and iteration limits, and an explicit finish, abstain, or deterministic-fallback outcome.
- Split real data by company and event before creating synthetic examples. Synthetic text may improve extraction and robustness, but LLM-invented financial outcomes must never be treated as historical labels or independent evidence.
- Preserve immutable forecast versions. A new event may create a new version, but it must never silently mutate the evidence, assumptions, calculations, or outputs of an earlier `asOf` run.

## Target architecture

```text
challenge/companies.json
          |
          v
document inventory -> event bundles -> normalized, cited evidence
                                             |
                                             v
                               bounded company-analysis agent
                         observe -> plan -> tool -> validate -> finish/abstain
                                             |
                                             v
                                    typed ForecastPlan
                                             |
historical labels -> leakage-safe backtests -> deterministic recipe engine
                                             |
                                             v
                      challenge/consistency checks -> ForecastVersion
                                             |
                    new Event -> impact/supersession -> ForecastRevision
                                             |
                            staged workbooks + timestamped log
```

### Agent contract and deterministic boundary

Implement one generic company-analysis agent and instantiate it with company configuration, target metric definitions, an `asOf` cutoff, and a retrieved evidence bundle. Do not create four unrelated prompt-only agents. Company-specific logic belongs in configuration or reusable forecast recipes unless a measured exception is documented.

The agent may call only bounded, typed tools such as `searchEvidence`, `getEventBundle`, `listForecastRecipes`, `evaluateRecipe`, `validateForecastPlan`, and `getForecastDependencies`. Its loop is:

1. Inspect the target metrics and available evidence.
2. Map company language onto a shared financial-driver ontology such as revenue, volume, price, mix, FX, acquisitions, margin, interest, tax, and diluted shares.
3. Select or configure a forecast recipe, identifying missing or conflicting inputs.
4. Request narrowly scoped additional evidence or deterministic recipe evaluation when needed.
5. Inspect validation results and revise the plan, finish, or abstain.

Set explicit maximum iterations, tool calls, wall time, and model tokens. The agent must emit a schema-valid `ForecastPlan` containing target metric, selected recipe, evidence IDs, input bindings, assumptions, requested calculations, sensitivities, missing inputs, conflicts, confidence, and decision trace. It must not supply an uncited input, execute arbitrary code, bypass an `asOf` cutoff, or make the final workbook value authoritative. The deterministic recipe engine performs all arithmetic; backtests and validation gates decide whether the proposed plan is accepted. A model timeout, malformed plan, exhausted budget, or unavailable model must produce an explicit abstention or use a predeclared deterministic company configuration.

Suggested repository layout:

```text
src/
  agents/             bounded analyst loop, tools, prompts and decision schemas
  config/             challenge and run configuration
  data/               inventory, event grouping and retrieval
  evidence/           extraction, normalization and schemas
  events/             event ingestion, relevance, supersession and revisions
  forecasting/        generic recipe engine, company configuration and baselines
  validation/         freshness, leakage, units and consistency checks
  workbooks/          template-preserving workbook writer
  run.mjs             final orchestration entry point
backtests/
  labels/             audited historical actuals with citations
  fixtures/           small deterministic test fixtures
synthetic/             generated training/robustness fixtures with provenance; Git-ignored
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

- Define schemas for `Document`, `Evidence`, `Assumption`, `Event`, `ForecastPlan`, `AgentDecision`, `Forecast`, `ForecastVersion`, `ForecastRevision`, `ValidationResult`, and `RunManifest`.
- Give every evidence item, assumption, event, plan, calculation, and forecast version a stable ID. Record dependency edges and explicit `supersedes` relationships so a later event can invalidate only affected inputs.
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
- Invalid agent plans, dangling evidence IDs, circular forecast dependencies, and revisions without a parent version fail schema validation.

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
- Define a shared metric and driver ontology so unfamiliar company terminology can map to reusable concepts without discarding the original wording.
- Normalize `USDm`, `GBPm`, dollars per share, pence per share, and percentage points.
- Classify each value as reported actual, management guidance, historical comparison, external indicator, or assumption.
- Preserve GAAP versus adjusted and quarterly versus annual distinctions.
- Store evidence in machine-readable JSON alongside a human-readable cited research report.
- Add conflict handling: retain conflicting candidates, prefer the authoritative source, and log the resolution.
- Require evidence for every forecast input; unsupported values fail closed.
- When an LLM is used, constrain it to the extraction schema and supplied source text. Persist the model identifier, prompt/template version, evidence span, output, retries, and validation outcome; never accept a citation that the deterministic source checker cannot resolve.

### Validation gate

- Golden fixtures reproduce audited values from the latest and prior-year releases.
- Percentage tests prove that `4.5` means 4.5 percentage points, not `0.045` or `450`.
- Hays EPS remains in pence and is never converted to pounds in the workbook value.
- GAAP Deere EPS cannot satisfy an adjusted-EPS request, and adjusted HD/ADI metrics cannot be filled by GAAP values.
- Conflicting or ambiguous candidates produce a visible validation result rather than silent selection.
- Every extracted value links to an existing source and publication date.
- Paraphrased, table-form, GAAP-versus-adjusted, wrong-period, segment-versus-company, and superseded-guidance fixtures map to the correct ontology entries or produce an explicit ambiguity.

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

## Step 4A — Add controlled synthetic extraction and robustness data

This step starts only after the real-data baseline and holdout split are frozen. Its purpose is to improve semantic extraction, method selection, and abstention behavior, not to manufacture forecasting alpha.

### Deliverables

- Split real examples by company and earnings event before generation; no source event may contribute variants to more than one split.
- Generate labeled paraphrases, disclosure-format variations, and adversarial distractors from structured training facts. Include wrong-period actuals, quarterly versus annual values, GAAP versus adjusted values, company versus segment figures, superseded guidance, percentage-point traps, missing inputs, and conflicting sources.
- Generate constrained counterfactual driver scenarios only from training data. Obtain numeric labels from audited seed facts or deterministic financial identities; never ask the LLM to invent the authoritative revenue, profit, margin, or EPS label.
- Attach `syntheticId`, parent real-example IDs, split, generator model, prompt version, random seed where supported, generation timestamp, and expected behavior to every example.
- Cap and weight synthetic variants so repeated versions of one real event cannot dominate training or evaluation.
- Add an ablation report comparing real-only with real-plus-synthetic behavior on untouched real companies and later real events. Retain a synthetic category only if it improves extraction, citation, method-selection, or abstention metrics without materially worsening real forecast error.

### Validation gate

- No validation or test document, label, event, or derived text is used to generate training data.
- Every synthetic numeric answer is traceable to a real seed value or deterministic calculation.
- Near-duplicate detection finds no synthetic/evaluation overlap.
- Synthetic examples are clearly marked and never counted as independent historical observations in forecast backtests.
- The ablation report includes extraction accuracy, citation accuracy, accounting-period/basis accuracy, unnecessary-update rate, abstention quality, forecast error, latency, and token cost.

```bash
npm test -- synthetic-data leakage deduplication
npm run synthetic:generate -- --fixture
npm run evaluate:augmentation
```

### Commit checkpoint

```text
feat: add provenance-safe synthetic robustness fixtures
```

## Step 5 — Implement the generic forecast-planning agent and forecasting models

### Deliverables

- Implement a typed library of transparent forecast recipes, starting from previous-year actual, seasonal trend, guidance midpoint, revenue/margin bridge, EPS bridge, H1-plus-H2 bridge, and segment-to-enterprise reconciliation. Recipes declare required inputs, optional inputs, formula version, output units, financial identities, and sensitivity directions.
- Implement the bounded company-analysis loop defined above. The agent maps cited evidence to recipe inputs and proposes a `ForecastPlan`; the deterministic engine calculates candidate results and returns validation feedback to the agent.
- Keep the following company configurations as initial applications of the shared ontology and recipes, not as four isolated implementations:

- **ADI:** management ranges for revenue and adjusted EPS; Q2 adjusted gross margin bridged by management's stated one-time benefit, mix, and utilization.
- **Hays:** H1 actuals plus H2/Q3/Q4 fee trends; operating-profit consensus and cost-saving bridge; EPS derived through pre-exceptional PBT, finance costs, tax, and weighted-average shares. Treat disposals and continuing operations explicitly.
- **HD:** prior Q2 seasonality plus current Q1/FY guidance; separate core comparable sales from GMS/SRS and other acquisition contributions; bridge adjusted EPS through sales, margin, interest, tax, and shares.
- **Deere:** prior Q3 and current Q2/YTD results; segment sales, price, currency, volume and production-cost bridge; exclude non-recurring Q2 tariff refunds unless evidence supports recurrence; reconcile enterprise earnings with annual net-income guidance.

Each accepted plan must emit a point estimate, reasonable interval, formula or calculation trace, assumptions, sensitivity drivers, cited evidence, agent decision trace, and deterministic validation results. More complex adjustments are adopted only when backtests improve on the simpler model. The generic deterministic baselines remain runnable without an LLM.

### Validation gate

- Each metric has at least one deterministic baseline and one fully traceable selected method.
- A held-out unfamiliar-company fixture maps new terminology to the shared ontology, selects a compatible recipe, and binds only cited evidence without adding company-specific code.
- Tool-call, iteration, token, and wall-time limits are enforced; malformed model output is retried only within policy and then abstains or uses the declared deterministic fallback.
- The selected method beats the previous-year baseline on aggregate backtest score; otherwise the simpler baseline remains selected.
- No forecast is outside management's range without a cited and quantified reason.
- Sensitivity tests move forecasts in financially correct directions.
- Repeated calculation runs with identical evidence produce identical numeric results.
- Replayed cached model decisions produce the same accepted plan and numbers; uncached stochastic model output may differ, but all accepted outputs satisfy the same schema and validation gates.
- All 12 challenge outputs are finite and use the exact configured units.

```bash
npm test -- agent-tools agent-plans forecasting sensitivities
npm run backtest -- --compare-models
```

### Commit checkpoint

```text
feat: add bounded forecast-planning agent and recipe engine
```

## Step 5A — Make the final run genuinely LLM-planned

This checkpoint changes the authoritative ordering of the runtime. It is complete only when the configured LLM produces each `ForecastPlan` before the deterministic engine calculates the corresponding forecast. Generating a plan from an already-calculated forecast does not pass this gate.

### Deliverables

- Introduce typed, data-driven `CompanySpec` and `TargetSpec` inputs containing the company identity, target metric, period, unit, accounting basis, workbook mapping and allowed recipe constraints. The planning agent receives these specifications, never a precomputed point estimate.
- Refactor orchestration to run `evidence -> LLM ForecastPlan -> plan validation -> deterministic recipe evaluation -> Forecast`. Split the current forecast builder so calculation consumes only accepted plans and cited bindings.
- Implement a provider-neutral LLM adapter behind the existing planner function. Configure the provider, model and credentials through environment variables; never serialize credentials, authorization headers or raw secrets into logs or cached responses.
- Give the LLM only compact target definitions, the time-safe event bundle, normalized evidence, recipe metadata and backtest recommendations. Do not send the full corpus when bounded tools can retrieve narrower context.
- Require structured `ForecastPlan` output. The LLM may select recipes, bind cited inputs, identify missing data and conflicts, state assumptions and sensitivities, or abstain. It may not execute arbitrary code or make its own numeric answer authoritative.
- Preserve deterministic policy authority. The recipe engine performs arithmetic, backtest policy limits unsupported complexity, and unit, basis, time, citation and financial-consistency gates decide whether a proposed plan is accepted.
- Add `--planner=llm` and `--require-llm-plans` CLI modes. Normal LLM mode may use the declared deterministic fallback after a recorded failure. Required mode must stop before workbook publication unless all 12 current plans were accepted from the configured LLM.
- Add an isolated synthetic unseen-company fixture with three cited targets and a generated workbook template. Keep it outside the four-company challenge configuration, but run it through the same OpenAI-shaped planner adapter, plan validation, deterministic recipes, forecast versioning and atomic workbook publication.
- Prefer one bounded planning request per company returning three independent plans, with per-metric validation and at most one narrow repair attempt. Use bounded concurrency, provider timeouts and an evidence/model/prompt keyed response cache to remain within the final-run window.
- Record the actual provider model ID, prompt version, response/cache hash, latency, token usage, tool calls, validation feedback and final agent decision for every target. Retain only the minimum model response needed for reproducibility and redact sensitive fields.
- Update the architecture and private entry so they distinguish the development harness, runtime LLM, deterministic calculator and fallback behavior accurately.

### Validation gate

- A call-order test proves that no recipe evaluation or point estimate exists before an accepted plan for that metric.
- A held-out unfamiliar-company fixture supplies only a `CompanySpec`, `TargetSpec` and cited evidence. Without company-specific source code or a precomputed forecast, the LLM selects a compatible recipe, binds the expected inputs and produces the deterministically expected number.
- Removing a required held-out-company input produces `ABSTAIN`; conflicting period, unit or accounting basis does not produce a numeric plan.
- Invented evidence IDs, evidence published after `asOf`, unsupported recipes, altered target identity and uncited input values fail plan validation.
- Malformed structured output receives at most one bounded repair attempt. Timeout, provider outage, rate limit and exhausted budgets produce an explicit decision and never a silent model substitution.
- In ordinary LLM mode, a tested provider failure may use the predeclared fallback and records `DETERMINISTIC_FALLBACK`. In `--require-llm-plans` mode, the same failure exits non-zero and leaves the previous valid four-workbook submission untouched.
- A recorded-response fixture replay is deterministic and produces equivalent accepted plans, recipe results and workbooks. Cache keys include model ID, prompt version, `asOf`, target configuration and evidence hashes.
- A live smoke test confirms the configured model can call the bounded tools and return one schema-valid cited plan without logging a secret.
- The isolated synthetic-company fixture succeeds both with a recorded Responses API payload in the normal test suite and with the real environment-configured model through `npm run fixture:synthetic-company:live`.
- The full required-mode rehearsal records exactly 12 `FINISH` decisions, 12 `ACCEPTED` plans, the actual configured LLM model ID and zero fallback or abstention decisions.
- All 12 accepted plans reproduce their final workbook values through the deterministic recipe engine, and the full four-company run finishes in under 30 minutes.

```bash
npm test -- llm-planner plan-first unseen-company required-llm
npm run forecast -- --planner=recorded --require-llm-plans --fixture --as-of=2026-08-16T17:15:00+01:00
npm run check:forecasts
```

### Commit checkpoint

```text
feat: make forecast plans authoritative before calculation
```

If this checkpoint cannot pass before the deadline, retain the validated deterministic pipeline and describe it honestly in the architecture and entry. Do not label a fallback-generated run as LLM-planned.

## Deferred optimization — context-rot robustness

After the deterministic forecasting pipeline and submission path are complete, add controlled robustness tests for any LLM-assisted interpretation. Hold the historical event and task fixed while varying context size, evidence position, ordering, and realistic financial distractors such as wrong-period actuals, GAAP versus adjusted values, superseded guidance, and segment-versus-company metrics. Compare focused, standard event-bundle, distractor-stress, and large-context conditions. Record extraction accuracy, citation accuracy, forecast error, abstentions, latency, and token cost by model version. This optimization must not delay the deterministic four-company implementation or the 45-minute run gate.

## Step 6 — Add event-driven revisions, bias, freshness, and financial-consistency gates

### Deliverables

- Run a final source-freshness check immediately before calculations.
- Detect whether a newer company result, guidance update, or material filing supersedes the offline bundle.
- Ingest every newly observed item as a typed `Event` with source authority, publication time, affected company and period, extracted claims, and provenance before it can influence a forecast.
- Have the agent classify event relevance and type, map claims to forecast dependencies, distinguish supplementation from supersession, and propose which inputs and metrics require reevaluation. Deterministic policy enforces authority, time, dependency, and calculation rules.
- Create an immutable `ForecastRevision` containing parent and child forecast-version IDs, trigger event, affected and unchanged inputs, superseded evidence, before/after values, calculation deltas, citations, confidence, and a change or no-change explanation.
- Recalculate only the affected dependency subgraph, then rerun company-level consistency checks. Do not change a forecast for irrelevant, insufficiently authoritative, after-cutoff, or unsupported events.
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
- An authoritative guidance-update fixture supersedes the older range, changes only dependent metrics, and produces financially correct before/after deltas.
- A temporary cost or margin event propagates through profit and EPS without changing unrelated inputs.
- An irrelevant news fixture produces a cited no-change decision; an ambiguous rumor produces an abstention or request for authoritative evidence rather than a numeric revision.
- Replaying the same initial forecast and event produces an equivalent revision, while an event published after `asOf` has no effect.

```bash
npm test -- events forecast-revisions freshness consistency bias-gates
npm run replay:event -- --fixture guidance-update
```

### Commit checkpoint

```text
feat: add auditable event-driven forecast revisions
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
- Keep `npm run replay:event` as a demonstration and test command; `npm run forecast` remains the only command required for the competition submission.
- Write a timestamped log containing commit hash, `asOf` time, configuration, model identifiers, prompt versions, source manifest and hashes, agent tool calls and decisions, evidence decisions, forecast plans, calculations, event revisions, validation results, runtime, and final file hashes.
- Ensure secrets and personal information are redacted.
- Exit non-zero and leave the previous valid submission untouched when any company fails.

### Validation gate

- A deterministic fixture run succeeds without network access.
- Simulated model timeout, malformed response, missing source, and single-company failure behave as documented.
- Two fixture runs produce identical workbook values and equivalent manifests.
- A recorded two-stage replay produces `F0` from the original `asOf`, ingests a later fixture event, and produces `F1` with a machine-readable and human-readable change report.
- A full rehearsal produces all four files and finishes in less than 30 minutes, leaving at least 15 minutes of deadline margin.
- `npm run check:forecasts` passes immediately after the rehearsal.

```bash
npm test
npm run forecast:llm -- --as-of=2026-08-16T17:15:00+01:00
npm run check:llm-run
npm run replay:event -- --fixture guidance-update
npm run check:forecasts
```

### Commit checkpoint

```text
feat: orchestrate reproducible four-company forecast runs
```

## Step 9 — Complete architecture, entry metadata, and clean-clone rehearsal

### Deliverables

- Replace the placeholder architecture HTML with an accurate self-contained explanation of the implemented system, diagram, tests, trade-offs, rejected approaches, and known weaknesses.
- Show the agent loop, permitted tools, deterministic boundary, fallback behavior, synthetic-data provenance, and event-to-forecast dependency graph. Include one compact `F0` to event to `F1` example with citations and calculation deltas.
- Keep the HTML under 2 MB with no external runtime assets or network requests.
- Run `npm run setup:entry` and complete private `entry.json` with the real repository, models, human input, final command, and team details.
- Document installation, configuration, final-run, recovery, and manual-upload instructions.
- Rehearse from a clean checkout or Git archive of the intended commit, not from uncommitted local state.

### Validation gate

- A technically minded reviewer can follow the architecture page and reproduce the command.
- The diagram and stated components match the actual code and logs.
- A reviewer can distinguish LLM interpretation and planning from deterministic arithmetic, validation, versioning, and workbook publication.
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
- Confirm `entry.json` references the intended repository, commit, exact configured model, and required LLM forecast command.
- Keep a tested prior valid submission available until the new staged run passes.

### Final validation gate

From the declared commit:

```bash
set -o pipefail
npm run forecast:llm -- --as-of=2026-08-16T17:15:00+01:00 2>&1 | tee "logs/final-$(date +%Y%m%d-%H%M%S).log"
npm run check:llm-run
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

Do not skip temporal safety, evidence citations, units, deterministic calculations, workbook preservation, or the clear-run log. Reduce scope in this order:

1. Skip synthetic fine-tuning and keep only a small committed set of provenance-safe adversarial fixtures.
2. Use deterministic term/event retrieval instead of a more sophisticated index.
3. Restrict the agent to selecting and binding inputs for the existing recipe library; use the predeclared deterministic plan if the model fails.
4. Use the best backtested simple baseline instead of an unproven complex model.
5. Demonstrate one authoritative guidance-update replay plus one irrelevant-event no-change case instead of a broad live event feed.
6. Run companies sequentially instead of implementing concurrency.
7. Keep the architecture page visually simple while remaining accurate and self-contained.

The minimum acceptable system still needs one final command, all 12 numeric forecasts, traceable calculations, all four valid workbooks, a reproducible log, and one auditable event-driven forecast revision demonstration. Synthetic augmentation is optional unless its real holdout ablation passes.
