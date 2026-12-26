export type ProviderKind = 'lmstudio' | 'openai';

/** A saved connection to an AI server. API keys are kept separately in VS Code's SecretStorage. */
export interface ProviderProfile {
  id: string;
  name: string;
  kind: ProviderKind;
  baseUrl: string;
  model?: string;
  /** Manual context window in tokens. 0 / undefined = detect automatically. */
  contextWindowOverride?: number;
  /** Context window assumed when the server does not report one (set by provider presets). */
  assumedContextWindow?: number;
  /** Send the model's reasoning back as `reasoning_content` (required by DeepSeek and Z.ai when tools are used). */
  sendReasoning?: boolean;
  /** Preset the profile was created from (for hints in the UI). */
  preset?: string;
}

export type AgentMode = 'plan' | 'act' | 'chat';

/** A provider profile plus the model to use with it. */
export interface ModelSlot {
  profileId: string;
  model: string;
}

/** Which models are used for Act mode, Plan mode, and as the Act-mode fallback. */
export interface ModelSetup {
  act?: ModelSlot;
  plan?: ModelSlot;
  /** When false, Plan mode uses the Act model. */
  separatePlan: boolean;
  fallback?: ModelSlot;
  fallbackEnabled: boolean;
  /** Mistakes in a row before the fallback model takes over. */
  fallbackAfter: number;
}

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface SystemMessage {
  role: 'system';
  content: string;
}
export interface ImageAttachment {
  name: string;
  /** data:image/...;base64,... */
  dataUrl: string;
}

export interface UserMessage {
  role: 'user';
  content: string;
  /** Sent to vision models as OpenAI `image_url` content parts. */
  images?: ImageAttachment[];
}
export interface AssistantMessage {
  role: 'assistant';
  content: string;
  tool_calls?: ToolCall[];
  /** The model's reasoning; kept only for servers that need it sent back (wire field `reasoning_content`). */
  reasoning?: string;
}
export interface ToolMessage {
  role: 'tool';
  tool_call_id: string;
  content: string;
}
export type ChatMessage = SystemMessage | UserMessage | AssistantMessage | ToolMessage;

export interface ToolDefinition {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Prompt tokens served from the provider's cache (billed at the cached price). */
  cachedTokens?: number;
  /** Cost in USD as reported by the server (OpenRouter does this). */
  cost?: number;
}

export interface ModelInfo {
  id: string;
  /** LM Studio: whether the model is currently loaded in memory. */
  loaded?: boolean;
  /** Context length the server actually runs the model with (LM Studio loaded instance, vLLM max_model_len, ...). */
  loadedContext?: number;
  /** Maximum context the model supports. */
  maxContext?: number;
  /** Where the context information came from (shown to the user). */
  source?: string;
  /** Model type reported by the server (llm, vlm, embedding, ...). */
  type?: string;
  /** LM Studio: whether the model was trained for tool use. */
  toolUse?: boolean;
  /** LM Studio: whether the model accepts images. */
  vision?: boolean;
  /** Prices published by the provider in its model list (OpenRouter, LiteLLM), in USD per million tokens. */
  price?: { input: number; output: number; cachedInput?: number };
}

export type ContextSource = 'override' | 'loaded' | 'remembered' | 'learned' | 'server' | 'model-max' | 'preset' | 'default';

export interface ContextInfo {
  contextWindow: number;
  source: ContextSource;
  description: string;
}
