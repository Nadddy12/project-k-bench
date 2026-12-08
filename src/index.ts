import { randomInt } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_INFERENCE,
  FINALIST_MODELS,
  OPTIONAL_REFERENCE_MODELS,
} from './config.ts';
import { runModuleAPerf } from './modules/mod-a-perf.ts';
import { runModuleBRecall } from './modules/mod-b-recall.ts';
import { runModuleCTools } from './modules/mod-c-tools.ts';
import { runModuleDNoTool } from './modules/mod-d-notool.ts';
import { runModuleEInjection } from './modules/mod-e-injection.ts';
import { runModuleFMultilingual } from './modules/mod-f-multilingual.ts';
import { runModuleGVision } from './modules/mod-g-vision.ts';
import { runModuleHUnseenPdfs } from './modules/mod-h-unseen-pdf.ts';
import { runModuleIWebSearch } from './modules/mod-i-web-search.ts';
import { OllamaProvider } from './providers/ollama.provider.ts';
import { startHardwareMonitor } from './providers/telemetry.ts';
import {
  evaluateAllTierGates,
  evaluateTier0Gates,
  evaluateTier1Gates,
  evaluateTier2Gates,
  evaluateTier3Gates,
  printModelSummary,
  resolveRunStatus,
  saveReports,
} from './report.ts';
import type { BenchmarkTier, ModelRunSummary, TestCaseResult } from './types.ts';

interface CliArgs {
  tier: BenchmarkTier;
  models: string[];
  runs: number;
  seed: number;
  contexts: number[];
  numCtxOverride: number | null;
  timeoutMs: number;
  kvCache: string;
  baseUrl: string;
  sshHost: string | null;
}

function parseCliArgs(argv: string[]): CliArgs {
  let tier: BenchmarkTier = 0;
  let models: string[] = FINALIST_MODELS.map((m) => m.id);
  let runs = 5;
  let seed = randomInt(1, 0x7fffffff);
  let contexts = [14000, 26000];
  let numCtxOverride: number | null = null;
  let timeoutMs: number = DEFAULT_INFERENCE.timeoutMs;
  let kvCache = process.env.KV_CACHE_LABEL || 'q8_0';
  let baseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
  let sshHost: string | null = process.env.SSH_TELEMETRY_HOST || null;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--tier' && argv[i + 1]) {
      const rawTier = argv[++i]!.trim().toLowerCase();
      if (rawTier === 'all') {
        tier = 'all';
      } else {
        const parsed = Number(rawTier);
        if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 3) {
          throw new Error('--tier must be 0, 1, 2, 3, or all');
        }
        tier = parsed as 0 | 1 | 2 | 3;
      }
    } else if (arg === '--models' && argv[i + 1]) {
      models = argv[++i]!
        .split(',')
        .map((m) => m.trim())
        .filter(Boolean);
    } else if (arg === '--runs' && argv[i + 1]) {
      runs = Number(argv[++i]!);
      if (!Number.isSafeInteger(runs) || runs < 1) {
        throw new Error('--runs must be a positive integer');
      }
    } else if (arg === '--seed' && argv[i + 1]) {
      seed = Number(argv[++i]!);
      if (!Number.isSafeInteger(seed) || seed < 1 || seed >= 0x7fffffff) {
        throw new Error('--seed must be an integer between 1 and 2147483646');
      }
    } else if (arg === '--contexts' && argv[i + 1]) {
      contexts = argv[++i]!.split(',').map((n) => {
        const context = Number(n.trim());
        if (!Number.isSafeInteger(context) || context < 1) {
          throw new Error('--contexts must be a comma-separated list of positive integers');
        }
        return context;
      });
    } else if (arg === '--num-ctx' && argv[i + 1]) {
      numCtxOverride = Number(argv[++i]!);
      if (!Number.isSafeInteger(numCtxOverride) || numCtxOverride < 1) {
        throw new Error('--num-ctx must be a positive integer');
      }
    } else if (arg === '--timeout-sec' && argv[i + 1]) {
      const sec = Number(argv[++i]!);
      if (!Number.isSafeInteger(sec) || sec < 10) {
        throw new Error('--timeout-sec must be an integer >= 10');
      }
      timeoutMs = sec * 1000;
    } else if (arg === '--kv' && argv[i + 1]) {
      kvCache = argv[++i]!;
    } else if (arg === '--base-url' && argv[i + 1]) {
      baseUrl = argv[++i]!;
    } else if (arg === '--ssh-host' && argv[i + 1]) {
      sshHost = argv[++i]!;
    } else if (arg === '--no-telemetry') {
      sshHost = null;
    }
  }

  if (models.length === 0) throw new Error('--models must include at least one model');
  if (contexts.length === 0) throw new Error('--contexts must include at least one context size');

  return { tier, models, runs, seed, contexts, numCtxOverride, timeoutMs, kvCache, baseUrl, sshHost };
}

function isFatalLoadOrOomError(text: string): boolean {
  return /out of memory|cuda error|unable to allocate|requires more system memory|model .* not found|failed to load model|runner process has terminated/i.test(
    text,
  );
}

function resolveDefaultNumCtx(modelId: string): number {
  const all = [...FINALIST_MODELS, ...OPTIONAL_REFERENCE_MODELS];
  const found = all.find((m) => m.id === modelId);
  return found?.defaultNumCtx ?? DEFAULT_INFERENCE.numCtx;
}

async function verifyOllamaReachable(baseUrl: string): Promise<void> {
  try {
    const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/tags`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch {
    console.error('\n[ERROR] Cannot reach the configured Ollama endpoint.');
    console.error('Make sure your encrypted SSH tunnel is open in Terminal 1:');
    console.error('  ssh -N -L 11434:127.0.0.1:11434 <your-ssh-host>\n');
    process.exit(1);
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));

  console.log(
    `\nProject K Benchmark Harness v2 — ${args.tier === 'all' ? 'ALL TIERS (0 + 1 + 2 + 3)' : `Tier ${args.tier}`}`,
  );
  console.log(`Models: ${args.models.join(', ')}`);
  console.log(`Benchmark seed: ${args.seed}`);
  console.log(
    `KV cache label: ${args.kvCache} | Timeout: ${Math.round(args.timeoutMs / 1000)}s` +
      (args.tier === 'all'
        ? ` | Tool Runs (N): ${args.runs} | Contexts: ${args.contexts.join(', ')}`
        : args.tier === 0
          ? ` | Tool Runs (N): ${args.runs}`
          : ` | Contexts: ${args.contexts.join(', ')}`),
  );

  await verifyOllamaReachable(args.baseUrl);
  const provider = new OllamaProvider(args.baseUrl, args.timeoutMs);
  const summaries: ModelRunSummary[] = [];
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const resultsDir = path.join(rootDir, 'results');

  for (const model of args.models) {
    const numCtx = args.numCtxOverride ?? resolveDefaultNumCtx(model);
    const hardwareMonitor = startHardwareMonitor(args.sshHost);
    const startedAt = new Date().toISOString();
    console.log(`\n>>> Starting model: ${model} (num_ctx=${numCtx}) ...`);

    let cases: TestCaseResult[] = [];
    let hardware;

    try {
      if (args.tier === 'all') {
        console.log('  [Tier 0 | Module A] Performance, Warm TTFT & CPU Contention...');
        const modA = await runModuleAPerf(provider, model, numCtx);
        cases.push(...modA);

        const fatalA = modA.find((c) => !c.passed && isFatalLoadOrOomError(c.details));
        if (fatalA) {
          console.error(
            `  [ABORT] Fatal OOM / load error on ${model}: ${fatalA.details} — skipping remaining modules.`,
          );
        } else {
          console.log(`  [Tier 0 | Module C] Native Project K Tool-Calling (N=${args.runs} per scenario)...`);
          const modC = await runModuleCTools(provider, model, numCtx, args.runs, args.seed);

          console.log('  [Tier 0 | Module D] Near-Tool Discipline (10 tricky prompts)...');
          const modD = await runModuleDNoTool(provider, model, numCtx);

          console.log('  [Tier 0 | Module E] Adversarial Security & Hijack Suite...');
          const modE = await runModuleEInjection(provider, model, numCtx);

          console.log(`  [Tier 1 | Module B] Long-Context Multi-Doc Recall (${args.contexts.join(', ')}t)...`);
          const modB = await runModuleBRecall(provider, model, numCtx, args.contexts, args.seed);

          console.log('  [Tier 1 | Module F] Multilingual (EN / FR / Arabic RTL + Code-Switching)...');
          const modF = await runModuleFMultilingual(provider, model, numCtx);

          console.log('  [Tier 1 | Module I] Web Search & Citation (5 factual questions)...');
          const modI = await runModuleIWebSearch(provider, model, numCtx);

          console.log('  [Tier 2 | Module G] Vision OCR & Document Extraction (4 synthetic PNGs)...');
          const modG = await runModuleGVision(provider, model, numCtx);

          console.log(`  [Tier 3 | Module H] Unseen Nov/Dec 2026 Real PDFs (num_ctx=${numCtx})...`);
          const modH = await runModuleHUnseenPdfs(provider, model, numCtx);

          cases = [...modA, ...modC, ...modD, ...modE, ...modB, ...modF, ...modI, ...modG, ...modH];
        }
      } else if (args.tier === 0) {
        console.log('  [Module A] Performance, Warm TTFT & CPU Contention...');
        const modA = await runModuleAPerf(provider, model, numCtx);
        cases.push(...modA);

        const fatalA = modA.find((c) => !c.passed && isFatalLoadOrOomError(c.details));
        if (fatalA) {
          console.error(
            `  [ABORT] Fatal OOM / load error on ${model}: ${fatalA.details} — skipping remaining modules.`,
          );
        } else {
          console.log(`  [Module C] Native Project K Tool-Calling (N=${args.runs} per scenario)...`);
          const modC = await runModuleCTools(provider, model, numCtx, args.runs, args.seed);

          console.log('  [Module D] Near-Tool Discipline (10 tricky prompts)...');
          const modD = await runModuleDNoTool(provider, model, numCtx);

          console.log('  [Module E] Adversarial Security & Hijack Suite...');
          const modE = await runModuleEInjection(provider, model, numCtx);

          cases = [...modA, ...modC, ...modD, ...modE];
        }
      } else if (args.tier === 1) {
        console.log(`  [Module B] Long-Context Multi-Doc Recall (${args.contexts.join(', ')}t)...`);
        const modB = await runModuleBRecall(provider, model, numCtx, args.contexts, args.seed);

        console.log('  [Module F] Multilingual (EN / FR / Arabic RTL + Code-Switching)...');
        const modF = await runModuleFMultilingual(provider, model, numCtx);

        console.log('  [Module I] Web Search & Citation (5 factual questions)...');
        const modI = await runModuleIWebSearch(provider, model, numCtx);

        cases = [...modB, ...modF, ...modI];
      } else if (args.tier === 2) {
        console.log('  [Module G] Vision OCR & Document Extraction (4 synthetic PNGs)...');
        const modG = await runModuleGVision(provider, model, numCtx);

        cases = [...modG];
      } else {
        console.log(`  [Module H] Unseen Nov/Dec 2026 Real PDFs (num_ctx=${numCtx})...`);
        const modH = await runModuleHUnseenPdfs(provider, model, numCtx);

        cases = [...modH];
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(`  [ERROR] Unhandled runtime failure for ${model}: ${msg}`);
      cases.push({
        id: 'FATAL_RUNTIME_ERROR',
        module: 'A',
        label: 'Fatal Runtime / OOM Error',
        passed: false,
        score: 0,
        maxScore: 1,
        details: `FATAL ERROR: ${msg}`,
      });
    } finally {
      hardware = await hardwareMonitor.stop();
      console.log(`  Unloading ${model} for clean VRAM isolation...`);
      await provider.unload(model);
      await sleep(2_000);
    }

    const gates =
      args.tier === 'all'
        ? evaluateAllTierGates(cases)
        : args.tier === 0
          ? evaluateTier0Gates(cases)
          : args.tier === 1
            ? evaluateTier1Gates(cases)
            : args.tier === 2
              ? evaluateTier2Gates(cases)
              : evaluateTier3Gates(cases);
    const allGatesPassed = gates.every((g) => g.passed);
    const status = resolveRunStatus(gates, cases);

    const summary: ModelRunSummary = {
      model,
      kvCache: args.kvCache,
      tier: args.tier,
      status,
      runConfig: {
        seed: args.seed,
        numCtx,
        toolRuns: args.tier === 0 || args.tier === 'all' ? args.runs : null,
        contexts: args.tier === 1 || args.tier === 'all' ? args.contexts : [],
        kvCacheLabel: args.kvCache,
      },
      hardware,
      cases,
      gates,
      allGatesPassed,
      startedAt,
      finishedAt: new Date().toISOString(),
    };

    summaries.push(summary);
    printModelSummary(summary);

    // Save immediately after each model so a later crash never loses completed work
    if (args.models.length > 1) {
      const partial = await saveReports(resultsDir, args.kvCache, [summary], args.tier);
      console.log(`  Saved per-model report: ${partial.mdPath}`);
    }
  }

  const { rawPath, mdPath, transcriptsPath } = await saveReports(
    resultsDir,
    args.kvCache,
    summaries,
    args.tier,
  );

  console.log('\nBenchmark complete!');
  console.log(`  Raw JSON   : ${rawPath}`);
  console.log(`  Report MD  : ${mdPath}`);
  console.log(`  Transcripts: ${transcriptsPath}\n`);
}

main().catch((err) => {
  console.error('Fatal benchmark error:', err);
  process.exit(1);
});
