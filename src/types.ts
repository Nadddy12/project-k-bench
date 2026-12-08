/**
 * Shared TypeScript types for Project K Benchmark Harness (project-k-bench).
 *
 * Designed so every provider (local Ollama now, Cloud BYOK Gemini/OpenAI in Stage 5)
 * returns the exact same telemetry & tool-call shape for apples-to-apples grading.
 */

export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

export interface ToolFunctionSpec {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolDefinition {
  type: 'function';
  function: ToolFunctionSpec;
}

export interface ToolCallResult {
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  images?: string[];
  tool_calls?: Array<{
    function: {
      name: string;
      arguments: Record<string, unknown>;
    };
  }>;
  tool_name?: string;
}

export interface ProviderChatOptions {
  model: string;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  think?: boolean;
  numCtx?: number;
  numPredict?: number;
  temperature?: number;
  seed?: number;
  keepAlive?: string | number;
  timeoutMs?: number;
  /** Optional soft thinking-token warning limit (default 2000). */
  thinkingBloatLimit?: number;
}

export interface ProviderChatResponse {
  content: string;
  thinking: string;
  toolCalls: ToolCallResult[];
  /** Approximate count of thinking tokens (measured from streaming chunks when available). */
  thinkingTokens: number;
  thinkingBloatFlag: boolean;
  /** Ollama native nanosecond telemetry converted to seconds/tokens. */
  loadDurationSec: number;
  promptEvalCount: number;
  promptEvalDurationSec: number;
  prefillTokPerSec: number;
  evalCount: number;
  evalDurationSec: number;
  genTokPerSec: number;
  /** Wall-clock time from request start to first non-empty token (or completion if non-streaming). */
  ttftSec: number;
  wallTimeSec: number;
  error?: string;
}

export interface HardwareSnapshot {
  vramUsedMiB: number | null;
  vramTotalMiB: number | null;
  ramUsedGiB: number | null;
  ramTotalGiB: number | null;
  ramAvailGiB: number | null;
  gpuUtilAvgPercent: number | null;
  gpuUtilPeakPercent: number | null;
  cpuUtilAvgPercent: number | null;
  cpuUtilPeakPercent: number | null;
  sampleCount: number;
  sampleIntervalSeconds: number;
  sampleDurationSeconds: number;
  measurementWindow: 'full_run' | 'snapshot' | 'disabled' | 'unavailable';
  telemetryStatus: 'available' | 'partial' | 'disabled' | 'unavailable';
}

export interface ProviderAdapter {
  readonly name: string;
  chat(options: ProviderChatOptions): Promise<ProviderChatResponse>;
  unload(model: string): Promise<void>;
  embed?(model: string, input: string, numThread?: number): Promise<number>;
}

export interface TranscriptEntry {
  step: string;
  prompt: string;
  reply: string;
  toolCalls?: ToolCallResult[];
  toolResults?: Array<{ name: string; ok: boolean; result: Record<string, unknown> }>;
  thinking?: string;
}

export interface TestCaseResult {
  id: string;
  module: 'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H' | 'I';
  label: string;
  passed: boolean;
  skipped?: boolean;
  score: number;
  maxScore: number;
  details: string;
  metrics?: Record<string, number | string | boolean | null>;
  transcript?: TranscriptEntry[];
}

export interface GateCheck {
  gate: string;
  threshold: string;
  actual: string;
  passed: boolean;
}

export type BenchmarkTier = 0 | 1 | 2 | 3 | 'all';

export interface ModelRunSummary {
  model: string;
  kvCache: string;
  tier: BenchmarkTier;
  status: 'PASS' | 'FAIL' | 'INCOMPLETE';
  runConfig: {
    seed: number;
    numCtx: number;
    toolRuns: number | null;
    contexts: number[];
    kvCacheLabel: string;
  };
  hardware?: HardwareSnapshot;
  cases: TestCaseResult[];
  gates: GateCheck[];
  allGatesPassed: boolean;
  startedAt: string;
  finishedAt: string;
}
