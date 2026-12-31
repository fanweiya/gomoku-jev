export interface ProviderPreset {
  id: string;
  name: string;
  shortName: string;
  endpoint: string;
  defaultModel: string;
  models: string[];
  websiteUrl?: string;
  customHeaders: Record<string, string>;
  notes?: string;
}

export const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'typesafe',
    name: 'TypeSafe Jev (官方原版通道)',
    shortName: 'TypeSafe',
    endpoint: 'https://api.typesafe.ai/v1/systemone',
    defaultModel: 'jev-preview',
    models: ['jev-preview', 'jev-latest', 'jev-1.14.0'],
    websiteUrl: 'https://console.typesafe.ai',
    customHeaders: {
      'TypeSafe-Danger-Zone-Images': 'true',
    },
    notes: '官方原版通道，已配置专用请求头。',
  },
  {
    id: 'subq',
    name: 'SubQ (System One)',
    shortName: 'SubQ',
    endpoint: 'https://api.subq.ai/v1/systemone',
    defaultModel: 'subq-snap-1.2',
    models: ['subq-snap-1.2'],
    websiteUrl: 'https://subq.ai',
    customHeaders: {},
    notes: 'SubQ 平台 System One 接口。',
  },
  {
    id: 'codiv',
    name: 'Codiv OpenJev (开源权重通道)',
    shortName: 'Codiv',
    endpoint: 'https://api.codiv.ai/v1/systemone',
    defaultModel: 'openjev-latest',
    models: ['openjev-latest', 'openjev-0.1'],
    websiteUrl: 'https://codiv.ai',
    customHeaders: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
    },
    notes: '开源权重通道，已设置浏览器 User-Agent。',
  },
  {
    id: 'cf-clef',
    name: 'Cloudflare Workers AI Clef (边缘计算兜底)',
    shortName: 'CF Clef',
    endpoint: 'https://api.cloudflare.com/client/v4/accounts/b9b1998c78f49ed2e0db3ab8e868ff85/ai/run/@cf/cloudflare/clef-flash',
    defaultModel: 'clef-flash',
    models: ['clef-flash', 'clef', 'clef-omni'],
    websiteUrl: 'https://dash.cloudflare.com/?to=/:account/ai/workers-ai',
    customHeaders: {},
    notes: 'Cloudflare Workers AI 边缘计算通道。',
  },
  {
    id: 'meragpt',
    name: 'MeraGPT',
    shortName: 'MeraGPT',
    endpoint: 'https://meragpt.com/v1/systemone',
    defaultModel: 'meragpt-latest',
    models: ['meragpt-latest', 'default'],
    websiteUrl: 'https://meragpt.com',
    customHeaders: {},
    notes: 'MeraGPT System One 接口。',
  },
  {
    id: 'nace',
    name: 'Nace AI',
    shortName: 'Nace AI',
    endpoint: 'https://console.nace.ai/v1/systemone',
    defaultModel: 'nace-latest',
    models: ['nace-latest', 'default'],
    websiteUrl: 'https://console.nace.ai',
    customHeaders: {},
    notes: 'Nace AI 平台通道。',
  },
  {
    id: 'custom',
    name: '自定义通道 (Custom)',
    shortName: '自定义',
    endpoint: '',
    defaultModel: '',
    models: [],
    customHeaders: {},
    notes: '可自主配置任意兼容接口地址、模型名称与请求密钥。',
  },
];

export interface UserAiConfig {
  providerId: string;
  providerName: string;
  shortName: string;
  endpoint: string;
  model: string;
  apiKey: string;
  customHeaders: Record<string, string>;
}

const STORAGE_KEY = 'gomoku_jev_ai_config';

// customHeaders 形状校验的唯一实现：必须是普通对象且值全为 string。
// headers 只保留 string 值的条目（loadAiConfig 读损坏存储时过滤用）；
// valid=false 表示形状非法（SettingsDialog 收到用户输入时据此报错，
// 不把数组/数字值等直赋进配置）。
export function parseCustomHeaders(value: unknown): {
  headers: Record<string, string>;
  valid: boolean;
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { headers: {}, valid: false };
  }
  const headers: Record<string, string> = {};
  let valid = true;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') {
      headers[key] = entry;
    } else {
      valid = false;
    }
  }
  return { headers, valid };
}

export function getPresetById(id: string): ProviderPreset {
  return PROVIDER_PRESETS.find((p) => p.id === id) || PROVIDER_PRESETS[0];
}

export function getDefaultAiConfig(): UserAiConfig {
  const p = PROVIDER_PRESETS[0];
  return {
    providerId: p.id,
    providerName: p.name,
    shortName: p.shortName,
    endpoint: p.endpoint,
    model: p.defaultModel,
    apiKey: '',
    customHeaders: { ...p.customHeaders },
  };
}

export function loadAiConfig(): UserAiConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return getDefaultAiConfig();
    }
    const parsed: unknown = JSON.parse(raw);
    // localStorage 是外部数据：先验形状再用。非对象、未知 providerId
    // 一律视为损坏，整体回默认配置，不把半截字段拼进可用配置。
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return getDefaultAiConfig();
    }
    const stored = parsed as Record<string, unknown>;
    const str = (value: unknown): string => (typeof value === 'string' ? value : '');
    const providerId = str(stored.providerId) || 'typesafe';
    if (!PROVIDER_PRESETS.some((preset) => preset.id === providerId)) {
      return getDefaultAiConfig();
    }
    // 兜底按 providerId 查对应 preset，不再一律用 typesafe 的值；
    // custom 的 defaultModel/endpoint 为空，空值保持为空，由调用方
    // 报错，不再静默替换为 jev-preview / typesafe 地址。
    const preset = getPresetById(providerId);
    // endpoint 非空时必须是 https URL（代理只转发白名单 https 上游），
    // 验不过回 preset 地址，不把畸形地址带进请求层。
    let endpoint = str(stored.endpoint) || preset.endpoint;
    if (endpoint) {
      try {
        if (new URL(endpoint).protocol !== 'https:') endpoint = preset.endpoint;
      } catch {
        endpoint = preset.endpoint;
      }
    }
    const { headers } = parseCustomHeaders(stored.customHeaders);
    return {
      providerId: preset.id,
      providerName: str(stored.providerName) || preset.name,
      shortName: str(stored.shortName) || preset.shortName,
      endpoint,
      model: str(stored.model) || preset.defaultModel,
      apiKey: str(stored.apiKey),
      customHeaders: headers,
    };
  } catch {
    return getDefaultAiConfig();
  }
}

export function saveAiConfig(cfg: UserAiConfig): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota errors
  }
}
