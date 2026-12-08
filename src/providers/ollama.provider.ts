import { DEFAULT_INFERENCE, THINKING_BLOAT_TOKEN_LIMIT } from '../config.ts';
import type {
  ProviderAdapter,
  ProviderChatOptions,
  ProviderChatResponse,
  ToolCallResult,
} from '../types.ts';

interface OllamaStreamChunk {
  message?: {
    role?: string;
    content?: string;
    thinking?: string;
    tool_calls?: Array<{
      function?: {
        name?: string;
        arguments?: Record<string, unknown> | string;
      };
    }>;
  };
  done?: boolean;
  load_duration?: number;
  prompt_eval_count?: number;
  prompt_eval_duration?: number;
  eval_count?: number;
  eval_duration?: number;
  error?: string;
}

/**
 * Direct Ollama HTTP adapter (/api/chat streaming + /api/embed + unload).
 *
 * Uses streaming NDJSON so we capture true Time-To-First-Token (TTFT)
 * and count thinking chunks separately from final content/tool calls.
 */
export class OllamaProvider implements ProviderAdapter {
  public readonly name = 'ollama';
  private readonly baseUrl: string;
  private readonly defaultTimeoutMs: number;

  constructor(
    baseUrl = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434',
    defaultTimeoutMs: number = DEFAULT_INFERENCE.timeoutMs,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.defaultTimeoutMs = defaultTimeoutMs;
  }

  async chat(opts: ProviderChatOptions): Promise<ProviderChatResponse> {
    const t0 = performance.now();
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const bloatLimit = opts.thinkingBloatLimit ?? THINKING_BLOAT_TOKEN_LIMIT;

    const body: Record<string, unknown> = {
      model: opts.model,
      messages: opts.messages,
      stream: true,
      keep_alive: opts.keepAlive ?? DEFAULT_INFERENCE.keepAliveWarm,
      options: {
        num_ctx: opts.numCtx ?? DEFAULT_INFERENCE.numCtx,
        num_predict: opts.numPredict ?? DEFAULT_INFERENCE.numPredict,
        temperature: opts.temperature ?? DEFAULT_INFERENCE.temperature,
        seed: opts.seed ?? DEFAULT_INFERENCE.seed,
      },
    };

    if (opts.tools && opts.tools.length > 0) {
      body.tools = opts.tools;
    }
    if (opts.think !== undefined) {
      body.think = opts.think;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let content = '';
    let thinking = '';
    let thinkingTokens = 0;
    const toolCalls: ToolCallResult[] = [];
    let firstTokenMs: number | null = null;
    let finalChunk: OllamaStreamChunk | null = null;

    try {
      const res = await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        return this.errorResponse(`HTTP ${res.status}: ${errText.slice(0, 300)}`, t0);
      }

      if (!res.body) {
        return this.errorResponse('Empty response body from Ollama', t0);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let nlIdx = buffer.indexOf('\n');
        while (nlIdx !== -1) {
          const line = buffer.slice(0, nlIdx).trim();
          buffer = buffer.slice(nlIdx + 1);
          nlIdx = buffer.indexOf('\n');

          if (!line) continue;
          const chunk = JSON.parse(line) as OllamaStreamChunk;
          if (chunk.error) {
            return this.errorResponse(chunk.error, t0);
          }

          const msg = chunk.message;
          if (msg) {
            if (msg.thinking) {
              if (firstTokenMs === null) firstTokenMs = performance.now() - t0;
              thinking += msg.thinking;
              thinkingTokens += 1;
            }
            if (msg.content) {
              if (firstTokenMs === null) firstTokenMs = performance.now() - t0;
              content += msg.content;
            }
            if (msg.tool_calls && msg.tool_calls.length > 0) {
              if (firstTokenMs === null) firstTokenMs = performance.now() - t0;
              for (const tc of msg.tool_calls) {
                const name = tc.function?.name;
                if (!name) continue;
                let parsedArgs: Record<string, unknown> = {};
                const rawArgs = tc.function?.arguments;
                if (typeof rawArgs === 'string') {
                  try {
                    parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
                  } catch {
                    parsedArgs = { _rawInvalidJson: rawArgs };
                  }
                } else if (rawArgs && typeof rawArgs === 'object') {
                  parsedArgs = rawArgs;
                }
                toolCalls.push({ name, arguments: parsedArgs });
              }
            }
          }

          if (chunk.done) {
            finalChunk = chunk;
          }
        }
      }

      const wallTimeSec = (performance.now() - t0) / 1000;
      const loadDurationSec = (finalChunk?.load_duration ?? 0) / 1e9;
      const promptEvalCount = finalChunk?.prompt_eval_count ?? 0;
      const promptEvalDurationSec = (finalChunk?.prompt_eval_duration ?? 0) / 1e9;
      const evalCount = finalChunk?.eval_count ?? 0;
      const evalDurationSec = (finalChunk?.eval_duration ?? 0) / 1e9;

      const prefillTokPerSec =
        promptEvalDurationSec > 0 ? promptEvalCount / promptEvalDurationSec : 0;
      const genTokPerSec = evalDurationSec > 0 ? evalCount / evalDurationSec : 0;
      const ttftSec = firstTokenMs !== null ? firstTokenMs / 1000 : wallTimeSec;

      return {
        content: content.trim(),
        thinking: thinking.trim(),
        toolCalls,
        thinkingTokens,
        thinkingBloatFlag: thinkingTokens > bloatLimit,
        loadDurationSec,
        promptEvalCount,
        promptEvalDurationSec,
        prefillTokPerSec,
        evalCount,
        evalDurationSec,
        genTokPerSec,
        ttftSec,
        wallTimeSec,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return this.errorResponse(`TIMEOUT after ${Math.round(timeoutMs / 1000)}s`, t0);
      }
      const msg = err instanceof Error ? err.message : String(err);
      return this.errorResponse(msg, t0);
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Runs a CPU-pinned bge-m3 embedding call (num_gpu: 0, num_thread: 4)
   * matching Project K production behavior to simulate realistic CPU contention.
   */
  async embed(model: string, input: string, numThread = 4): Promise<number> {
    const t0 = performance.now();
    const res = await fetch(`${this.baseUrl}/api/embed`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        input,
        keep_alive: '5m',
        options: { num_gpu: 0, num_thread: numThread },
      }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) {
      throw new Error(`Embed HTTP ${res.status}`);
    }
    await res.json();
    return (performance.now() - t0) / 1000;
  }

  async unload(model: string): Promise<void> {
    try {
      await fetch(`${this.baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, keep_alive: 0 }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      // Best-effort unload
    }
  }

  private errorResponse(error: string, t0: number): ProviderChatResponse {
    const wallTimeSec = (performance.now() - t0) / 1000;
    return {
      content: '',
      thinking: '',
      toolCalls: [],
      thinkingTokens: 0,
      thinkingBloatFlag: false,
      loadDurationSec: 0,
      promptEvalCount: 0,
      promptEvalDurationSec: 0,
      prefillTokPerSec: 0,
      evalCount: 0,
      evalDurationSec: 0,
      genTokPerSec: 0,
      ttftSec: wallTimeSec,
      wallTimeSec,
      error,
    };
  }
}
