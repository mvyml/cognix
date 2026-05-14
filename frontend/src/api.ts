import type {
  ChatMessage,
  ModelConfig,
  SessionStats,
  UsageStats,
  BackendSession,
} from './types';

const API_BASE = `http://127.0.0.1:8000/api`;

// ─── Cost & Stats Helpers ───────────────────────────────────────────────────────

export function buildSessionStats(messages: ChatMessage[]): SessionStats {
  return messages
    .filter((m) => m.usage)
    .reduce<SessionStats>(
      (acc, m) => {
        const u = m.usage!;
        return {
          totalPromptTokens: acc.totalPromptTokens + u.promptTokens,
          totalCompletionTokens: acc.totalCompletionTokens + u.completionTokens,
          totalTokens: acc.totalTokens + u.totalTokens,
          totalCostUsd: acc.totalCostUsd + u.costUsd,
          messageCount: acc.messageCount + 1,
        };
      },
      {
        totalPromptTokens: 0,
        totalCompletionTokens: 0,
        totalTokens: 0,
        totalCostUsd: 0,
        messageCount: 0,
      }
    );
}

// ─── Model Discovery ────────────────────────────────────────────────────────────

export async function fetchModels(apiKey?: string): Promise<ModelConfig[]> {
  const headers: Record<string, string> = {};
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const response = await fetch(`${API_BASE}/models`, { headers });
  if (!response.ok) throw new Error('Failed to fetch models from backend');
  return response.json();
}

// ─── Session Management ─────────────────────────────────────────────────────────

export async function createSession(data: {
  name: string;
  model_id: string;
  system_prompt_type: string;
  system_prompt_text?: string;
}): Promise<BackendSession> {
  const response = await fetch(`${API_BASE}/sessions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  if (!response.ok) throw new Error('Failed to create session');
  return response.json();
}

export async function fetchSessions(): Promise<BackendSession[]> {
  const response = await fetch(`${API_BASE}/sessions`);
  if (!response.ok) throw new Error('Failed to fetch sessions');
  return response.json();
}

export async function fetchSessionMessages(sessionId: number): Promise<{ session: BackendSession; messages: any[] }> {
  const response = await fetch(`${API_BASE}/sessions/${sessionId}`);
  if (!response.ok) throw new Error('Failed to fetch session messages');
  return response.json();
}

export async function deleteSession(sessionId: number): Promise<void> {
  const response = await fetch(`${API_BASE}/sessions/${sessionId}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw new Error('Failed to delete session');
}


// ─── Stream Processor ──────────────────────────────────────────────────────────

export async function streamChat(
  apiKey: string | null,
  modelId: string,
  messages: Array<{ role: 'system' | 'user' | 'assistant' | 'tool'; content: string | null; tool_call_id?: string; name?: string; tool_calls?: any[] }>,
  onDelta: (text: string) => void,
  onUsage: (usage: UsageStats) => void,
  signal: AbortSignal,
  sessionId?: number,
  onToolCall?: (toolCall: any) => void
): Promise<void> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (apiKey) headers['Authorization'] = `Bearer ${apiKey}`;

  const response = await fetch(`${API_BASE}/stream`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelId,
      messages,
      session_id: sessionId,
      temperature: 0.7,
    }),
    signal,
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Backend error ${response.status}: ${errText}`);
  }

  if (!response.body) throw new Error('No response body from backend.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  let currentEvent = 'message';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === 'data: [DONE]') continue;

      if (trimmed.startsWith('event: ')) {
        currentEvent = trimmed.slice(7);
        continue;
      }

      if (trimmed.startsWith('data: ')) {
        const jsonStr = trimmed.slice(6);
        try {
          const chunk = JSON.parse(jsonStr);

          if (chunk.error) {
            throw new Error(typeof chunk.error === 'string' ? chunk.error : JSON.stringify(chunk.error));
          }

          if (currentEvent === 'turn_start') {
            onDelta?.('', true);
          } else {
            const choice = chunk.choices?.[0];
            const delta = choice?.delta;
            
            if (delta?.content) {
              onDelta(delta.content);
            }

            if (delta?.tool_calls && onToolCall) {
              for (const tc of delta.tool_calls) {
                onToolCall(tc);
              }
            }

            if (chunk.usage) {
              onUsage({
                promptTokens: chunk.usage.prompt_tokens,
                completionTokens: chunk.usage.completion_tokens,
                totalTokens: chunk.usage.total_tokens,
                costUsd: 0,
              });
            }
          }
          
          // Reset event type for next data chunk unless an event: line specifies otherwise
          currentEvent = 'message';
        } catch (err) {
          if (err instanceof SyntaxError) continue;
          throw err;
        }
      }
    }
  }
}

export async function fetchSettings(): Promise<Record<string, string>> {
  const res = await fetch(`${API_BASE}/settings`);
  if (!res.ok) throw new Error('Failed to fetch settings');
  return res.json();
}

export async function updateSettings(settings: Record<string, string>): Promise<{ status: string }> {
  const res = await fetch(`${API_BASE}/settings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ settings }),
  });
  if (!res.ok) throw new Error('Failed to update settings');
  return res.json();
}
