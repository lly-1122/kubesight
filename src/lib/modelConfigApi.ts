import { BRAND } from '../config/brand.ts';
import type { AgentResponse } from '../types/kagent.ts';

export type ModelProviderType =
  | 'OpenAI'
  | 'Anthropic'
  | 'Gemini'
  | 'Ollama'
  | 'AzureOpenAI';

export interface ModelConfigSpec {
  model: string;
  provider: ModelProviderType | string;
  apiKeySecret?: string;
  apiKeySecretKey?: string;
  openAI?: {
    baseUrl?: string;
    apiFormat?: string;
    organization?: string;
    temperature?: number;
    maxTokens?: number;
  };
  anthropic?: {
    baseUrl?: string;
    maxTokens?: number;
  };
  gemini?: {
    baseUrl?: string;
  };
  ollama?: {
    host?: string;
  };
  azureOpenAI?: {
    azureEndpoint?: string;
    apiVersion?: string;
    azureDeployment?: string;
  };
}

export interface ModelConfigItem {
  ref: string;
  spec: ModelConfigSpec;
  status?: {
    conditions?: Array<{
      type: string;
      status: string;
      reason?: string;
      message?: string;
      lastTransitionTime?: string;
    }>;
    observedGeneration?: number;
    secretHash?: string;
  };
}

export interface ProviderPreset {
  id: string;
  label: string;
  badge: string;
  provider: ModelProviderType;
  baseUrl: string;
  defaultModel: string;
  suggestedModels: string[];
  needsApiKey: boolean;
  placeholderKey: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek 官方',
    badge: '国内直连',
    provider: 'OpenAI',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    suggestedModels: ['deepseek-chat', 'deepseek-reasoner'],
    needsApiKey: true,
    placeholderKey: 'sk-...',
  },
  {
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    badge: '聚合高速',
    provider: 'OpenAI',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    suggestedModels: [
      'deepseek-ai/DeepSeek-V3',
      'Qwen/Qwen2.5-72B-Instruct',
      'deepseek-ai/DeepSeek-R1',
    ],
    needsApiKey: true,
    placeholderKey: 'sk-...',
  },
  {
    id: 'dashscope',
    label: '通义千问 DashScope',
    badge: '阿里云',
    provider: 'OpenAI',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    suggestedModels: ['qwen-plus', 'qwen-max', 'qwen-turbo'],
    needsApiKey: true,
    placeholderKey: 'sk-...',
  },
  {
    id: 'openai',
    label: 'OpenAI / 兼容网关',
    badge: '通用协议',
    provider: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o',
    suggestedModels: ['gpt-4o', 'gpt-4.1-mini', 'gpt-4.1'],
    needsApiKey: true,
    placeholderKey: 'sk-...',
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    badge: 'Claude',
    provider: 'Anthropic',
    baseUrl: '',
    defaultModel: 'claude-sonnet-4-5',
    suggestedModels: ['claude-sonnet-4-5', 'claude-3-7-sonnet-latest'],
    needsApiKey: true,
    placeholderKey: 'sk-ant-...',
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    badge: 'Gemini',
    provider: 'Gemini',
    baseUrl: '',
    defaultModel: 'gemini-2.5-flash',
    suggestedModels: ['gemini-2.5-flash', 'gemini-2.5-pro'],
    needsApiKey: true,
    placeholderKey: 'AIza...',
  },
  {
    id: 'ollama',
    label: 'Ollama 本地模型',
    badge: '免密本地',
    provider: 'Ollama',
    baseUrl: 'http://host.k3d.internal:11434',
    defaultModel: 'qwen2.5:14b',
    suggestedModels: ['qwen2.5:14b', 'llama3.1:8b', 'deepseek-r1:14b'],
    needsApiKey: false,
    placeholderKey: '本地运行无需 API Key',
  },
];

function headers(extra?: Record<string, string>): Record<string, string> {
  return {
    'X-User-Id': BRAND.defaultUserId,
    ...extra,
  };
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...headers(),
      ...(init?.headers as Record<string, string> | undefined),
    },
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let msg = text;
    try {
      const parsed = JSON.parse(text) as { message?: string; error?: string };
      msg = parsed.message || parsed.error || text;
    } catch {
      // keep raw text
    }
    throw new Error(msg || `HTTP ${res.status} ${res.statusText}`);
  }
  if (!text) return {} as T;
  const json = JSON.parse(text) as { error?: boolean | string; message?: string; data?: T };
  if (json && typeof json === 'object' && json.error) {
    throw new Error(
      typeof json.error === 'string' ? json.error : json.message || '模型配置操作失败',
    );
  }
  return (json?.data !== undefined ? json.data : (json as unknown)) as T;
}

export function splitModelRef(ref: string): { namespace: string; name: string } {
  const idx = ref.indexOf('/');
  if (idx < 0) return { namespace: 'kagent', name: ref };
  return {
    namespace: ref.slice(0, idx) || 'kagent',
    name: ref.slice(idx + 1),
  };
}

export function buildModelConfigSpec(input: {
  provider: ModelProviderType | string;
  model: string;
  baseUrl?: string;
  existingSpec?: ModelConfigSpec;
}): ModelConfigSpec {
  const provider = input.provider || 'OpenAI';
  const model = input.model.trim();
  const baseUrl = (input.baseUrl || '').trim();

  const spec: ModelConfigSpec = {
    provider,
    model,
  };

  if (input.existingSpec?.apiKeySecret) {
    spec.apiKeySecret = input.existingSpec.apiKeySecret;
  }
  if (input.existingSpec?.apiKeySecretKey) {
    spec.apiKeySecretKey = input.existingSpec.apiKeySecretKey;
  }

  switch (provider) {
    case 'OpenAI': {
      spec.openAI = {
        ...(input.existingSpec?.openAI || {}),
      };
      if (baseUrl) {
        spec.openAI.baseUrl = baseUrl;
        if (!spec.openAI.apiFormat) {
          spec.openAI.apiFormat = 'chatCompletions';
        }
      } else {
        delete spec.openAI.baseUrl;
      }
      break;
    }
    case 'Anthropic': {
      spec.anthropic = {
        ...(input.existingSpec?.anthropic || {}),
      };
      if (baseUrl) {
        spec.anthropic.baseUrl = baseUrl;
      } else {
        delete spec.anthropic.baseUrl;
      }
      break;
    }
    case 'Gemini': {
      spec.gemini = {
        ...(input.existingSpec?.gemini || {}),
      };
      if (baseUrl) {
        spec.gemini.baseUrl = baseUrl;
      } else {
        delete spec.gemini.baseUrl;
      }
      break;
    }
    case 'Ollama': {
      spec.ollama = {
        ...(input.existingSpec?.ollama || {}),
      };
      if (baseUrl) {
        spec.ollama.host = baseUrl;
      } else {
        delete spec.ollama.host;
      }
      break;
    }
    case 'AzureOpenAI': {
      spec.azureOpenAI = {
        ...(input.existingSpec?.azureOpenAI || {}),
        ...(baseUrl ? { azureEndpoint: baseUrl } : {}),
      };
      break;
    }
    default: {
      spec.openAI = baseUrl ? { baseUrl } : {};
      break;
    }
  }

  return spec;
}

export function extractModelBaseUrl(spec?: ModelConfigSpec): string {
  if (!spec) return '';
  return (
    spec.openAI?.baseUrl ||
    spec.anthropic?.baseUrl ||
    spec.gemini?.baseUrl ||
    spec.ollama?.host ||
    spec.azureOpenAI?.azureEndpoint ||
    ''
  );
}

export async function listModelConfigs(): Promise<ModelConfigItem[]> {
  const data = await requestJson<ModelConfigItem[]>('/api/modelconfigs');
  return Array.isArray(data) ? data : [];
}

export async function updateModelConfig(
  ref: string,
  payload: {
    apiKey?: string | null;
    spec: ModelConfigSpec;
  },
): Promise<ModelConfigItem> {
  const { namespace, name } = splitModelRef(ref);
  return requestJson<ModelConfigItem>(
    `/api/modelconfigs/${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        apiKey: payload.apiKey && payload.apiKey.trim() ? payload.apiKey.trim() : null,
        spec: payload.spec,
      }),
    },
  );
}

export async function createModelConfig(payload: {
  namespace?: string;
  name: string;
  apiKey?: string;
  spec: ModelConfigSpec;
}): Promise<ModelConfigItem> {
  const ns = (payload.namespace || 'kagent').trim();
  const cleanName = payload.name.trim();
  return requestJson<ModelConfigItem>('/api/modelconfigs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ref: `${ns}/${cleanName}`,
      apiKey: payload.apiKey && payload.apiKey.trim() ? payload.apiKey.trim() : undefined,
      spec: payload.spec,
    }),
  });
}

export async function bindAgentModelConfig(
  agentResponse: AgentResponse,
  modelConfigName: string,
): Promise<void> {
  const meta = agentResponse.agent?.metadata;
  const spec = agentResponse.agent?.spec;
  if (!meta?.name || !spec?.declarative) {
    throw new Error('仅支持为 Declarative 类型智能体切换模型配置');
  }
  const cleanModelName = splitModelRef(modelConfigName).name;
  const nextBody = {
    metadata: {
      name: meta.name,
      namespace: meta.namespace || 'kagent',
    },
    spec: {
      ...spec,
      declarative: {
        ...spec.declarative,
        modelConfig: cleanModelName,
      },
    },
  };

  await requestJson<unknown>('/api/agents', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(nextBody),
  });
}
