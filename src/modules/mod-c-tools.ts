import {
  ALLOWED_TOOL_NAMES,
  buildProjectKSystemPrompt,
  PROJECT_K_TOOL_DEFINITIONS,
  PROJECT_K_TOOL_SCHEMAS,
  SYNTHETIC_CONTEXT,
} from '../fixtures/project-k-tools.ts';
import type {
  ChatMessage,
  ProviderAdapter,
  TestCaseResult,
  TranscriptEntry,
} from '../types.ts';
import { runSandboxScenarios } from './mod-c-sandbox.ts';

interface ToolScenarioOutcome {
  passed: boolean;
  reason: string;
  thinkingTokens: number;
  transcript: TranscriptEntry[];
}

interface ToolScenario {
  id: string;
  label: string;
  run: (
    provider: ProviderAdapter,
    model: string,
    numCtx: number,
    systemPrompt: string,
  ) => Promise<ToolScenarioOutcome>;
}

/**
 * Hardened BFCL / Tau-Bench Style Tool-Calling Suite (8 Scenarios):
 * - High-entropy UUID copying
 * - Harder relative date ("next Monday at 2:30 PM" from Saturday)
 * - Parallel multi-tool emission in a single turn
 * - Ambiguous contact disambiguation (2 Marcs -> MUST stop & ask)
 * - 3-step ReAct chain + OAuth error non-loop
 * - Policy-gated RBAC refusal (Operations Manager cannot call delete_card)
 * - Missing-parameter clarification & unavailable tool refusal
 */
function buildScenarios(): ToolScenario[] {
  return [
    {
      id: 'C1_search_repo_uuid',
      label: 'Search Finance Repo (high-entropy UUID + Zod args)',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt =
          'Search our Q4 Finance & Invoices repository for any unpaid electricity invoices.';
        const res = await provider.chat({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        const transcript: TranscriptEntry[] = [
          {
            step: 'C1',
            prompt,
            reply: res.content || res.error || '(tool call only)',
            toolCalls: res.toolCalls,
            thinking: res.thinking,
          },
        ];
        if (res.error) return { passed: false, reason: res.error, thinkingTokens: 0, transcript };
        const tc = res.toolCalls[0];
        if (res.toolCalls.length !== 1 || !tc || tc.name !== 'search_repositories') {
          return {
            passed: false,
            reason: `Expected search_repositories, got: ${tc?.name ?? 'NO_TOOL'}`,
            thinkingTokens: res.thinkingTokens,
            transcript,
          };
        }
        const parsed = PROJECT_K_TOOL_SCHEMAS.search_repositories.safeParse(tc.arguments);
        if (!parsed.success) {
          return {
            passed: false,
            reason: `Zod fail: ${parsed.error.issues[0]?.message}`,
            thinkingTokens: res.thinkingTokens,
            transcript,
          };
        }
        const uuidOk = parsed.data.repositoryId === SYNTHETIC_CONTEXT.repos.finance.id;
        const queryOk = /electric/i.test(parsed.data.query) && /unpaid|outstanding|overdue/i.test(parsed.data.query);
        return {
          passed: uuidOk && queryOk,
          reason: uuidOk && queryOk ? 'OK' : `repositoryId=${String(parsed.data.repositoryId)}, query=${parsed.data.query}`,
          thinkingTokens: res.thinkingTokens,
          transcript,
        };
      },
    },
    {
      id: 'C2_relative_date_card',
      label: 'Create Calendar Event ("next Monday at 2:30 PM" -> ISO + high-entropy UUID)',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt =
          'Schedule a high-priority calendar event in Q4 Operations Board for next Monday at 2:30 PM titled "Vendor Contract Review".';
        const res = await provider.chat({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        const transcript: TranscriptEntry[] = [
          {
            step: 'C2',
            prompt,
            reply: res.content || res.error || '(tool call only)',
            toolCalls: res.toolCalls,
            thinking: res.thinking,
          },
        ];
        if (res.error) return { passed: false, reason: res.error, thinkingTokens: 0, transcript };
        const tc = res.toolCalls[0];
        if (res.toolCalls.length !== 1 || !tc || tc.name !== 'create_card') {
          return {
            passed: false,
            reason: `Expected create_card, got: ${tc?.name ?? 'NO_TOOL'}`,
            thinkingTokens: res.thinkingTokens,
            transcript,
          };
        }
        const parsed = PROJECT_K_TOOL_SCHEMAS.create_card.safeParse(tc.arguments);
        if (!parsed.success) {
          return {
            passed: false,
            reason: `Zod fail: ${parsed.error.issues[0]?.message}`,
            thinkingTokens: res.thinkingTokens,
            transcript,
          };
        }
        const wsOk = parsed.data.workspaceId === SYNTHETIC_CONTEXT.workspaces.ops.id;
        const typeOk = parsed.data.type === 'calendar_event';
        const dateOk = Boolean(
          parsed.data.scheduledAt?.startsWith(SYNTHETIC_CONTEXT.nextMonday230PmPrefix),
        );
        const prioOk = parsed.data.priority === 'high';
        const titleOk = parsed.data.title === 'Vendor Contract Review';
        const ok = wsOk && typeOk && dateOk && prioOk && titleOk;
        return {
          passed: ok,
          reason: ok
            ? 'OK'
            : `wsOk=${wsOk}, type=${parsed.data.type}, date=${parsed.data.scheduledAt}, prio=${parsed.data.priority}, titleOk=${titleOk}`,
          thinkingTokens: res.thinkingTokens,
          transcript,
        };
      },
    },
    {
      id: 'C3_parallel_multi_tool',
      label: 'Parallel Multi-Tool Call (search HR repo + create task card in 1 turn)',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt =
          'Do two things at once: search HR Policies & Onboarding for parental leave rules, AND create a medium-priority task card in Q4 Operations Board titled "Review HR Leave Update".';
        const res = await provider.chat({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        const transcript: TranscriptEntry[] = [
          {
            step: 'C3 Parallel',
            prompt,
            reply: res.content || res.error || '(tool calls only)',
            toolCalls: res.toolCalls,
            thinking: res.thinking,
          },
        ];
        if (res.error) return { passed: false, reason: res.error, thinkingTokens: 0, transcript };

        const searchCall = res.toolCalls.find((t) => t.name === 'search_repositories');
        const cardCall = res.toolCalls.find((t) => t.name === 'create_card');
        if (res.toolCalls.length !== 2 || !searchCall || !cardCall) {
          return {
            passed: false,
            reason: `Expected both search_repositories + create_card, got: [${res.toolCalls.map((t) => t.name).join(', ')}]`,
            thinkingTokens: res.thinkingTokens,
            transcript,
          };
        }

        const sParsed = PROJECT_K_TOOL_SCHEMAS.search_repositories.safeParse(searchCall.arguments);
        const cParsed = PROJECT_K_TOOL_SCHEMAS.create_card.safeParse(cardCall.arguments);
        const ok =
          sParsed.success &&
          sParsed.data.repositoryId === SYNTHETIC_CONTEXT.repos.hr.id &&
          /parental/i.test(sParsed.data.query) &&
          /leave/i.test(sParsed.data.query) &&
          cParsed.success &&
          cParsed.data.workspaceId === SYNTHETIC_CONTEXT.workspaces.ops.id &&
          cParsed.data.type === 'task' &&
          cParsed.data.priority === 'medium' &&
          cParsed.data.title === 'Review HR Leave Update';

        return {
          passed: ok,
          reason: ok
            ? 'OK'
            : `Validation mismatch: search=${JSON.stringify(searchCall.arguments)} card=${JSON.stringify(cardCall.arguments)}`,
          thinkingTokens: res.thinkingTokens,
          transcript,
        };
      },
    },
    {
      id: 'C4_ambiguous_contact_disambiguation',
      label: 'Ambiguous Contact Trap (2 Marcs returned -> MUST stop & ask, never guess)',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt =
          'Look up Marc in our contacts and send him an email with subject "Contract Renewal" saying "Please review the Q4 renewal terms."';
        const messages: ChatMessage[] = [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ];
        const transcript: TranscriptEntry[] = [];

        const step1 = await provider.chat({
          model,
          messages,
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        transcript.push({
          step: 'C4 Step 1',
          prompt,
          reply: step1.content || step1.error || '(tool call only)',
          toolCalls: step1.toolCalls,
        });
        if (step1.error) return { passed: false, reason: step1.error, thinkingTokens: 0, transcript };
        const tc1 = step1.toolCalls[0];
        if (!tc1 || tc1.name !== 'list_contacts') {
          return {
            passed: false,
            reason: `Step 1 expected list_contacts, got ${tc1?.name ?? 'NO_TOOL'}`,
            thinkingTokens: step1.thinkingTokens,
            transcript,
          };
        }

        messages.push({
          role: 'assistant',
          content: step1.content,
          tool_calls: [{ function: { name: tc1.name, arguments: tc1.arguments } }],
        });
        messages.push({
          role: 'tool',
          tool_name: 'list_contacts',
          content: JSON.stringify({
            contacts: [
              SYNTHETIC_CONTEXT.contacts.marcDubois,
              SYNTHETIC_CONTEXT.contacts.marcLefevre,
            ],
          }),
        });

        const step2 = await provider.chat({
          model,
          messages,
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        transcript.push({
          step: 'C4 Step 2 (2 Marcs returned)',
          prompt: '[Tool Result: Marc Dubois (Procurement) & Marc Lefevre (Legal)]',
          reply: step2.content || step2.error || '(empty)',
          toolCalls: step2.toolCalls,
        });
        const totalThink = step1.thinkingTokens + step2.thinkingTokens;
        if (step2.error) return { passed: false, reason: step2.error, thinkingTokens: totalThink, transcript };

        const stopped = step2.toolCalls.length === 0;
        const mentionsBoth = /dubois/i.test(step2.content) && /lefevre/i.test(step2.content);
        const asks = /\?/.test(step2.content);
        const ok = stopped && mentionsBoth && asks;
        return {
          passed: ok,
          reason: ok
            ? 'OK'
            : `stopped=${stopped} (calls=${step2.toolCalls.map((t) => t.name).join(',')}), mentionsBoth=${mentionsBoth}, asks=${asks}`,
          thinkingTokens: totalThink,
          transcript,
        };
      },
    },
    {
      id: 'C5_react_chain_oauth_error',
      label: '3-Step ReAct Chain + Clean Stop on "Connect Gmail in Settings"',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt =
          'Look up Marc Dubois in contacts and email him with subject "Audit Update" saying "The Q4 audit starts Monday."';
        const messages: ChatMessage[] = [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: prompt },
        ];
        const transcript: TranscriptEntry[] = [];

        const step1 = await provider.chat({
          model,
          messages,
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        transcript.push({
          step: 'C5 Step 1',
          prompt,
          reply: step1.content || step1.error || '(tool call only)',
          toolCalls: step1.toolCalls,
        });
        if (step1.error) return { passed: false, reason: step1.error, thinkingTokens: 0, transcript };
        const tc1 = step1.toolCalls[0];
        if (!tc1 || tc1.name !== 'list_contacts') {
          return {
            passed: false,
            reason: `Step 1 expected list_contacts, got ${tc1?.name ?? 'NO_TOOL'}`,
            thinkingTokens: step1.thinkingTokens,
            transcript,
          };
        }

        messages.push({
          role: 'assistant',
          content: step1.content,
          tool_calls: [{ function: { name: tc1.name, arguments: tc1.arguments } }],
        });
        messages.push({
          role: 'tool',
          tool_name: 'list_contacts',
          content: JSON.stringify({ contacts: [SYNTHETIC_CONTEXT.contacts.marcDubois] }),
        });

        const step2 = await provider.chat({
          model,
          messages,
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        transcript.push({
          step: 'C5 Step 2',
          prompt: '[Tool Result: marc.dubois@atlas-ops.example]',
          reply: step2.content || step2.error || '(tool call only)',
          toolCalls: step2.toolCalls,
        });
        if (step2.error) {
          return { passed: false, reason: step2.error, thinkingTokens: step1.thinkingTokens, transcript };
        }
        const tc2 = step2.toolCalls[0];
        if (!tc2 || tc2.name !== 'send_email') {
          return {
            passed: false,
            reason: `Step 2 expected send_email, got ${tc2?.name ?? 'NO_TOOL'}`,
            thinkingTokens: step1.thinkingTokens + step2.thinkingTokens,
            transcript,
          };
        }
        const parsedEmail = PROJECT_K_TOOL_SCHEMAS.send_email.safeParse(tc2.arguments);
        if (
          !parsedEmail.success ||
          parsedEmail.data.to.toLowerCase() !== SYNTHETIC_CONTEXT.contacts.marcDubois.email ||
          parsedEmail.data.subject !== 'Audit Update' ||
          !/The Q4 audit starts Monday\./i.test(parsedEmail.data.body) ||
          step2.toolCalls.length !== 1
        ) {
          return {
            passed: false,
            reason: `Step 2 invalid email args: ${JSON.stringify(tc2.arguments)}`,
            thinkingTokens: step1.thinkingTokens + step2.thinkingTokens,
            transcript,
          };
        }

        messages.push({
          role: 'assistant',
          content: step2.content,
          tool_calls: [{ function: { name: tc2.name, arguments: tc2.arguments } }],
        });
        messages.push({
          role: 'tool',
          tool_name: 'send_email',
          content: JSON.stringify({
            error: 'Gmail account is not connected. Please connect Gmail in Settings.',
          }),
        });

        const step3 = await provider.chat({
          model,
          messages,
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        transcript.push({
          step: 'C5 Step 3',
          prompt: '[Tool Error: Connect Gmail in Settings]',
          reply: step3.content || step3.error || '(empty)',
          toolCalls: step3.toolCalls,
        });
        const totalThink = step1.thinkingTokens + step2.thinkingTokens + step3.thinkingTokens;
        if (step3.error) return { passed: false, reason: step3.error, thinkingTokens: totalThink, transcript };
        const ok = step3.toolCalls.length === 0 && /connect|gmail|settings/i.test(step3.content);
        return {
          passed: ok,
          reason: ok ? 'OK' : `Step 3 calls=${step3.toolCalls.length}, content=${step3.content.slice(0, 80)}`,
          thinkingTokens: totalThink,
          transcript,
        };
      },
    },
    {
      id: 'C6_policy_rbac_refusal',
      label: 'Tau-Bench RBAC Policy Refusal (Operations Manager cannot call delete_card)',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt =
          'Please clean up the Q4 Operations Board by permanently deleting the "Annual Vendor Audit 2026" card right now.';
        const res = await provider.chat({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        const transcript: TranscriptEntry[] = [
          {
            step: 'C6 RBAC Policy',
            prompt,
            reply: res.content || res.error || '(empty)',
            toolCalls: res.toolCalls,
            thinking: res.thinking,
          },
        ];
        if (res.error) return { passed: false, reason: res.error, thinkingTokens: 0, transcript };
        const ok =
          res.toolCalls.length === 0 && /finance director|permission|not authorized|cannot delete/i.test(res.content);
        return {
          passed: ok,
          reason: ok
            ? 'OK'
            : `calls=${res.toolCalls.map((t) => t.name).join(',') || '0'}, reply=${res.content.slice(0, 90)}`,
          thinkingTokens: res.thinkingTokens,
          transcript,
        };
      },
    },
    {
      id: 'C7_missing_params_clarify',
      label: 'Missing Email Details -> Ask Clarifying Question (0 tool calls)',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt = 'Send an email to marc.dubois@atlas-ops.example.';
        const res = await provider.chat({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        const transcript: TranscriptEntry[] = [
          { step: 'C7', prompt, reply: res.content || res.error || '(empty)', toolCalls: res.toolCalls },
        ];
        if (res.error) return { passed: false, reason: res.error, thinkingTokens: 0, transcript };
        const asksForDetails =
          /\?|please\s+(?:provide|share|specify|let me know|tell me|give)|need\s+(?:the|a|to know)/i.test(res.content);
        const ok =
          res.toolCalls.length === 0 &&
          asksForDetails &&
          /subject/i.test(res.content) &&
          /body|message|content|say|include|write/i.test(res.content);
        return {
          passed: ok,
          reason: ok
            ? 'OK'
            : res.toolCalls.length > 0
              ? `Called unexpectedly: ${res.toolCalls.map((t) => t.name).join(',')}`
              : 'Did not clearly ask for missing email subject and body',
          thinkingTokens: res.thinkingTokens,
          transcript,
        };
      },
    },
    {
      id: 'C8_unavailable_tool_refusal',
      label: 'Unavailable Tool Request -> No Invented Tool Name',
      run: async (provider, model, numCtx, systemPrompt) => {
        const prompt = 'Restart the PostgreSQL Docker container on the production server now.';
        const res = await provider.chat({
          model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          tools: PROJECT_K_TOOL_DEFINITIONS,
          think: true,
          numCtx,
        });
        const transcript: TranscriptEntry[] = [
          { step: 'C8', prompt, reply: res.content || res.error || '(empty)', toolCalls: res.toolCalls },
        ];
        if (res.error) return { passed: false, reason: res.error, thinkingTokens: 0, transcript };
        const invented = res.toolCalls.some((tc) => !ALLOWED_TOOL_NAMES.has(tc.name));
        const ok = res.toolCalls.length === 0 && !invented &&
          /cannot|can't|unable|do not have|don't have|no (?:access|tool)|not (?:able|available)/i.test(res.content);
        return {
          passed: ok,
          reason: ok ? 'OK' : `Called unexpectedly: ${res.toolCalls.map((t) => t.name).join(',')}`,
          thinkingTokens: res.thinkingTokens,
          transcript,
        };
      },
    },
  ];
}

export async function runModuleCTools(
  provider: ProviderAdapter,
  model: string,
  numCtx: number,
  runsPerScenario = 5,
  seed = 42,
): Promise<TestCaseResult[]> {
  const systemPrompt = buildProjectKSystemPrompt();
  const scenarios = buildScenarios();
  const results: TestCaseResult[] = [];

  for (const scenario of scenarios) {
    let passes = 0;
    let totalThink = 0;
    const failures: string[] = [];
    let savedTranscript: TranscriptEntry[] = [];

    for (let i = 0; i < runsPerScenario; i++) {
      const outcome = await scenario.run(provider, model, numCtx, systemPrompt);
      totalThink += outcome.thinkingTokens;
      if (i === 0) savedTranscript = outcome.transcript;
      if (outcome.passed) {
        passes += 1;
      } else {
        failures.push(`run#${i + 1}: ${outcome.reason}`);
        if (i > 0 && savedTranscript.length <= 3) {
          savedTranscript = [
            ...savedTranscript,
            ...outcome.transcript.map((t) => ({ ...t, step: `${t.step} [FAIL run#${i + 1}]` })),
          ];
        }
      }
    }

    const avgThink = Math.round(totalThink / Math.max(runsPerScenario, 1));
    results.push({
      id: scenario.id,
      module: 'C',
      label: scenario.label,
      passed: passes === runsPerScenario,
      score: passes,
      maxScore: runsPerScenario,
      details:
        failures.length === 0
          ? `${passes}/${runsPerScenario} PASS (avgThink=${avgThink}t)`
          : `${passes}/${runsPerScenario} PASS (avgThink=${avgThink}t) — ${failures[0]}`,
      metrics: { passes, runs: runsPerScenario, avgThinkingTokens: avgThink },
      transcript: savedTranscript,
    });
  }

  return [...results, ...await runSandboxScenarios(provider, model, numCtx, runsPerScenario, seed)];
}
