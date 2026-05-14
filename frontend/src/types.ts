// ─── Core Domain Types ────────────────────────────────────────────────────────

export type MessageRole = 'system' | 'user' | 'assistant' | 'tool';

export type CodingMode = 'none' | 'systems' | 'web';

export type MessagePart = 
  | { type: 'text'; content: string }
  | { type: 'tool_call'; tool_call: any; index: number };

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  timestamp: number;
  /** Token counts populated after the stream completes */
  usage?: UsageStats;
  tool_calls?: any[];
  tool_call_id?: string;
  name?: string;
  parts?: MessagePart[];
}

// ─── Model Configuration ───────────────────────────────────────────────────────

export interface ModelConfig {
  id: string;
  name: string;
  description: string | null;
  context_length: number;
  architecture: string | null;
  input_cost_per_1m: number;
  output_cost_per_1m: number;
  provider: string | null;
  is_available: boolean;
}

// ─── Usage / Cost Tracking ─────────────────────────────────────────────────────

export interface UsageStats {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Cumulative USD cost for this message pair */
  costUsd: number;
}

export interface SessionStats {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalCostUsd: number;
  messageCount: number;
}

// ─── Backend API Types ─────────────────────────────────────────────────────────

export interface BackendSession {
  id: number;
  name: string;
  model_id: string;
  system_prompt_type: string;
  system_prompt_text: string | null;
  created_at: string;
  updated_at: string;
  message_count: number;
}

export interface StreamDelta {
  content?: string;
}

export interface StreamChoice {
  index: number;
  delta: StreamDelta;
  finish_reason: string | null;
}

export interface StreamChunk {
  id: string;
  object: 'chat.completion.chunk';
  created: number;
  model: string;
  choices: StreamChoice[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
}
