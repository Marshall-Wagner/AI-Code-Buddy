import { ProviderKind } from './types';

/**
 * Ready-made connection settings for common providers. All of them use the OpenAI-compatible
 * chat completions API; the presets only fill in the address and provider quirks.
 */
export interface ProviderPreset {
  id: string;
  label: string;
  kind: ProviderKind;
  baseUrl: string;
  /** Assumed when the server's model list does not report a context size. */
  assumedContextWindow?: number;
  /** The provider requires the model's reasoning to be sent back with tool calls. */
  sendReasoning?: boolean;
  keyUrl?: string;
  note: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'lmstudio',
    label: 'LM Studio (local)',
    kind: 'lmstudio',
    baseUrl: 'http://localhost:1234/v1',
    note: 'Runs models on your computer. An API key is only needed if authentication is enabled in LM Studio.',
  },
  {
    id: 'openai',
    label: 'OpenAI (ChatGPT models via the API)',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    assumedContextWindow: 128_000,
    keyUrl: 'https://platform.openai.com/api-keys',
    note: 'Needs an OpenAI API key. API usage is billed per token, separately from a ChatGPT Plus or Pro subscription.',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com',
    assumedContextWindow: 1_000_000,
    sendReasoning: true,
    keyUrl: 'https://platform.deepseek.com/api_keys',
    note: 'Needs a DeepSeek API key (pay-as-you-go). Models such as deepseek-flash and deepseek-v4-pro have a 1M-token context; lower the context window below to cap the cost of each request.',
  },
  {
    id: 'zai',
    label: 'Z.ai GLM (pay-as-you-go API)',
    kind: 'openai',
    baseUrl: 'https://api.z.ai/api/paas/v4',
    assumedContextWindow: 128_000,
    sendReasoning: true,
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    note: 'Needs a Z.ai API key with API balance. For a GLM Coding Plan subscription, use the "Z.ai GLM Coding Plan" preset instead.',
  },
  {
    id: 'zai-coding',
    label: 'Z.ai GLM Coding Plan (subscription)',
    kind: 'openai',
    baseUrl: 'https://api.z.ai/api/coding/paas/v4',
    assumedContextWindow: 128_000,
    sendReasoning: true,
    keyUrl: 'https://z.ai/manage-apikey/apikey-list',
    note: 'Uses your GLM Coding Plan quota through the dedicated coding endpoint (Z.ai supports the plan in coding tools such as Cline). Use an API key from the same Z.ai account.',
  },
  {
    id: 'custom',
    label: 'Other OpenAI-compatible server',
    kind: 'openai',
    baseUrl: '',
    note: 'vLLM, llama.cpp, Ollama, OpenRouter, LiteLLM and others. Enter the base URL including /v1.',
  },
];

export function findPreset(id: string | undefined): ProviderPreset | undefined {
  return id ? PROVIDER_PRESETS.find((p) => p.id === id) : undefined;
}
