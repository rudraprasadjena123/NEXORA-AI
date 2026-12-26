export type ProviderKey = 'gemini' | 'groq' | 'openrouter' | 'ollama' | 'openai' | 'anthropic';

export type TaskCategory =
  | 'general'
  | 'coding'
  | 'education'
  | 'writing'
  | 'summarization'
  | 'reasoning';

export type ProviderHealthStatus = 'HEALTHY' | 'UNCONFIGURED' | 'UNAVAILABLE' | 'DEGRADED';

export interface ModelInfo {
  id: string;
  provider: ProviderKey;
  displayName: string;
  contextWindow: number;
  capabilities: TaskCategory[];
  supportsStreaming: boolean;
  configured: boolean;
  tier?: 'free-builtin' | 'free-key' | 'local-free' | 'api-key';
  speedHint?: string;
}

export interface ProviderRequest {
  model: string;
  prompt: string;
  systemInstruction?: string;
  taskCategory: TaskCategory;
  timeoutMs: number;
}

export interface ProviderResponse {
  modelId: string;
  provider: ProviderKey;
  modelDisplayName: string;
  status: 'SUCCESS' | 'TIMEOUT' | 'RATE_LIMITED' | 'UNCONFIGURED' | 'ERROR';
  text?: string;
  errorCode?: string;
  errorMessage?: string;
  latencyMs: number;
  inputTokens?: number;
  outputTokens?: number;
}

export interface ProviderHealth {
  provider: ProviderKey;
  displayName: string;
  status: ProviderHealthStatus;
  detail: string;
  models: ModelInfo[];
}

export interface AIProvider {
  readonly providerKey: ProviderKey;
  readonly displayName: string;
  listModels(): ModelInfo[];
  checkAvailability(): Promise<ProviderHealth>;
  generate(request: ProviderRequest): Promise<ProviderResponse>;
  generateStream?(
    request: ProviderRequest,
    onDelta: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<ProviderResponse>;
}
