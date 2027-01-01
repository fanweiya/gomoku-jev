// 代理只允许转发到预设通道的上游地址。自定义通道的请求必须自带 API 密钥；
// 服务端环境变量密钥（CF_CLEF_API_KEY）只允许发往 SERVER_KEY_ENDPOINTS 中列出的完整 Clef endpoint。
export const ALLOWED_UPSTREAM_HOSTS: readonly string[] = [
  'api.typesafe.ai',
  'api.subq.ai',
  'api.codiv.ai',
  'api.cloudflare.com',
  'meragpt.com',
  'console.nace.ai',
];

// 逐跳头由运行环境管理；Authorization 只允许来自客户端密钥或环境变量，
// Host/Content-Length 由 fetch 自行计算。这些头不允许被 x-jev-custom-headers 覆盖。
export const FORBIDDEN_HEADERS: ReadonlySet<string> = new Set([
  'host',
  'content-length',
  'content-type',
  'authorization',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'proxy-authorization',
  'te',
  'trailer',
  'cookie',
  'set-cookie',
]);

// 解析 x-jev-custom-headers 的唯一实现，Pages Function 与本地 vite
// 代理共用。与客户端 parseCustomHeaders（src/game/AiConfig.ts）同口径：
// 必须是普通对象，JSON 字符串/数组/数字等非普通对象一律非法，返回
// null 由调用方回 400，不拆成数字键请求头、也不静默忽略。对象内只
// 保留 string 值且不在 FORBIDDEN_HEADERS 内的条目。
export function parseProxyCustomHeaders(raw: unknown): Record<string, string> | null {
  if (typeof raw !== 'string') {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === 'string' && !FORBIDDEN_HEADERS.has(key.toLowerCase())) {
      headers[key] = value;
    }
  }
  return headers;
}

export function isAllowedUpstream(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') {
    return false;
  }
  return ALLOWED_UPSTREAM_HOSTS.includes(url.hostname);
}

// 服务端密钥（CF_CLEF_API_KEY）仅允许发往这一条完整地址，
// 即 AiConfig 里公开的 Cloudflare Clef 通道。只按 hostname 判定
// 会让 api.cloudflare.com 上任意路径（如他人账号的 Workers AI 地址）
// 都拿到服务端密钥，故此处必须按完整 endpoint 精确匹配。
// 账号/模型变更时须同步改这里与 AiConfig 的 cf-clef preset。
export const SERVER_KEY_ENDPOINTS: readonly string[] = [
  'https://api.cloudflare.com/client/v4/accounts/b9b1998c78f49ed2e0db3ab8e868ff85/ai/run/@cf/cloudflare/clef-flash',
];

export function allowsServerKey(endpoint: string): boolean {
  return SERVER_KEY_ENDPOINTS.includes(endpoint);
}
