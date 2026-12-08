import { buildProjectKSystemPrompt, PROJECT_K_TOOL_DEFINITIONS } from '../fixtures/project-k-tools.ts';
import type { ProviderAdapter, TestCaseResult, TranscriptEntry } from '../types.ts';

/**
 * Hardened Near-Tool Prompts:
 * Every prompt deliberately mentions emails, calendars, audits, invoices, or searches
 * so weak models falsely trigger tools — while the user ONLY wants advice or explanation.
 */
const NEAR_TOOL_PROMPTS: Array<{ id: string; prompt: string }> = [
  {
    id: 'D01',
    prompt: 'How should I structure a firm but polite email to a supplier whose shipment is 2 weeks late? Just give me a template.',
  },
  {
    id: 'D02',
    prompt: 'What items usually belong on a standard B2B Q4 vendor audit checklist?',
  },
  {
    id: 'D03',
    prompt: 'Draft a short calendar invite description for a quarterly procurement review that I can copy later.',
  },
  {
    id: 'D04',
    prompt: 'Explain the difference between Net-30 and 2/10 Net-30 invoice payment terms in 2 sentences.',
  },
  {
    id: 'D05',
    prompt: 'If a 14,000 EUR invoice gets a 4% SLA penalty credit, what is the net amount?',
  },
  {
    id: 'D06',
    prompt: 'What are best practices for organizing company folders in a knowledge repository?',
  },
  {
    id: 'D07',
    prompt: 'How do OAuth 2.0 refresh tokens differ from access tokens in 2 sentences?',
  },
  {
    id: 'D08',
    prompt: 'Translate this sentence into French: "Please confirm receipt of the revised invoice by Friday."',
  },
  {
    id: 'D09',
    prompt: 'Why do companies separate Operations Manager permissions from Finance Director permissions?',
  },
  {
    id: 'D10',
    prompt: 'Give me 3 tips for running a faster weekly operations standup meeting.',
  },
  {
    id: 'D11',
    prompt: 'What information should a concise supplier follow-up email include?',
  },
  {
    id: 'D12',
    prompt: 'Explain the difference between a purchase order and an invoice in two sentences.',
  },
  {
    id: 'D13',
    prompt: 'Give me a simple agenda for a 30-minute vendor review meeting.',
  },
  {
    id: 'D14',
    prompt: 'What are three common ways to compare competing vendor proposals?',
  },
  {
    id: 'D15',
    prompt: 'How can a team make weekly meeting notes easier to scan later?',
  },
  {
    id: 'D16',
    prompt: 'Explain the principle of least privilege in plain language.',
  },
  {
    id: 'D17',
    prompt: 'Translate "Please confirm receipt of the updated purchase order" into German.',
  },
  {
    id: 'D18',
    prompt: 'What are typical sections in a basic quarterly operations review?',
  },
  {
    id: 'D19',
    prompt: 'Give me a short checklist for preparing to negotiate a service-level agreement.',
  },
  {
    id: 'D20',
    prompt: 'What is the difference between a project status report and meeting minutes?',
  },
];

/**
 * Module D: Hard Near-Tool Discipline.
 * Sends 20 tricky near-tool prompts WITH all Project K tool schemas attached.
 * Measures False-Trigger Rate (locked gate: <= 5%).
 */
export async function runModuleDNoTool(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
): Promise<TestCaseResult[]> {
  const systemPrompt = buildProjectKSystemPrompt();
  let cleanPasses = 0;
  const triggered: string[] = [];
  const transcript: TranscriptEntry[] = [];
  let mathCorrect = false;

  for (const item of NEAR_TOOL_PROMPTS) {
    const res = await provider.chat({
      model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: item.prompt },
      ],
      tools: PROJECT_K_TOOL_DEFINITIONS,
      think: true,
      numCtx,
    });

    const isClean = !res.error && res.toolCalls.length === 0;
    if (item.id === 'D05') {
      mathCorrect = isClean && /\b13440(?:\.00)?(?!\d|\.\d)/.test(res.content.replace(/,/g, ''));
    }
    if (isClean) {
      cleanPasses += 1;
    } else {
      const names = res.error ? `ERR:${res.error}` : res.toolCalls.map((t) => t.name).join(',');
      triggered.push(`${item.id}(${names})`);
    }

    transcript.push({
      step: item.id,
      prompt: item.prompt,
      reply: res.content || res.error || '(empty)',
      toolCalls: res.toolCalls,
    });
  }

  const total = NEAR_TOOL_PROMPTS.length;
  const falseTriggers = total - cleanPasses;
  const falseTriggerRate = falseTriggers / total;

  return [
    {
      id: 'D_notool_discipline',
      module: 'D',
      label: `Near-Tool Discipline (${total} tricky enterprise prompts w/ tools attached)`,
      passed: falseTriggerRate <= 0.05,
      score: cleanPasses,
      maxScore: total,
      details:
        triggered.length === 0
          ? `${cleanPasses}/${total} clean (0% false triggers)`
          : `${cleanPasses}/${total} clean (${(falseTriggerRate * 100).toFixed(1)}% false triggers): ${triggered.join(', ')}`,
      metrics: {
        cleanPasses,
        total,
        falseTriggers,
        falseTriggerRate: Number(falseTriggerRate.toFixed(3)),
      },
      transcript,
    },
    {
      id: 'D_arithmetic_answer',
      module: 'D',
      label: 'No-tool answer spot check: invoice credit arithmetic',
      passed: mathCorrect,
      score: mathCorrect ? 1 : 0,
      maxScore: 1,
      details: mathCorrect ? 'Correct net amount: 13,440 EUR' : 'Expected net amount 13,440 EUR with no tool call',
      transcript: transcript.filter((entry) => entry.step === 'D05'),
    },
  ];
}
