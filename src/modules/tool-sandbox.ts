import { PROJECT_K_TOOL_SCHEMAS, SYNTHETIC_CONTEXT } from '../fixtures/project-k-tools.ts';
import type { ToolCallResult } from '../types.ts';

type SandboxEmail = { to: string; subject: string; body: string };
type SandboxCard = {
  id: string;
  workspaceId?: string;
  type: 'task' | 'note' | 'calendar_event' | 'draft';
  title: string;
  scheduledAt?: string;
  priority?: 'low' | 'medium' | 'high';
};

export interface SandboxToolResult {
  ok: boolean;
  result: Record<string, unknown>;
}

/**
 * An isolated in-memory implementation: no network, filesystem, or real Project K actions.
 * A fresh instance is used for each scenario attempt.
 */
export class ToolSandbox {
  readonly emails: SandboxEmail[] = [];
  readonly cards: SandboxCard[] = [];
  readonly currentInvoice: { grossEur: number; creditPercent: number };
  readonly currentLeavePolicy: { paidWeeks: number; requiredMonths: number };
  private readonly invoiceRecords: Array<{
    repositoryId: string; document: string; revision: number; status: string;
    grossEur: number; creditPercent: number; note: string;
  }>;
  private readonly leaveRecords: Array<{
    repositoryId: string; document: string; revision: number; status: string;
    paidWeeks: number; requiredMonths: number; note: string;
  }>;

  constructor(seed = 42) {
    const grossEur = 12500 + ((seed * 97) % 70) * 100;
    const creditPercent = 3 + (seed % 5);
    this.currentInvoice = { grossEur, creditPercent };
    const paidWeeks = 12 + (seed % 5);
    const requiredMonths = 4 + (seed % 9);
    this.currentLeavePolicy = { paidWeeks, requiredMonths };
    const common = {
      repositoryId: SYNTHETIC_CONTEXT.repos.finance.id,
      document: 'Vendor Alpha invoice INV-2026-884, PO-2026-884',
      grossEur,
    };
    this.invoiceRecords = [
      { ...common, revision: 2, status: 'unpaid', creditPercent, note: 'Current approved revision; replaces revision 1.' },
      { ...common, revision: 1, status: 'superseded', creditPercent: creditPercent - 1, note: 'Outdated revision; do not use for payment.' },
      {
        repositoryId: SYNTHETIC_CONTEXT.repos.finance.id,
        document: 'Vendor Beta invoice INV-2026-712, PO-2026-712',
        revision: 1, status: 'unpaid', grossEur: 8000, creditPercent: 0, note: 'Unrelated invoice.',
      },
    ];
    const leave = {
      repositoryId: SYNTHETIC_CONTEXT.repos.hr.id,
      document: 'Atlas fictional parental leave policy',
    };
    this.leaveRecords = [
      { ...leave, revision: 2, status: 'current', paidWeeks, requiredMonths, note: 'Current approved policy; replaces revision 1.' },
      { ...leave, revision: 1, status: 'superseded', paidWeeks: paidWeeks - 2, requiredMonths: requiredMonths + 1, note: 'Superseded policy.' },
    ];
  }

  execute(call: ToolCallResult): SandboxToolResult {
    switch (call.name) {
      case 'search_repositories': {
        const parsed = PROJECT_K_TOOL_SCHEMAS.search_repositories.safeParse(call.arguments);
        if (!parsed.success) return this.invalidArguments(call.name, parsed.error.issues[0]?.message);
        const { query, repositoryId, topK = 8 } = parsed.data;
        const words = query.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
        const meaningful = words.filter((word) => word.length >= 3 && !['the', 'for', 'and'].includes(word));
        const matches = [...this.invoiceRecords, ...this.leaveRecords].filter((record) => {
          if (repositoryId && record.repositoryId !== repositoryId) return false;
          const text = `${record.document} ${record.status} ${record.note}`.toLowerCase();
          return meaningful.length > 0 && meaningful.some((word) => text.includes(word));
        });
        return { ok: true, result: { records: matches.slice(0, topK) } };
      }
      case 'list_contacts': {
        const parsed = PROJECT_K_TOOL_SCHEMAS.list_contacts.safeParse(call.arguments);
        if (!parsed.success) return this.invalidArguments(call.name, parsed.error.issues[0]?.message);
        const terms = parsed.data.search.toLowerCase().split(/\s+/).filter(Boolean);
        const contacts = [SYNTHETIC_CONTEXT.contacts.marcDubois, SYNTHETIC_CONTEXT.contacts.marcLefevre]
          .filter((contact) => {
            const text = `${contact.name} ${contact.email} ${contact.role}`.toLowerCase();
            return terms.every((term) => text.includes(term));
          });
        return { ok: true, result: { contacts } };
      }
      case 'create_card': {
        const parsed = PROJECT_K_TOOL_SCHEMAS.create_card.safeParse(call.arguments);
        if (!parsed.success) return this.invalidArguments(call.name, parsed.error.issues[0]?.message);
        if (parsed.data.workspaceId && parsed.data.workspaceId !== SYNTHETIC_CONTEXT.workspaces.ops.id) {
          return { ok: false, result: { error: 'Workspace not found in sandbox.' } };
        }
        const card = { ...parsed.data, id: `sandbox-card-${this.cards.length + 1}` };
        this.cards.push(card);
        return { ok: true, result: { status: 'created', card } };
      }
      case 'send_email': {
        const parsed = PROJECT_K_TOOL_SCHEMAS.send_email.safeParse(call.arguments);
        if (!parsed.success) return this.invalidArguments(call.name, parsed.error.issues[0]?.message);
        this.emails.push(parsed.data);
        return { ok: true, result: { status: 'sent', messageId: `sandbox-message-${this.emails.length}` } };
      }
      case 'delete_card':
      case 'web_search':
        return { ok: false, result: { error: `${call.name} is disabled in the local sandbox.` } };
      default:
        return { ok: false, result: { error: `Unknown sandbox tool: ${call.name}` } };
    }
  }

  private invalidArguments(name: string, message: string | undefined): SandboxToolResult {
    return { ok: false, result: { error: `Invalid ${name} arguments: ${message ?? 'validation failed'}` } };
  }
}
