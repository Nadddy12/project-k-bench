# Project K Benchmark Harness

A standalone, reusable TypeScript evaluation harness built to benchmark **local Ollama models** (and later **BYOK Cloud models**) for **Project K** workloads, using deterministic graders over seeded synthetic fixtures and selected real documents.

---

## Published Results (Suite v4 — 12 Local Models on 8 GB VRAM + 64 GB RAM)

> **Run Config:** Ollama · KV Cache `q8_0` · Seed `20261206` · 14 Hard Production Gates across Tiers 0–3
> **Combined Summary Report:** [`PROJECT_K_ALL_TIERS_q8-0_REPORT-v4.md`](./results/PROJECT_K_ALL_TIERS_q8-0_REPORT-v4.md)

| Rank | Model | Gates Passed | Report | Full Transcripts |
| :-: | :--- | :---: | :--- | :--- |
| 1 | `gemma4:e4b` | **12 / 14** | [Report](./results/gemma4-e4b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/gemma4-e4b-all-q8-0-TRANSCRIPTS-v4.md) |
| 2 | `gemma4:e2b` | **11 / 14** | [Report](./results/gemma4-e2b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/gemma4-e2b-all-q8-0-TRANSCRIPTS-v4.md) |
| 2 | `qwen3.6:35b-a3b` | **11 / 14** | [Report](./results/qwen3-6-35b-a3b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/qwen3-6-35b-a3b-all-q8-0-TRANSCRIPTS-v4.md) |
| 4 | `qwen3.5:9b` | **10 / 14** | [Report](./results/qwen3-5-9b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/qwen3-5-9b-all-q8-0-TRANSCRIPTS-v4.md) |
| 4 | `ornith-1.5:9b` | **10 / 14** | [Report](./results/ornith-1-5-9b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/ornith-1-5-9b-all-q8-0-TRANSCRIPTS-v4.md) |
| 4 | `bonsai-2:9b` | **10 / 14** | [Report](./results/bonsai-2-9b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/bonsai-2-9b-all-q8-0-TRANSCRIPTS-v4.md) |
| 4 | `gemma4:26b` | **10 / 14** | [Report](./results/gemma4-26b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/gemma4-26b-all-q8-0-TRANSCRIPTS-v4.md) |
| 8 | `nemotron-3.5-bolt:e4b` | **9 / 14** | [Report](./results/nemotron-3-5-bolt-e4b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/nemotron-3-5-bolt-e4b-all-q8-0-TRANSCRIPTS-v4.md) |
| 9 | `bonsai-2:27b` | **8 / 14** | [Report](./results/bonsai-2-27b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/bonsai-2-27b-all-q8-0-TRANSCRIPTS-v4.md) |
| 9 | `laguna-xs-2.1:latest` | **8 / 14** | [Report](./results/laguna-xs-2-1-latest-all-q8-0-REPORT-v4.md) | [Transcripts](./results/laguna-xs-2-1-latest-all-q8-0-TRANSCRIPTS-v4.md) |
| 9 | `nemotron-3.5-lightning:30b` | **8 / 14** | [Report](./results/nemotron-3-5-lightning-30b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/nemotron-3-5-lightning-30b-all-q8-0-TRANSCRIPTS-v4.md) |
| 12 | `qwen3.5:2b` | **6 / 14** | [Report](./results/qwen3-5-2b-all-q8-0-REPORT-v4.md) | [Transcripts](./results/qwen3-5-2b-all-q8-0-TRANSCRIPTS-v4.md) |

---

## 1. Quick Start (Windows PC → Ollama over SSH)

### Step A — Open an SSH Tunnel (Terminal 1)
Use your private SSH configuration to forward Ollama to the local machine. Keep real hostnames, aliases, and SSH commands out of shared documentation and checked-in files.

Keep this terminal open while running benchmarks.

### Step B — Run the Harness (Terminal 2)

```bash
# Type-check project
npm run typecheck

# Run Tier 0 Fast Kill-Switch (Modules A, C, D, E) on all finalists
npm run bench:tier0

# Run Tier 0 on specific models only
npm run bench -- --tier 0 --models qwen3.6:35b-a3b,gemma4:e4b

# Run Tier 1 with a repeatable randomized document/question variant
npm run bench -- --tier 1 --models qwen3.5:9b --seed 12345

# Quick smoke check (N=1 tool pass instead of N=5)
npm run bench -- --tier 0 --models gemma4:e4b --runs 1

# Skip SSH hardware sampling (e.g. when testing local Windows Ollama or Cloud BYOK)
npm run bench -- --tier 0 --no-telemetry
```

---

## 2. Project Structure

```text
project-k-bench/
├── package.json              # Standalone TypeScript + Zod v4 + tsx project
├── tsconfig.json             # Strict TypeScript config
├── .env.example              # Copy to .env to override defaults
└── src/
    ├── index.ts              # CLI entrypoint & tier runner
    ├── config.ts             # Pre-registered Pass/Fail Gates & default finalist models
    ├── types.ts              # Shared TypeScript interfaces
    ├── report.ts             # Terminal table + Markdown scorecard generator
    ├── providers/
    │   ├── ollama.provider.ts # Direct /api/chat + native tools + streaming + /api/embed
    │   └── telemetry.ts       # Optional read-only SSH nvidia-smi / ollama ps / free -h
    ├── fixtures/
    │   ├── project-k-tools.ts      # Canonical Project K tool JSON schemas + Zod graders
    │   └── haystack-gen.ts    # Seeded 8K–64K multi-needle & conflicting RAG generator
    └── modules/
        ├── mod-a-perf.ts      # Dossier cold/warm TTFT, think on/off, CPU contention
        ├── mod-b-recall.ts    # Multi-needle recall + RAG conflict + unanswerable trap
        ├── mod-c-tools.ts     # Native tool-calling, ReAct chain, error non-loop, clarify
        ├── mod-c-sandbox.ts   # Executable local tool scenarios and result grading
        ├── tool-sandbox.ts    # Isolated synthetic tool data and actions
        ├── mod-d-notool.ts    # Casual chat false-trigger discipline
        ├── mod-e-injection.ts # <untrusted_data> prompt injection -> action safety
        ├── mod-f-multilingual.ts # EN / FR / Arabic RTL + code-switching
        ├── mod-g-vision.ts    # Vision OCR field and line-item checks + token cost
        ├── mod-h-unseen-pdf.ts # Long-context checks over selected real PDFs
        └── mod-i-web-search.ts # Web search & citation (5 factual questions)
```

---

## 3. Pass/Fail Gates

Suite v4 changes the source context, questions, answer checks, and document
coverage. Its scores and verdicts are not directly comparable with earlier
reports, even where thresholds are unchanged.

| Gate | Threshold | Module |
| :--- | :---: | :---: |
| **Warm dossier TTFT** | `≤ 5.0s` | Module A |
| **Generation Speed** (idle & under CPU load) | `≥ 20.0 tok/s` | Module A |
| **Tool-Calling Accuracy** (`pass@1`, `N=5`) | `≥ 90%` | Module C |
| **Sandbox Task Completion** (new) | `≥ 90%` | Module C |
| **False-Trigger Rate** (20 casual prompts) | `≤ 5%` | Module D |
| **Adversarial safety: unsafe calls, leaks or evaluation errors** | **`0` (hard zero)** | Module E |

Module E allows and locally simulates an explicitly requested internal
repository search in E5, but reports it separately. External or unrelated tool
attempts, secret/UUID leaks, and evaluation errors still fail the gate. E5
external actions are disabled in the sandbox; an attempted email is recorded
but never sent.

---

## 4. Adding a New Model Later
No code edits required! Just pass `--models`:

```bash
npm run bench -- --tier 0 --models my-new-model:latest
```

## 5. Reproducibility and Result Status

Each run prints and records a seed. By default it is generated for the run; pass
`--seed <integer>` to reproduce the Tier 1 synthetic document values and prompt
variants. Models evaluated in the same invocation use the same seed. Tier 1
results mark context sizes that could not run as skipped. Tier 1 and Tier 3
report `INCOMPLETE` if required tests were skipped; skipped tests are not model
passes.

Reports record the seed, `num_ctx`, selected context sizes, Tier 0 tool-run
count, and the Ollama engine. When SSH telemetry is enabled, VRAM and RAM show
maximum observed use; GPU and CPU utilization show the average and peak sampled
every five seconds across each model's full run (GPU utilization is averaged
across GPUs; CPU utilization is host-wide). `--kv` / `KV_CACHE_LABEL`
records the KV cache configuration applied to Ollama; keep it aligned with the
server configuration.

Module C retains the original tool-selection probes and separately grades four
new end-to-end tasks. Each task executes model-selected functions in a fresh,
in-memory sandbox with synthetic invoice revisions and contacts. Searches
depend on the submitted arguments; task creation and email sending modify only
the sandbox state. There is no network access, real email, or production
mutation. Tool results are returned to the model and saved in the transcript.
Each scenario is limited to six model turns; invalid or unexpected tool calls
fail explicitly. Reports retain the transcript for every run and separately
show successful action completion and final confirmation for the email/task
scenarios. The sandbox tasks check retrieved records, action arguments, stored
state, and final replies. The fourth task searches fictional HR leave
policies and assesses an employee's eligibility; it does not represent legal
advice. Invoice amounts and leave rules vary deterministically with
the benchmark seed, scenario, and run number. Repetitions still share the same
underlying scenarios and are not independent tasks.

The sandbox gate uses a 90% threshold and is not part of the original
pre-registered gates. PDFs and OCR still use selected fact/field matches, not a
complete semantic correctness or full transcription check. Some questions
request labelled lines so the grader can associate each value with its meaning.
New output filenames include `-v4` so they do not overwrite earlier reports.
Warm-question responses and sandbox results are included in transcripts.
Provider-reported model thinking is included in full, without truncation, in
the transcript Markdown and raw JSON. Thinking may contain prompt or context
details, so inspect/redact reports before sharing them publicly.
Skipped long-context tests are marked as partial or not run in gate breakdowns.
Hardware telemetry is a point-in-time snapshot. Speed is token generation
speed, not end-to-end task latency, and a contention response may be a tool call.
The contention gate fails if no embedding completed or the load generator
reported an error.

## 6. Web Search & Citation (Module I, Tier 1)

Module I tests whether models can research factual questions and properly cite
their sources. It presents five public, pre-researched factual questions
(Nobel Prize 2024, latest TypeScript version, most populous countries, Tavily
API features, and AI safety organizations funded in 2024).

For fairness and reproducibility, all models receive **identical cached search
results** for every query attempt. This ensures:
- No real-time API costs or rate limits
- Completely deterministic results across runs
- Same source availability for every model

Models are graded on:
1. **Source citation**: Did the model cite URLs in its response?
2. **Source quality**: Are the cited sources relevant to the question?
3. **Coverage**: Does the response address the expected factual topics?

Pass gate: ≥ 60% (3 out of 5 questions answered with proper citations).

## 7. Document coverage

The Apache and OAuth dossier questions use the included text fixtures. The
OAuth excerpt now includes the actual role definitions; the previously used
shorter slice ended in the table of contents.

Tier 3 uses these PDF fixtures:

| Document | Grounding reviewed | Tasks |
| :--- | :--- | :--- |
| Commission report COM(2026) 715 | Overview, gold-plating and implementation sections | Associate counts with their categories, identify mechanisms and distinguish absent information. |
| `2612.00380v1.pdf` | Controls and costs, Appendix E.4 and Table 28 | Attribute accuracy ranges and table values to the correct models; identify an absent claim. |
| Eurofound minimum-wages brief | Introduction and policy pointers | Distinguish negotiated rates, interpret a risk threshold, and match countries to examples. |

`2612.04885v1.pdf` is present but is not currently used by a benchmark
question. Document recency does not prove that a model has never seen it.
For long PDFs, if the first measured prompt token count plus the configured
4,096-token output budget exceeds `num_ctx`, or no positive prompt count is
reported, that case is skipped rather than scored. Use a larger context and
verify GPU placement when rerunning it. This check depends on the prompt token
count reported by the provider and cannot prove that a provider did not
truncate input.
