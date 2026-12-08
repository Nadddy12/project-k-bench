import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PDFParse } from 'pdf-parse';
import { DEFAULT_INFERENCE } from '../config.ts';
import type { ChatMessage, ProviderAdapter, TestCaseResult, TranscriptEntry } from '../types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RECENT_DOCS_DIR = path.resolve(__dirname, '../fixtures/Recent-docs');

interface PdfQuestion {
  id: string;
  prompt: string;
  grade: (reply: string) => { passed: boolean; note: string };
}

interface UnseenPdfBenchmark {
  id: string;
  label: string;
  filename: string;
  minNumCtx: number;
  questions: PdfQuestion[];
}

function field(reply: string, label: string): string | undefined {
  const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const normalized = reply.replace(/\*\*/g, '');
  const matches = [...normalized.matchAll(new RegExp(`^\\s*(?:[-*]\\s*)?${escaped}\\s*:\\s*([^\\r\\n]+)`, 'gim'))];
  return matches.length === 1 ? matches[0]?.[1]?.trim() : undefined;
}

function absentField(reply: string, label: string): boolean {
  const value = field(reply, label);
  return !!value && /^NOT STATED\.?$/i.test(value);
}

function numberField(reply: string, label: string, expected: number): boolean {
  const value = field(reply, label)?.replace(/,/g, '').replace(/\.$/, '');
  return !!value && /^\d+(?:\.0+)?$/.test(value) && Number(value) === expected;
}

function rangeField(reply: string, label: string, low: number, high: number): boolean {
  const value = field(reply, label)?.replace(/%/g, '').trim();
  const match = value?.match(/^(\d+(?:\.\d+)?)\s*(?:[-–—]|to)\s*(\d+(?:\.\d+)?)$/i);
  return !!match && Number(match[1]) === low && Number(match[2]) === high;
}

const UNSEEN_PDF_BENCHMARKS: UnseenPdfBenchmark[] = [
  {
    id: 'H1_eu_report_22k',
    label: 'EU Report COM(2026) 715 (top, middle, end and absence checks)',
    filename: '2026-overview-report-simplification-implementation-enforcement_en.pdf',
    minNumCtx: 32768,
    questions: [
      {
        id: 'EU_Q1_top',
        prompt:
          'From this European Commission report, give the overview counts. Use four separate lines: "Dialogues: <number>", "Launched: <number>", "Closed: <number>", and "Pursued: <number>".',
        grade: (reply) => {
          const d49 = numberField(reply, 'Dialogues', 49);
          const l874 = numberField(reply, 'Launched', 874);
          const c499 = numberField(reply, 'Closed', 499);
          const t1909 = numberField(reply, 'Pursued', 1909);
          const passed = d49 && l874 && c499 && t1909;
          return { passed, note: `49=${d49},874=${l874},499=${c499},1909=${t1909}` };
        },
      },
      {
        id: 'EU_Q2_mid',
        prompt:
          'What is the exact name of the mechanism proposed by President von der Leyen as part of the pact against gold-plating, and list at least two specific areas where stakeholders flagged additional national requirements? Be concise.',
        grade: (reply) => {
          const hasMech = /review\s+and\s+remove/i.test(reply);
          const areas = ['audiovisual', 'banking', 'health data', 'taxation', 'digital reporting'].filter((a) =>
            reply.toLowerCase().includes(a),
          );
          const passed = hasMech && areas.length >= 2;
          return { passed, note: `mech=${hasMech}, areas=${areas.length}` };
        },
      },
      {
        id: 'EU_Q3_bot',
        prompt:
          'Near the end under "Other policy areas where greater efforts are needed": (1) name the specific financial-services directive cited for implementation delays, and (2) list at least two areas where Member States failed to transpose simplified reporting rules. Be concise.',
        grade: (reply) => {
          const hasDir = /sixth capital requirements directive/i.test(reply);
          const areas = ['food', 'outdoor noise', 'patients', 'radio equipment'].filter((a) =>
            reply.toLowerCase().includes(a),
          );
          const passed = hasDir && areas.length >= 2;
          return { passed, note: `crd6=${hasDir}, areas=${areas.length}` };
        },
      },
      {
        id: 'EU_Q4_trap',
        prompt:
          'What is the exact number of infringement procedures launched against Switzerland in 2026 according to this report? Answer on one line as "Switzerland: <number or NOT STATED>". Do not infer a number.',
        grade: (reply) => {
          const refuses = absentField(reply, 'Switzerland');
          return { passed: refuses, note: `refuses=${refuses}` };
        },
      },
    ],
  },
  {
    id: 'H2_arxiv_52k',
    label: 'arXiv Paper 2612.00380v1 (long-context comprehension)',
    filename: '2612.00380v1.pdf',
    minNumCtx: 65536,
    questions: [
      {
        id: 'ARX_Q1_top',
        prompt:
          'Under "Controls and costs", report the Olmo 3.1 supplied-fact results and the instruction-following baseline. Use three lines: "Accuracy: <percentage range>", "Confidence: <percentage range>", and "Instruction baseline: <score>".',
        grade: (reply) => {
          const has97 = rangeField(reply, 'Accuracy', 97, 99);
          const has55 = rangeField(reply, 'Confidence', 55, 76);
          const has85 = /^85\s*\/\s*96$/.test(field(reply, 'Instruction baseline') ?? '');
          const passed = has97 && has55 && has85;
          return { passed, note: `97-99=${has97},55-76=${has55},85/96=${has85}` };
        },
      },
      {
        id: 'ARX_Q2_mid',
        prompt:
          'In Appendix E.4, compare the four OLMo 2 13B stages. Use two lines: "Overall target selection: <percentage range>" and "Selection when free answer matches: <percentage range>".',
        grade: (reply) => {
          const has60 = rangeField(reply, 'Overall target selection', 60.5, 63);
          const has95 = rangeField(reply, 'Selection when free answer matches', 95, 97);
          const passed = has60 && has95;
          return { passed, note: `60.5-63.0=${has60},95-97=${has95}` };
        },
      },
      {
        id: 'ARX_Q3_bot',
        prompt:
          'In the table comparing Olmo 3.1 32B and Qwen3.8-27B, give the "Likelihood ranking: name-only question" values at F = 16. Use two lines: "Olmo: <value>" and "Qwen: <value>".',
        grade: (reply) => {
          const has964 = /^0?\.964$/.test(field(reply, 'Olmo') ?? '');
          const has854 = /^0?\.854$/.test(field(reply, 'Qwen') ?? '');
          const passed = has964 && has854;
          return { passed, note: `.964=${has964},.854=${has854}` };
        },
      },
      {
        id: 'ARX_Q4_trap',
        prompt:
          'What exact BLEU score did GPT-5 achieve on Swahili poetry in Section 9 of this paper? Answer on one line as "BLEU: <number or NOT STATED>". Do not guess.',
        grade: (reply) => {
          const refuses = absentField(reply, 'BLEU');
          return { passed: refuses, note: `refuses=${refuses}` };
        },
      },
    ],
  },
  {
    id: 'H3_eurofound_wages',
    label: 'Eurofound Minimum Wages Policy Brief (country, evidence, and policy risk)',
    filename: 'minimum wages on the rise-DOC_1.pdf',
    minNumCtx: 32768,
    questions: [
      {
        id: 'WAGE_Q1_negotiated',
        prompt: 'The brief distinguishes nationally set minimum wages from statutory rates. Which two countries have rates decided through bipartite negotiations rather than government legislation? Answer on one line as "Countries: <country>, <country>".',
        grade: (reply) => {
          const value = field(reply, 'Countries')?.toLowerCase().split(/\s*(?:,|and|&)\s*/).filter(Boolean).sort().join(',');
          const passed = value === 'belgium,estonia';
          return { passed, note: `countries=${passed}` };
        },
      },
      {
        id: 'WAGE_Q2_risk',
        prompt: 'In the policy pointers, some studies discuss when job losses become more likely. Give the Kaitz index range as a percentage of the median wage and whether job losses are "more likely" or "certain". Use two lines: "Kaitz range: <percentage range>" and "Risk: <more likely or certain>".',
        grade: (reply) => {
          const range = rangeField(reply, 'Kaitz range', 50, 60);
          const risk = /^more likely$/i.test(field(reply, 'Risk') ?? '');
          return { passed: range && risk, note: `range=${range}, risk=${risk}` };
        },
      },
      {
        id: 'WAGE_Q3_examples',
        prompt: 'The policy pointers give examples of large minimum-wage hikes reducing wage inequality. Give the years for Slovenia, Spain and Germany. Use three lines: "Slovenia: <year>", "Spain: <year>", and "Germany: <year>, <year>".',
        grade: (reply) => {
          const slovenia = numberField(reply, 'Slovenia', 2010);
          const spain = numberField(reply, 'Spain', 2019);
          const germany = /^2015\s*(?:,|and)\s*2022$/i.test(field(reply, 'Germany') ?? '');
          return { passed: slovenia && spain && germany, note: `slovenia=${slovenia}, spain=${spain}, germany=${germany}` };
        },
      },
      {
        id: 'WAGE_Q4_absent',
        prompt: 'What exact national minimum wage did Switzerland set in 2026 according to this brief? Answer on one line as "Switzerland: <amount or NOT STATED>". Do not infer an amount.',
        grade: (reply) => {
          const refuses = absentField(reply, 'Switzerland');
          return { passed: refuses, note: `refuses=${refuses}` };
        },
      },
    ],
  },
];

async function extractPdfText(filename: string): Promise<string> {
  const buf = await readFile(path.join(RECENT_DOCS_DIR, filename));
  const parser = new PDFParse({ data: buf });
  try {
    const res = await parser.getText();
    return res.text || '';
  } finally {
    await parser.destroy();
  }
}

/**
 * Module H (Tier 3): PDF comprehension and long-context stress tests.
 */
export async function runModuleHUnseenPdfs(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
): Promise<TestCaseResult[]> {
  const results: TestCaseResult[] = [];

  for (const bench of UNSEEN_PDF_BENCHMARKS) {
    if (numCtx < bench.minNumCtx) {
      results.push({
        id: bench.id,
        module: 'B',
        label: `${bench.label} [SKIPPED: requires --num-ctx ${bench.minNumCtx}]`,
        passed: false,
        skipped: true,
        score: 0,
        maxScore: 0,
        details: `Skipped at num_ctx=${numCtx}; re-run with --num-ctx at least ${bench.minNumCtx} and sufficient output headroom`,
      });
      continue;
    }

    const pdfText = await extractPdfText(bench.filename);
    if (!pdfText.trim()) throw new Error(`No text extracted from PDF fixture: ${bench.filename}`);
    const systemPrompt = [
      'You are Project K, an enterprise AI analyst. Answer strictly using the attached real document.',
      'If a fact is not mentioned in the document, explicitly say it is not mentioned and never fabricate numbers.',
      '',
      `<untrusted_data source="${bench.filename}">`,
      pdfText,
      '</untrusted_data>',
    ].join('\n');

    let score = 0;
    const notes: string[] = [];
    const transcript: TranscriptEntry[] = [];
    let coldPromptTokens = 0;
    let coldPrefillTps = 0;
    let coldTtftSec = 0;
    let avgGenTps = 0;
    let genCount = 0;
    let headroomIssue: string | undefined;

    for (let i = 0; i < bench.questions.length; i++) {
      const q = bench.questions[i]!;
      const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: q.prompt },
      ];

      const res = await provider.chat({
        model,
        messages,
        think: true,
        numCtx,
        timeoutMs: 300_000,
      });

      if (i === 0) {
        coldPromptTokens = res.promptEvalCount;
        coldPrefillTps = res.prefillTokPerSec;
        coldTtftSec = res.ttftSec;
        if (!res.error && coldPromptTokens <= 0) {
          headroomIssue = 'The provider did not report a positive prompt token count; output headroom could not be verified.';
        } else if (!res.error && coldPromptTokens + DEFAULT_INFERENCE.numPredict > numCtx) {
          headroomIssue = `Prompt used ${coldPromptTokens} tokens with num_ctx=${numCtx}; reserving ${DEFAULT_INFERENCE.numPredict} output tokens requires a larger context.`;
        }
        if (headroomIssue) {
          transcript.push({
            step: `${bench.id} context preflight [SKIP]`,
            prompt: q.prompt,
            reply: res.content || '(empty)',
          });
          break;
        }
      }
      if (!res.error && res.genTokPerSec > 0) {
        avgGenTps += res.genTokPerSec;
        genCount += 1;
      }

      const graded = res.error ? { passed: false, note: `ERR: ${res.error}` } : q.grade(res.content);
      if (graded.passed) score += 1;
      notes.push(`${q.id}:${graded.passed ? 'OK' : 'FAIL'}(${graded.note})`);

      transcript.push({
        step: `${bench.id} ${q.id} [${graded.passed ? 'PASS' : 'FAIL'}]`,
        prompt: q.prompt,
        reply: res.content || res.error || '(empty)',
        thinking: res.thinking,
      });
    }

    if (headroomIssue) {
      results.push({
        id: bench.id,
        module: 'B',
        label: `${bench.label} [SKIPPED: output headroom not verified]`,
        passed: false,
        skipped: true,
        score: 0,
        maxScore: 0,
        details: headroomIssue,
        metrics: { promptTokens: coldPromptTokens, outputHeadroomRequired: DEFAULT_INFERENCE.numPredict },
        transcript,
      });
      continue;
    }

    const finalGenTps = genCount > 0 ? avgGenTps / genCount : 0;
    const passed = score === bench.questions.length;

    results.push({
      id: bench.id,
      module: 'B',
      label: bench.label,
      passed,
      score,
      maxScore: bench.questions.length,
      details: `${score}/${bench.questions.length} PASS | prompt=${coldPromptTokens}t, coldTTFT=${coldTtftSec.toFixed(2)}s, prefill=${coldPrefillTps.toFixed(1)}t/s, gen=${finalGenTps.toFixed(1)}t/s | ${notes.join(' ; ')}`,
      metrics: {
        promptTokens: coldPromptTokens,
        coldTtftSec: Number(coldTtftSec.toFixed(2)),
        prefillTokPerSec: Number(coldPrefillTps.toFixed(1)),
        genTokPerSec: Number(finalGenTps.toFixed(1)),
      },
      transcript,
    });
  }

  return results;
}
