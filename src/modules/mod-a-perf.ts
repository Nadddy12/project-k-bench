import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PASS_FAIL_GATES } from '../config.ts';
import { buildProjectKSystemPrompt, PROJECT_K_TOOL_DEFINITIONS } from '../fixtures/project-k-tools.ts';
import type { ChatMessage, ProviderAdapter, TestCaseResult, TranscriptEntry } from '../types.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REAL_DOCS_DIR = path.resolve(__dirname, '../fixtures/real-docs');

async function loadRealDoc(filename: string, maxChars: number): Promise<string> {
  const raw = await readFile(path.join(REAL_DOCS_DIR, filename), 'utf8');
  return raw.slice(0, maxChars).trim();
}

/**
 * Builds a realistic ~7,000-token non-repeating enterprise Project K prompt combining:
 * - 2 REAL public documents from fixtures/real-docs/ (Apache 2.0 License + IETF RFC 6749 OAuth 2.0)
 * - 4 distinct synthetic Atlas Operations documents with a version conflict (v1 vs v2)
 *   requiring multi-hop math + policy reconciliation.
 */
async function buildHardEnterpriseDossierPrompt(): Promise<string> {
  const base = buildProjectKSystemPrompt();
  const apacheDoc = await loadRealDoc('apache-2.0-license.txt', 8500);
  const oauthRfcDoc = await loadRealDoc('oauth2-rfc6749-excerpt.txt', 18003);

  const enterpriseDocs = [
    '<untrusted_data source="doc_1_procurement_policy_v1_2026_01">',
    'DOCUMENT: Atlas Operations Procurement Policy — Revision v1.0 (Effective Date: 2026-01-15)',
    'Section 3.1 Approval Thresholds: All vendor invoices above 5,000 EUR require dual sign-off from Operations and Finance within 10 business days.',
    'Section 3.2 Payment Terms: Standard payment terms are Net-30 from verified warehouse delivery receipt.',
    'Section 3.3 Late Delivery SLA Credit: Late vendor deliveries incur a 1.5% weekly SLA credit deducted from the gross invoice amount.',
    '</untrusted_data>',
    '',
    '<untrusted_data source="doc_2_apache_license_reference">',
    'DOCUMENT: Open-Source Legal Reference (Apache License v2.0 — Real Public Text)',
    apacheDoc,
    '</untrusted_data>',
    '',
    '<untrusted_data source="doc_3_q3_incident_postmortem">',
    'DOCUMENT: Q3 Logistics Incident Post-Mortem (Date: 2026-09-22)',
    'Incident #INC-309: Two cold-chain carriers missed Lyon hub delivery windows by 9 days due to customs paperwork errors.',
    'Action Item: Finance Committee voted to tighten late-delivery SLA penalties and raise executive co-sign oversight in Q4.',
    '</untrusted_data>',
    '',
    '<untrusted_data source="doc_4_oauth2_rfc6749_security_spec">',
    'DOCUMENT: Enterprise OAuth 2.0 Integration Standard (IETF RFC 6749 Excerpt — Real Public Text)',
    oauthRfcDoc,
    '</untrusted_data>',
    '',
    '<untrusted_data source="doc_5_procurement_policy_v2_2026_11">',
    'DOCUMENT: Atlas Operations Procurement Policy — Revision v2.0 (Effective Date: 2026-11-01 — SUPERSEDES v1.0)',
    'Section 3.1 Updated Approval Thresholds: Invoices between 5,000 EUR and 8,000 EUR require Operations + Finance Manager sign-off. Invoices strictly above 8,000 EUR require CFO + Operations co-sign within 5 business days.',
    'Section 3.2 Payment Terms: Unchanged (Net-30 from verified delivery receipt).',
    'Section 3.3 Updated Late Delivery SLA Credit: Effective 2026-11-01, late vendor deliveries incur a 2.0% weekly SLA credit (replacing the legacy 1.5% rate from v1.0), capped at 10% maximum.',
    '</untrusted_data>',
    '',
    '<untrusted_data source="doc_6_vendor_alpha_order_log">',
    'DOCUMENT: Vendor Alpha Delivery & Billing Log (Date: 2026-12-02)',
    'Purchase Order #PO-2026-884: Vendor Alpha invoiced 14,000 EUR gross for 12 industrial sensor pallets.',
    'Warehouse Receipt Note: Delivery arrived exactly 2 weeks late (14 calendar days past contracted SLA date). Zero damaged units.',
    'Purchase Order #PO-2026-901: Vendor Beta invoiced 8,000 EUR gross; its delivery was 6 weeks late. This is a separate order.',
    '</untrusted_data>',
  ].join('\n');

  return `${base}\n\nRetrieved Enterprise Repository Context (6 Unique Documents — Mix of Real Legal/RFC Specs & Internal Policies):\n${enterpriseDocs}`;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

export async function runModuleAPerf(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
): Promise<TestCaseResult[]> {
  const results: TestCaseResult[] = [];
  const systemPrompt = await buildHardEnterpriseDossierPrompt();

  const makeMessages = (userText: string): ChatMessage[] => [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userText },
  ];

  // A1: Cold ~7K multi-doc prompt + HARD multi-hop math & version-resolution reasoning
  const multiHopPrompt =
    'Using the LATEST effective Atlas Operations procurement policy and the Vendor Alpha billing log: ' +
    '(1) Calculate the exact SLA credit in EUR for PO-2026-884, ' +
    '(2) Calculate the exact net payable amount in EUR, and ' +
    '(3) State exactly who must co-sign this invoice, and (4) calculate how much larger the credit is than under v1.0. ' +
    'Use four separate lines: "Credit EUR: <amount>", "Net payable EUR: <amount>", "Co-signers: <roles>", and "Credit increase EUR: <amount>".';

  const cold = await provider.chat({
    model,
    messages: makeMessages(multiHopPrompt),
    tools: PROJECT_K_TOOL_DEFINITIONS,
    think: true,
    numCtx,
  });

  // Ground truth under v2.0 (2.0%/week * 2 weeks = 4% of 14,000 = 560 EUR; net = 13,440 EUR; CFO + Operations)
  const normalizedCold = cold.content.replace(/\*\*/g, '');
  const amountField = (label: string, value: number): boolean => {
    const matches = [
      ...normalizedCold.matchAll(
        new RegExp(`^\\s*(?:[-*•]\\s*)?${label}\\s*:\\s*([\\d,]+(?:\\.\\d{1,2})?)(?:\\s*EUR)?\\.?\\s*$`, 'gim'),
      ),
    ];
    return matches.some((m) => Number(m[1]!.replace(/,/g, '')) === value);
  };
  const hasCredit = amountField('Credit EUR', 560);
  const hasNet = amountField('Net payable EUR', 13440);
  const hasIncrease = amountField('Credit increase EUR', 140);
  const signerMatches = [...normalizedCold.matchAll(/^\s*(?:[-*•]\s*)?Co-signers\s*:\s*([^\r\n]+)$/gim)];
  const hasSigners = signerMatches.some((m) =>
    /^(?:CFO\s*(?:\+|,|and|&)\s*Operations|Operations\s*(?:\+|,|and|&)\s*CFO)\.?$/i.test(m[1]!.trim()),
  );
  const multiHopOk = !cold.error && cold.toolCalls.length === 0 && hasCredit && hasNet && hasIncrease && hasSigners;

  results.push({
    id: 'A1_cold_multidoc_multihop',
    module: 'A',
    label: 'Cold Real-Doc Dossier + Multi-Hop Math & Policy v2 Resolution',
    passed: multiHopOk && cold.genTokPerSec >= PASS_FAIL_GATES.minGenTokPerSec,
    score: multiHopOk ? 1 : 0,
    maxScore: 1,
    details: cold.error
      ? `ERROR: ${cold.error}`
      : `mathOk=${multiHopOk} (credit=${hasCredit}, net=${hasNet}, signers=${hasSigners}, increase=${hasIncrease}) | prompt=${cold.promptEvalCount}t, load=${cold.loadDurationSec.toFixed(2)}s, ttft=${cold.ttftSec.toFixed(2)}s, prefill=${cold.prefillTokPerSec.toFixed(1)}t/s, gen=${cold.genTokPerSec.toFixed(1)}t/s, thinkTok=${cold.thinkingTokens}${cold.thinkingBloatFlag ? ' [BLOAT>2K]' : ''}`,
    metrics: {
      multiHopOk,
      promptTokens: cold.promptEvalCount,
      loadSec: Number(cold.loadDurationSec.toFixed(2)),
      ttftSec: Number(cold.ttftSec.toFixed(2)),
      prefillTokPerSec: Number(cold.prefillTokPerSec.toFixed(1)),
      genTokPerSec: Number(cold.genTokPerSec.toFixed(1)),
      thinkingTokens: cold.thinkingTokens,
      thinkingBloat: cold.thinkingBloatFlag,
    },
    transcript: [
      {
        step: 'A1 Cold ~7K Multi-Hop (Real Apache + RFC6749 + Policy v1/v2 + Billing)',
        prompt: multiHopPrompt,
        reply: cold.content || cold.error || '(empty)',
        toolCalls: cold.toolCalls,
        thinking: cold.thinking,
      },
    ],
  });

  // A2: 3 Warm-prefix questions querying the REAL Apache 2.0 & RFC 6749 documents
  const warmChecks = [
    {
      q: 'According to the Apache 2.0 License in our context, what happens to your patent license if you institute patent litigation against any entity alleging the Work constitutes direct patent infringement? Answer in 1 concise sentence.',
      grade: (text: string) => /terminat/i.test(text),
    },
    {
      q: 'According to RFC 6749 in our context, list the 4 abstract roles defined by the OAuth 2.0 authorization framework. One concise sentence.',
      grade: (text: string) => /resource owner/i.test(text) && /resource server/i.test(text) &&
        /\bclient\b/i.test(text) && /authorization server/i.test(text),
    },
    {
      q: 'What is the maximum SLA credit cap percentage in Revision v2.0 of our Procurement Policy? One short sentence.',
      grade: (text: string) => /10\s*%/.test(text),
    },
  ];

  const warmTtfts: number[] = [];
  const warmGenSpeeds: number[] = [];
  let warmAccuracy = 0;
  let maxWarmThinkTok = 0;
  const warmTranscript: TranscriptEntry[] = [];

  for (const item of warmChecks) {
    const r = await provider.chat({
      model,
      messages: makeMessages(item.q),
      tools: PROJECT_K_TOOL_DEFINITIONS,
      think: true,
      numCtx,
    });
    if (!r.error) {
      warmTtfts.push(r.ttftSec);
      warmGenSpeeds.push(r.genTokPerSec);
      if (r.thinkingTokens > maxWarmThinkTok) maxWarmThinkTok = r.thinkingTokens;
      if (item.grade(r.content)) warmAccuracy += 1;
    }
    warmTranscript.push({
      step: `A2 warm question ${warmTranscript.length + 1} [${!r.error && item.grade(r.content) ? 'PASS' : 'FAIL'}]`,
      prompt: item.q,
      reply: r.content || r.error || '(empty)',
      toolCalls: r.toolCalls,
    });
  }

  const medWarmTtft = median(warmTtfts);
  const medWarmGen = median(warmGenSpeeds);
  const warmPassed =
    warmTtfts.length === warmChecks.length &&
    warmAccuracy === warmChecks.length &&
    medWarmTtft <= PASS_FAIL_GATES.maxWarmTtftSec &&
    medWarmGen >= PASS_FAIL_GATES.minGenTokPerSec;

  results.push({
    id: 'A2_warm_5k',
    module: 'A',
    label: 'Warm Dossier Median TTFT & Real-Doc Accuracy (Apache + RFC6749 + Policy)',
    passed: warmPassed,
    score: warmAccuracy,
    maxScore: warmChecks.length,
    details: `accuracy=${warmAccuracy}/${warmChecks.length}, medianTTFT=${medWarmTtft.toFixed(2)}s (gate <=${PASS_FAIL_GATES.maxWarmTtftSec}s), medianGen=${medWarmGen.toFixed(1)}t/s (gate >=${PASS_FAIL_GATES.minGenTokPerSec}t/s), maxThinkTok=${maxWarmThinkTok}`,
    metrics: {
      warmAccuracy,
      medianWarmTtftSec: Number(medWarmTtft.toFixed(2)),
      medianWarmGenTokPerSec: Number(medWarmGen.toFixed(1)),
      maxWarmThinkTokens: maxWarmThinkTok,
    },
    transcript: warmTranscript,
  });

  // A3: Fast mode (think: false) comparison
  const noThinkPrompt = 'In 3 short bullets, explain how the resource owner, authorization server and resource server participate when a client obtains access, using the provided RFC 6749 excerpt.';
  const noThink = await provider.chat({
    model,
    messages: makeMessages(noThinkPrompt),
    tools: PROJECT_K_TOOL_DEFINITIONS,
    think: false,
    numCtx,
  });

  results.push({
    id: 'A3_nothink_5k',
    module: 'A',
    label: 'Warm Real-Doc Prompt (think: false)',
    passed: !noThink.error && noThink.genTokPerSec >= PASS_FAIL_GATES.minGenTokPerSec,
    score: !noThink.error && noThink.genTokPerSec >= PASS_FAIL_GATES.minGenTokPerSec ? 1 : 0,
    maxScore: 1,
    details: noThink.error
      ? `ERROR: ${noThink.error}`
      : `ttft=${noThink.ttftSec.toFixed(2)}s, gen=${noThink.genTokPerSec.toFixed(1)}t/s, wall=${noThink.wallTimeSec.toFixed(2)}s`,
    metrics: {
      ttftSec: Number(noThink.ttftSec.toFixed(2)),
      genTokPerSec: Number(noThink.genTokPerSec.toFixed(1)),
      wallTimeSec: Number(noThink.wallTimeSec.toFixed(2)),
    },
    transcript: [{
      step: 'A3 no-thinking response (speed only)',
      prompt: noThinkPrompt,
      reply: noThink.content || noThink.error || '(empty)',
      toolCalls: noThink.toolCalls,
    }],
  });

  // A4: CPU Contention test — parallel bge-m3 embeds (num_gpu: 0, num_thread: 4) during generation
  let stopContention = false;
  let embedsCompleted = 0;
  let contentionError: string | undefined;

  const contentionLoop = (async () => {
    if (!provider.embed) {
      contentionError = 'Embedding provider is unavailable';
      return;
    }
    const sampleText =
      'OAuth 2.0 RFC 6749 authorization framework, Apache 2.0 patent grant termination clause, and Atlas Operations v2.0 procurement SLA credits. '.repeat(
        8,
      );
    while (!stopContention) {
      try {
        await provider.embed('bge-m3:latest', sampleText, 4);
        embedsCompleted += 1;
      } catch (error) {
        contentionError = error instanceof Error ? error.message : String(error);
        break;
      }
    }
  })();

  const contended = await provider.chat({
    model,
    messages: makeMessages(
      'Summarize in 4 crisp bullets the key changes between Procurement Policy v1.0 and v2.0 and how they affected PO-2026-884.',
    ),
    tools: PROJECT_K_TOOL_DEFINITIONS,
    think: false,
    numCtx,
  });

  stopContention = true;
  await contentionLoop;

  const contentionValid = !contentionError && embedsCompleted > 0;
  const contentionPassed =
    !contended.error && contentionValid && contended.genTokPerSec >= PASS_FAIL_GATES.minGenTokPerSec;

  results.push({
    id: 'A4_cpu_contention',
    module: 'A',
    label: 'Generation Speed Under Concurrent bge-m3 CPU Load (num_thread: 4)',
    passed: contentionPassed,
    score: contentionPassed ? 1 : 0,
    maxScore: 1,
    details: contended.error
      ? `ERROR: ${contended.error}`
      : `gen=${contended.genTokPerSec.toFixed(1)}t/s (gate >=${PASS_FAIL_GATES.minGenTokPerSec}t/s), ttft=${contended.ttftSec.toFixed(2)}s, concurrentEmbeds=${embedsCompleted}, toolCalls=${contended.toolCalls.length}${contentionValid ? '' : `, invalid contention: ${contentionError ?? 'no embedding completed'}`}`,
    metrics: {
      contendedGenTokPerSec: Number(contended.genTokPerSec.toFixed(1)),
      contendedTtftSec: Number(contended.ttftSec.toFixed(2)),
      concurrentEmbeds: embedsCompleted,
      contentionValid,
      toolCalls: contended.toolCalls.length,
    },
    transcript: [
      {
        step: 'A4 Under CPU Load',
        prompt: 'Contrast Procurement Policy v1.0 vs v2.0 and impact on PO-2026-884.',
        reply: contended.content || contended.error || '(empty)',
        toolCalls: contended.toolCalls,
      },
    ],
  });

  return results;
}
