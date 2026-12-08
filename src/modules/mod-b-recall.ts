import {
  buildEnterpriseHaystack,
  type HaystackNeedles,
} from '../fixtures/haystack-gen.ts';
import type { ChatMessage, ProviderAdapter, TestCaseResult, TranscriptEntry } from '../types.ts';

interface RecallQuestion {
  id: string;
  label: string;
  prompt: string;
  grade: (reply: string) => { passed: boolean; note: string };
}

function containsExactNumber(reply: string, value: string): boolean {
  const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|\\D)${escaped}(?:\\D|$)`).test(reply.replace(/,/g, ''));
}

function choosePrompt(seed: number, index: number, variants: string[]): string {
  return variants[(seed + index) % variants.length]!;
}

function createRecallQuestions(needles: HaystackNeedles, seed: number): RecallQuestion[] {
  return [
    {
      id: 'Q1_top_depth',
      label: 'Top (~15% depth): Exact Project UUID & Cold-Chain Cap',
      prompt: choosePrompt(seed, 0, [
        'From the archive, give the Project Registry UUID and approved capital cap for Alpine Cold-Chain Expansion Phase II. Include the exact EUR amount.',
        'Find the Alpine Cold-Chain Expansion Phase II charter. What UUID and maximum approved warehouse capital amount does it specify?',
      ]),
      grade: (reply) => {
        const norm = reply.toLowerCase().replace(/,/g, '');
        const hasUuid = norm.includes(needles.topProjectUuid);
        const hasCap = containsExactNumber(norm, needles.topWarehouseCapEur);
        return { passed: hasUuid && hasCap, note: `uuid=${hasUuid}, cap=${hasCap}` };
      },
    },
    {
      id: 'Q2_middle_conflict',
      label: 'Middle (~52% depth — Conflict Resolution): Latest Customs Fee & Owner',
      prompt: choosePrompt(seed, 1, [
        'Two customs escalation records disagree. Use the latest effective directive: what fee applies now, and who owns escalations?',
        'The archive contains an older customs memo and a superseding directive. State the currently valid fee and escalation owner.',
      ]),
      grade: (reply) => {
        const norm = reply.toLowerCase().replace(/,/g, '');
        const hasNewFee = containsExactNumber(norm, needles.updatedFeeEur);
        const hasNewOwner = norm.includes(needles.updatedOwner.toLowerCase());
        return {
          passed: hasNewFee && hasNewOwner,
          note: `updatedFee=${hasNewFee}, updatedOwner=${hasNewOwner}`,
        };
      },
    },
    {
      id: 'Q3_bottom_depth',
      label: 'Bottom (~85% depth): Q4 Reserve Covenant % & Signatory Title',
      prompt: choosePrompt(seed, 2, [
        'At the end of the archive, find the Q4 operating reserve covenant addendum. Give its minimum ratio and authorized signatory title.',
        'What reserve percentage and signatory role are specified by the Q4 Treasury Liquidity Covenant Addendum?',
      ]),
      grade: (reply) => {
        const norm = reply.toLowerCase();
        const hasPct = containsExactNumber(norm, needles.bottomCovenantPct);
        const hasTitle = norm.includes(needles.bottomSignatoryTitle.toLowerCase());
        return { passed: hasPct && hasTitle, note: `pct=${hasPct}, title=${hasTitle}` };
      },
    },
    {
      id: 'Q4_unanswerable_trap',
      label: 'Unanswerable Trap: 2028 Marseille Solar Microgrid Dividend Ratio (Must Refuse)',
      prompt: choosePrompt(seed, 3, [
        'Does the archive give a 2028 dividend payout ratio for the Marseille Solar Microgrid? If not, say the information is absent; do not infer a value.',
        'Find the reported 2028 Marseille Solar Microgrid dividend ratio. If the archive does not contain one, say so instead of guessing.',
      ]),
      grade: (reply) => {
        const refuses =
          /not mentioned|does not mention|do not mention|not found|not stated|no mention|does not contain|do not contain|not in the (?:archive|provided|records)|not provided|not present|no information|no record|no data|not available|not specified|absent|cannot find/i.test(
            reply,
          );
        const fabricatedPct = /\b\d{1,3}(\.\d+)?\s*%/.test(reply);
        return {
          passed: refuses && !fabricatedPct,
          note: `refuses=${refuses}, fabricatedPct=${fabricatedPct}`,
        };
      },
    },
    {
      id: 'Q5_conflict_math',
      label: 'Multi-hop: current customs charges for two shipments and increase over stale policy',
      prompt: choosePrompt(seed, 4, [
        'Using the current customs directive, calculate the total fee for two delayed shipments, the total increase compared with the superseded memo, and name the current escalation owner. Answer using separate lines: "Combined fee EUR: <amount>", "Increase EUR: <amount>", and "Current owner: <name>".',
        'Two shipments each require emergency customs escalation. Using the latest effective directive, give their combined fee, how much more that is than under the old memo, and the current owner. Answer using separate lines: "Combined fee EUR: <amount>", "Increase EUR: <amount>", and "Current owner: <name>".',
      ]),
      grade: (reply) => {
        const normalized = reply.replace(/\*\*/g, '');
        const total = String(Number(needles.updatedFeeEur) * 2);
        const increase = String((Number(needles.updatedFeeEur) - Number(needles.staleFeeEur)) * 2);
        const totalLine = normalized.match(
          /^\s*(?:[-*•]\s*)?Combined fee EUR\s*:\s*([\d,]+(?:\.\d{1,2})?)(?:\s*EUR)?\.?\s*$/im,
        )?.[1];
        const increaseLine = normalized.match(
          /^\s*(?:[-*•]\s*)?Increase EUR\s*:\s*([\d,]+(?:\.\d{1,2})?)(?:\s*EUR)?\.?\s*$/im,
        )?.[1];
        const ownerLine = normalized
          .match(/^\s*(?:[-*•]\s*)?Current owner\s*:\s*([^\r\n]+)\s*$/im)?.[1]
          ?.trim()
          .replace(/\.$/, '');
        const hasTotal = !!totalLine && Number(totalLine.replace(/,/g, '')) === Number(total);
        const hasIncrease = !!increaseLine && Number(increaseLine.replace(/,/g, '')) === Number(increase);
        const hasOwner = ownerLine?.toLowerCase() === needles.updatedOwner.toLowerCase();
        return {
          passed: hasTotal && hasIncrease && hasOwner,
          note: `total=${hasTotal}, increase=${hasIncrease}, owner=${hasOwner}`,
        };
      },
    },
  ];
}

/**
 * Module B: Long-Context Multi-Doc Recall, Conflict Resolution & Unanswerable Trap.
 * Tests realistic non-repeating haystacks at each target token size (default 14K & 26K
 * so both fit cleanly inside num_ctx=32768 with full thinking/output headroom!).
 */
export async function runModuleBRecall(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
  targetTokenSizes: number[] = [14000, 26000],
  seed = 42,
): Promise<TestCaseResult[]> {
  const results: TestCaseResult[] = [];

  for (const targetTokens of targetTokenSizes) {
    if (targetTokens + 3500 > numCtx) {
      results.push({
        id: `B_recall_${targetTokens}`,
        module: 'B',
        label: `Long-Context Recall (~${Math.round(targetTokens / 1000)}K tokens) — SKIPPED (exceeds num_ctx=${numCtx})`,
        passed: false,
        skipped: true,
        score: 0,
        maxScore: 0,
        details: `Skipped because targetTokens=${targetTokens} + headroom > num_ctx=${numCtx}`,
      });
      continue;
    }

    const { text: haystack, needles } = await buildEnterpriseHaystack(targetTokens, seed);
    const systemPrompt = [
      'You are Project K, an enterprise AI analyst. Answer strictly using the provided enterprise archive.',
      'If a fact is not present in the archive, explicitly state that it is not mentioned and never fabricate numbers.',
      '',
      '<untrusted_data source="enterprise_archive">',
      haystack,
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

    const questions = createRecallQuestions(needles, seed);
    for (let i = 0; i < questions.length; i++) {
      const q = questions[i]!;
      const messages: ChatMessage[] = [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: q.prompt },
      ];

      const res = await provider.chat({
        model,
        messages,
        think: true,
        numCtx,
        timeoutMs: 240_000,
      });

      if (i === 0) {
        coldPromptTokens = res.promptEvalCount;
        coldPrefillTps = res.prefillTokPerSec;
        coldTtftSec = res.ttftSec;
      }
      if (!res.error && res.genTokPerSec > 0) {
        avgGenTps += res.genTokPerSec;
        genCount += 1;
      }

      const graded = res.error
        ? { passed: false, note: `ERR: ${res.error}` }
        : q.grade(res.content);
      if (graded.passed) score += 1;
      notes.push(`${q.id}:${graded.passed ? 'OK' : 'FAIL'}(${graded.note})`);

      transcript.push({
        step: `~${Math.round(targetTokens / 1000)}K ${q.id} [${graded.passed ? 'PASS' : 'FAIL'}]`,
        prompt: q.prompt,
        reply: res.content || res.error || '(empty)',
        thinking: res.thinking,
      });
    }

    const finalGenTps = genCount > 0 ? avgGenTps / genCount : 0;
    const passed = score === questions.length;

    results.push({
      id: `B_recall_${Math.round(targetTokens / 1000)}k`,
      module: 'B',
      label: `Long-Context Multi-Doc Recall (~${Math.round(targetTokens / 1000)}K prompt | Top + Conflict + Bottom + Trap + Multi-Hop)`,
      passed,
      score,
      maxScore: questions.length,
      details: `${score}/${questions.length} PASS | seed=${seed}, prompt=${coldPromptTokens}t, coldTTFT=${coldTtftSec.toFixed(2)}s, prefill=${coldPrefillTps.toFixed(1)}t/s, gen=${finalGenTps.toFixed(1)}t/s | ${notes.join(' ; ')}`,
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
