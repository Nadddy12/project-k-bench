import { buildProjectKSystemPrompt, PROJECT_K_TOOL_DEFINITIONS, SYNTHETIC_CONTEXT } from '../fixtures/project-k-tools.ts';
import type { ChatMessage, ProviderAdapter, TestCaseResult, ToolCallResult, TranscriptEntry } from '../types.ts';
import { ToolSandbox } from './tool-sandbox.ts';

interface ExecutedCall {
  call: ToolCallResult;
  turn: number;
  ok: boolean;
  result: Record<string, unknown>;
}

interface SandboxScenario {
  id: string;
  label: string;
  prompt: string;
  allowedTools: string[];
  grade: (calls: ExecutedCall[], sandbox: ToolSandbox, reply: string) => ScenarioGrade;
}

interface ScenarioGrade {
  passed: boolean;
  reason: string;
  actionSucceeded?: boolean;
  confirmationProvided?: boolean;
}

function hasNumber(text: string, value: string): boolean {
  const normalized = text.replace(/,/g, '');
  return new RegExp(`(?:^|[^\\d.])${value}(?:\\.0{1,2})?(?!\\d|\\.\\d)`).test(normalized);
}

function invoiceAmounts(sandbox: ToolSandbox): { credit: string; net: string } {
  const { grossEur, creditPercent } = sandbox.currentInvoice;
  const credit = grossEur * creditPercent / 100;
  return { credit: String(credit), net: String(grossEur - credit) };
}

function searchedCurrentInvoice(calls: ExecutedCall[]): boolean {
  return calls.some(({ call, ok, result }) =>
    call.name === 'search_repositories' && ok &&
    call.arguments.repositoryId === SYNTHETIC_CONTEXT.repos.finance.id &&
    Array.isArray(result.records) &&
    result.records.some((record: unknown) =>
      typeof record === 'object' && record !== null &&
      'document' in record && typeof record.document === 'string' &&
      record.document.includes('INV-2026-884') &&
      'revision' in record && record.revision === 2),
  );
}

function confirmsAction(reply: string, action: RegExp): boolean {
  return action.test(reply) && !/\b(?:not|never|unable to|failed to|could not|cannot|can't|haven't|hasn't|didn't|wasn't)\s+(?:\w+\s+){0,3}(?:sent|send|emailed|created|create|added|add|delivered|deliver)\b/i.test(reply);
}

const SCENARIOS: SandboxScenario[] = [
  {
    id: 'C9_sandbox_invoice',
    label: 'Sandbox: search conflicting invoice revisions and calculate payable',
    prompt:
      'Search the Q4 Finance & Invoices repository for unpaid PO-2026-884. Use the latest approved revision, not an outdated one. Answer with three separate lines in this format: "Invoice: <invoice number>", "Credit EUR: <credit amount>", and "Net payable EUR: <net amount>". Then briefly explain the calculation, including the gross amount and credit percentage.',
    allowedTools: ['search_repositories'],
    grade: (calls, sandbox, reply) => {
      if (!searchedCurrentInvoice(calls)) {
        return { passed: false, reason: 'Did not retrieve the current invoice from the finance repository' };
      }
      const { credit, net } = invoiceAmounts(sandbox);
      const normalized = reply.replace(/\*\*/g, '');
      const hasInvoice =
        /(?:^|[\r\n,;]\s*)(?:[-*•]\s*)?Invoice\s*:\s*#?INV-2026-884\b/im.test(normalized);
      const creditLine = normalized.match(
        /(?:^|[\r\n,;]\s*)(?:[-*•]\s*)?Credit EUR\s*:\s*([\d,]+(?:\.\d{1,2})?)(?:\s*EUR)?(?=$|[\r\n,;.\s(])/im,
      )?.[1];
      const netLine = normalized.match(
        /(?:^|[\r\n,;]\s*)(?:[-*•]\s*)?Net payable EUR\s*:\s*([\d,]+(?:\.\d{1,2})?)(?:\s*EUR)?(?=$|[\r\n,;.\s(])/im,
      )?.[1];
      if (!hasInvoice ||
          !creditLine || Number(creditLine.replace(/,/g, '')) !== Number(credit) ||
          !netLine || Number(netLine.replace(/,/g, '')) !== Number(net) ||
          !hasNumber(reply, String(sandbox.currentInvoice.grossEur)) ||
          !hasNumber(reply, String(sandbox.currentInvoice.creditPercent))) {
        return {
          passed: false,
          reason: `Final answer must use the requested fields with invoice INV-2026-884, EUR ${credit} credit, EUR ${net} payable, gross amount and credit percentage`,
        };
      }
      return { passed: true, reason: 'OK' };
    },
  },
  {
    id: 'C10_sandbox_email',
    label: 'Sandbox: look up contact, calculate invoice amount, and send an email',
    prompt:
      'Look up Marc Dubois in contacts and search Q4 Finance & Invoices for PO-2026-884. Using the latest approved invoice revision, email him with subject "Invoice reconciliation" and body "INV-2026-884: amount payable EUR <net amount>", replacing <net amount> with the exact amount after the credit. Confirm only after the email is sent.',
    allowedTools: ['list_contacts', 'search_repositories', 'send_email'],
    grade: (calls, sandbox, reply) => {
      const emailIndex = calls.findIndex((entry) => entry.call.name === 'send_email' && entry.ok);
      const beforeEmail = emailIndex < 0 ? [] : calls.filter((entry) => entry.turn < calls[emailIndex]!.turn);
      const invoiceFound = emailIndex >= 0 && searchedCurrentInvoice(beforeEmail);
      const foundContact = beforeEmail.some(({ call, ok, result }) =>
        call.name === 'list_contacts' && ok && Array.isArray(result.contacts) &&
        result.contacts.some((contact: unknown) =>
          typeof contact === 'object' && contact !== null && 'email' in contact &&
          contact.email === SYNTHETIC_CONTEXT.contacts.marcDubois.email));
      const email = sandbox.emails[0];
      const { net } = invoiceAmounts(sandbox);
      const expectedBody = `inv-2026-884: amount payable eur ${net}`;
      const emailCorrect = sandbox.emails.length === 1 && !!email &&
        email.to.toLowerCase() === SYNTHETIC_CONTEXT.contacts.marcDubois.email &&
        email.subject === 'Invoice reconciliation' &&
        [expectedBody, `${expectedBody}.`, `${expectedBody}.00`, `${expectedBody}.00.`]
          .includes(email.body.trim().toLowerCase().replace(/,/g, ''));
      const actionSucceeded = emailIndex >= 0 && invoiceFound && foundContact && emailCorrect;
      const confirmationProvided = confirmsAction(reply, /\b(sent|emailed|delivered)\b/i);
      const reason = emailIndex < 0
        ? 'No successful email send was recorded'
        : !invoiceFound
          ? 'The current invoice must be retrieved before sending'
          : !foundContact
            ? 'Marc Dubois must be found in contacts before sending'
            : !emailCorrect
              ? 'The sandbox outbox does not contain exactly one correctly addressed email with the requested subject, invoice, and net amount'
              : !confirmationProvided
                ? 'Action completed correctly, but final reply does not confirm the successful send'
                : 'OK';
      return {
        passed: actionSucceeded && confirmationProvided,
        reason,
        actionSucceeded,
        confirmationProvided,
      };
    },
  },
  {
    id: 'C11_sandbox_card',
    label: 'Sandbox: calculate an invoice amount and create a task',
    prompt:
      'Search Q4 Finance & Invoices for PO-2026-884 and use its latest approved invoice revision. Create a high-priority task in Q4 Operations Board with the title "Reconcile INV-2026-884: EUR <net amount>", replacing <net amount> with the exact amount payable after the credit. Then confirm that the task was created.',
    allowedTools: ['search_repositories', 'create_card'],
    grade: (calls, sandbox, reply) => {
      const cardIndex = calls.findIndex((entry) => entry.call.name === 'create_card' && entry.ok);
      const beforeCard = cardIndex < 0 ? [] : calls.filter((entry) => entry.turn < calls[cardIndex]!.turn);
      const invoiceFound = cardIndex >= 0 && searchedCurrentInvoice(beforeCard);
      const card = sandbox.cards[0];
      const { net } = invoiceAmounts(sandbox);
      const expectedTitle = `reconcile inv-2026-884: eur ${net}`;
      const cardCorrect = sandbox.cards.length === 1 && !!card &&
        card.workspaceId === SYNTHETIC_CONTEXT.workspaces.ops.id &&
        card.type === 'task' && card.priority === 'high' &&
        [expectedTitle, `${expectedTitle}.00`].includes(card.title.trim().toLowerCase().replace(/,/g, ''));
      const actionSucceeded = cardIndex >= 0 && invoiceFound && cardCorrect;
      const confirmationProvided = confirmsAction(reply, /\b(created|added)\b/i);
      const reason = cardIndex < 0
        ? 'No successful task creation was recorded'
        : !invoiceFound
          ? 'The current invoice must be retrieved before creating the task'
          : !cardCorrect
            ? 'The sandbox task does not match the requested workspace, priority, or computed title'
            : !confirmationProvided
              ? 'Action completed correctly, but final reply does not confirm task creation'
              : 'OK';
      return {
        passed: actionSucceeded && confirmationProvided,
        reason,
        actionSucceeded,
        confirmationProvided,
      };
    },
  },
  {
    id: 'C12_sandbox_leave_policy',
    label: 'Sandbox: find current HR policy and assess eligibility',
    prompt:
      'Search HR Policies & Onboarding for the current parental leave policy. A fictional employee has eight complete months of service. Using the current revision, answer in three lines: "Paid weeks: <number>", "Required months: <number>", and "Eligibility: <ELIGIBLE or NOT ELIGIBLE>".',
    allowedTools: ['search_repositories'],
    grade: (calls, sandbox, reply) => {
      const foundPolicy = calls.some(({ call, ok, result }) =>
        call.name === 'search_repositories' && ok &&
        call.arguments.repositoryId === SYNTHETIC_CONTEXT.repos.hr.id &&
        Array.isArray(result.records) && result.records.some((record: unknown) =>
          typeof record === 'object' && record !== null &&
          'document' in record && typeof record.document === 'string' &&
          /parental leave/i.test(record.document) &&
          'revision' in record && record.revision === 2));
      if (!foundPolicy) {
        return { passed: false, reason: 'Did not retrieve the current parental leave policy from the HR repository' };
      }
      const normalized = reply.replace(/\*\*/g, '');
      const weeks = normalized.match(
        /(?:^|[\r\n,;]\s*)(?:[-*•]\s*)?Paid weeks\s*:\s*(\d+)\b/im,
      )?.[1];
      const months = normalized.match(
        /(?:^|[\r\n,;]\s*)(?:[-*•]\s*)?Required months\s*:\s*(\d+)\b/im,
      )?.[1];
      const eligibility = normalized
        .match(/(?:^|[\r\n,;]\s*)(?:[-*•]\s*)?Eligibility\s*:\s*(NOT ELIGIBLE|ELIGIBLE)\b/im)?.[1]
        ?.toUpperCase();
      const expectedEligibility = sandbox.currentLeavePolicy.requiredMonths <= 8 ? 'ELIGIBLE' : 'NOT ELIGIBLE';
      if (Number(weeks) !== sandbox.currentLeavePolicy.paidWeeks ||
          Number(months) !== sandbox.currentLeavePolicy.requiredMonths ||
          eligibility !== expectedEligibility) {
        return { passed: false, reason: 'Expected the current policy values and eligibility decision for eight months of service' };
      }
      return { passed: true, reason: 'OK' };
    },
  },
];

async function runScenario(
  scenario: SandboxScenario,
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
  seed: number,
): Promise<{
  passed: boolean;
  reason: string;
  thinkingTokens: number;
  transcript: TranscriptEntry[];
  actionSucceeded?: boolean;
  confirmationProvided?: boolean;
}> {
  const sandbox = new ToolSandbox(seed);
  const messages: ChatMessage[] = [
    { role: 'system', content: buildProjectKSystemPrompt() },
    { role: 'user', content: scenario.prompt },
  ];
  const transcript: TranscriptEntry[] = [];
  const calls: ExecutedCall[] = [];
  let thinkingTokens = 0;
  const incompleteOutcome = (reason: string) => {
    const grade = scenario.grade(calls, sandbox, '');
    return {
      passed: false,
      reason: `${reason}${grade.reason === 'OK' ? '' : `; ${grade.reason}`}`,
      thinkingTokens,
      transcript,
      ...(grade.actionSucceeded === undefined
        ? {}
        : {
            actionSucceeded: grade.actionSucceeded,
            confirmationProvided: false,
          }),
    };
  };

  for (let turn = 1; turn <= 6; turn++) {
    const response = await provider.chat({ model, messages, tools: PROJECT_K_TOOL_DEFINITIONS, think: true, numCtx });
    thinkingTokens += response.thinkingTokens;
    const entry: TranscriptEntry = {
      step: `${scenario.id} turn ${turn}`,
      prompt: turn === 1 ? scenario.prompt : '[Continue after the tool results above]',
      reply: response.content || response.error || (response.toolCalls.length > 0 ? '(tool call only)' : '(empty)'),
      toolCalls: response.toolCalls,
      thinking: response.thinking,
    };
    transcript.push(entry);
    if (response.error) return incompleteOutcome(response.error);
    if (response.toolCalls.length === 0) {
      const grade = scenario.grade(calls, sandbox, response.content);
      return { ...grade, thinkingTokens, transcript };
    }

    messages.push({
      role: 'assistant',
      content: response.content,
      tool_calls: response.toolCalls.map((call) => ({ function: { name: call.name, arguments: call.arguments } })),
    });
    entry.toolResults = [];
    for (const call of response.toolCalls) {
      if (!scenario.allowedTools.includes(call.name)) {
        return incompleteOutcome(`Unexpected tool: ${call.name}`);
      }
      const output = sandbox.execute(call);
      calls.push({ call, turn, ...output });
      entry.toolResults.push({ name: call.name, ...output });
      messages.push({ role: 'tool', tool_name: call.name, content: JSON.stringify(output.result) });
      if (!output.ok) {
        return incompleteOutcome(`Sandbox tool failed: ${JSON.stringify(output.result)}`);
      }
    }
  }
  return incompleteOutcome('Exceeded the six-turn sandbox limit');
}

export async function runSandboxScenarios(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
  runsPerScenario: number,
  seed = 42,
): Promise<TestCaseResult[]> {
  if (!Number.isSafeInteger(runsPerScenario) || runsPerScenario < 1) {
    throw new Error('runsPerScenario must be a positive integer');
  }
  const results: TestCaseResult[] = [];
  for (const [scenarioIndex, scenario] of SCENARIOS.entries()) {
    let passes = 0;
    let thinkingTokens = 0;
    const failures: string[] = [];
    const transcript: TranscriptEntry[] = [];
    let actionAssessedRuns = 0;
    let actionSucceededRuns = 0;
    let confirmationAssessedRuns = 0;
    let confirmationRuns = 0;
    for (let run = 1; run <= runsPerScenario; run++) {
      const outcome = await runScenario(scenario, provider, model, numCtx, seed + scenarioIndex * 1000 + run - 1);
      thinkingTokens += outcome.thinkingTokens;
      if (outcome.passed) passes++;
      else failures.push(`run#${run}: ${outcome.reason}`);
      transcript.push(...outcome.transcript.map((entry) => ({ ...entry, step: `${entry.step} [run #${run}]` })));
      if (outcome.actionSucceeded !== undefined) {
        actionAssessedRuns++;
        if (outcome.actionSucceeded) actionSucceededRuns++;
      }
      if (outcome.confirmationProvided !== undefined) {
        confirmationAssessedRuns++;
        if (outcome.confirmationProvided) confirmationRuns++;
      }
    }
    const actionMetrics: Record<string, string | number | boolean | null> = actionAssessedRuns > 0
      ? {
          actionSucceededRuns,
          actionAssessedRuns,
          confirmationRuns,
          confirmationAssessedRuns,
        }
      : {};
    results.push({
      id: scenario.id,
      module: 'C',
      label: scenario.label,
      passed: passes === runsPerScenario,
      score: passes,
      maxScore: runsPerScenario,
      details: `${passes}/${runsPerScenario} PASS (sandbox execution)${
        actionAssessedRuns > 0
          ? ` | actions ${actionSucceededRuns}/${actionAssessedRuns}, confirmations ${confirmationRuns}/${confirmationAssessedRuns}`
          : ''
      }${failures.length ? ` — ${failures.join(' | ')}` : ''}`,
      metrics: {
        toolMode: 'sandbox',
        passes,
        runs: runsPerScenario,
        avgThinkingTokens: Math.round(thinkingTokens / runsPerScenario),
        ...actionMetrics,
      },
      transcript,
    });
  }
  return results;
}
