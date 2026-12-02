import type { Env } from '../types/env';
import { json, error, options } from '../utils/response';
import { requireAuth } from '../auth/middleware';
import { refreshCorsConfig } from '../utils/cors';
import { parseJsonBody } from '../utils/request';
import { parseTimezoneOffset } from '../utils/timezone';
import { invalidateWebAIConfig } from '../webai/config';

/** 系统设置路由 */
export async function settingsHandler(request: Request, env: Env, path: string): Promise<Response> {
  if (request.method === 'OPTIONS') return options();

  const authFail = await requireAuth(request, env);
  if (authFail) return authFail;

  if (path === '/api/admin/settings') {
    if (request.method === 'GET') return getSettings(env);
    if (request.method === 'PUT') return updateSettings(request, env);
    return error('不支持的方法', 405);
  }

  return error('接口不存在', 404);
}

/** 获取所有设置 */
async function getSettings(env: Env): Promise<Response> {
  const result = await env.DB.prepare('SELECT key, value, description FROM settings').all<{
    key: string; value: string; description: string | null
  }>();

  const settings: Record<string, string> = {};
  for (const row of result.results || []) {
    settings[row.key] = row.value;
  }

  return json({ settings, raw: result.results || [] });
}

/** 批量更新设置 */
async function updateSettings(request: Request, env: Env): Promise<Response> {
  const parsed = await parseJsonBody<Record<string, string>>(request);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  // 先校验再写入，避免部分写入后因非法值失败
  if (body.timezone_offset !== undefined) {
    const tz = parseTimezoneOffset(body.timezone_offset);
    if (tz === null) return error('timezone_offset 无效（-720~840 分钟）');
    body.timezone_offset = String(tz);
  }
  if (body.search_rate_limit !== undefined) {
    const n = typeof body.search_rate_limit === 'number'
      ? body.search_rate_limit
      : parseInt(String(body.search_rate_limit), 10);
    if (!Number.isFinite(n) || n < 0 || n > 1_000_000) return error('search_rate_limit 无效（0~1000000，0=不限流）');
    body.search_rate_limit = String(Math.floor(n));
  }
  if (body.vision_timeout !== undefined) {
    const n = typeof body.vision_timeout === 'number'
      ? body.vision_timeout
      : parseInt(String(body.vision_timeout), 10);
    if (!Number.isFinite(n) || n < 5 || n > 600) return error('vision_timeout 无效（5~600 秒）');
    body.vision_timeout = String(Math.floor(n));
  }
  if (body.text_exclude_vision !== undefined) {
    // 布尔开关归一为 '0'/'1'（纯文本题是否绕过视觉条目）
    body.text_exclude_vision = body.text_exclude_vision === '1' ? '1' : '0';
  }
  if (body.image_url_patterns !== undefined) {
    // JSON 字符串数组，元素为合法正则源；空串=恢复默认；逐条校验防止垃圾配置阻塞搜题
    const raw = String(body.image_url_patterns);
    if (raw.trim()) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return error('image_url_patterns 必须是 JSON 字符串数组，如 ["/ananas/"]');
      }
      if (!Array.isArray(parsed) || parsed.length > 20 || !parsed.every((x) => typeof x === 'string')) {
        return error('image_url_patterns 必须是字符串数组（≤20 条），如 ["/ananas/"]');
      }
      for (const s of parsed as string[]) {
        if (!s.trim()) return error('image_url_patterns 包含空正则');
        try {
          new RegExp(s);
        } catch {
          return error(`image_url_patterns 含非法正则：${s}`);
        }
      }
    }
  }

  // ---- 网页 AI 桥（免 Key 答题）配置 ----
  if (body.webai_enabled !== undefined) {
    body.webai_enabled = body.webai_enabled === '1' || body.webai_enabled === 'true' ? '1' : '0';
  }
  if (body.webai_mode !== undefined) {
    const m = String(body.webai_mode).trim().toLowerCase();
    if (m !== 'fallback' && m !== 'prefer' && m !== 'only') return error('webai_mode 必须是 fallback / prefer / only');
    body.webai_mode = m;
  }
  if (body.webai_timeout !== undefined) {
    const n = typeof body.webai_timeout === 'number' ? body.webai_timeout : parseInt(String(body.webai_timeout), 10);
    if (!Number.isFinite(n) || n < 5 || n > 120) return error('webai_timeout 无效（5~120 秒）');
    body.webai_timeout = String(Math.floor(n));
  }
  if (body.webai_max_images !== undefined) {
    const n = typeof body.webai_max_images === 'number' ? body.webai_max_images : parseInt(String(body.webai_max_images), 10);
    if (!Number.isFinite(n) || n < 0 || n > 6) return error('webai_max_images 无效（0~6）');
    body.webai_max_images = String(Math.floor(n));
  }

  for (const [key, value] of Object.entries(body)) {
    await env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = ?, updated_at = datetime('now')`
    ).bind(key, value, value).run();
  }

  // 强制刷新 CORS 缓存：跳过 TTL 立即重读，使新 origin 列表即时生效（其余 isolate 最多滞后 60s）
  await refreshCorsConfig(env.DB, true);
  // 网页 AI 配置同理（isolate 内 15s 缓存），保存后本 isolate 立刻生效
  invalidateWebAIConfig();

  return json({ msg: '设置已保存' });
}
