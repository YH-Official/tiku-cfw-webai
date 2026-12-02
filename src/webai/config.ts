import type { Env } from '../types/env';
import type { WebAIConfig } from './types';

/**
 * 网页 AI 桥配置（存 D1 settings 表，管理后台 PUT /api/admin/settings 热更新）。
 *
 * 默认值刻意让「不配任何 API Key」的部署开箱可用：
 *   webai_enabled=1 + webai_mode=fallback
 * 有 Key 的部署不受影响（先走渠道，渠道全挂/没配才会用网页 AI）。
 */
export const DEFAULT_WEBAI_CONFIG: WebAIConfig = {
  enabled: true,
  mode: 'fallback',
  timeoutSec: 45,
  site: '',
  extraPrompt: '',
  token: '',
  maxImages: 3,
};

export const WEBAI_SETTING_KEYS = [
  'webai_enabled',
  'webai_mode',
  'webai_timeout',
  'webai_site',
  'webai_prompt',
  'webai_token',
  'webai_max_images',
] as const;

/** 时间范围（秒）——超时太长会把一次搜题拖到客户端放弃 */
export const WEBAI_TIMEOUT_MIN = 5;
export const WEBAI_TIMEOUT_MAX = 120;
export const WEBAI_MAX_IMAGES_LIMIT = 6;

const CACHE_TTL_MS = 15_000;
let cache: { cfg: WebAIConfig; at: number } | null = null;

/** 解析 webai_mode；非法值按 fallback 处理 */
export function parseWebAIMode(v: string | null | undefined): WebAIConfig['mode'] {
  const s = String(v || '').trim().toLowerCase();
  if (s === 'only' || s === 'prefer' || s === 'fallback') return s;
  return DEFAULT_WEBAI_CONFIG.mode;
}

/** 把 settings 行折叠成配置对象（导出以便单测） */
export function buildWebAIConfig(rows: Array<{ key: string; value: string }>): WebAIConfig {
  const map = new Map<string, string>();
  for (const r of rows) map.set(r.key, r.value);
  const num = (k: string, def: number, min: number, max: number): number => {
    const n = parseInt(map.get(k) ?? '', 10);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, n));
  };
  const bool = (k: string, def: boolean): boolean => {
    const v = map.get(k);
    if (v === undefined || v === null || v === '') return def;
    return v === '1' || v === 'true';
  };
  return {
    enabled: bool('webai_enabled', DEFAULT_WEBAI_CONFIG.enabled),
    mode: parseWebAIMode(map.get('webai_mode')),
    timeoutSec: num('webai_timeout', DEFAULT_WEBAI_CONFIG.timeoutSec, WEBAI_TIMEOUT_MIN, WEBAI_TIMEOUT_MAX),
    site: (map.get('webai_site') || '').trim(),
    extraPrompt: (map.get('webai_prompt') || '').trim(),
    token: (map.get('webai_token') || '').trim(),
    maxImages: num('webai_max_images', DEFAULT_WEBAI_CONFIG.maxImages, 0, WEBAI_MAX_IMAGES_LIMIT),
  };
}

/**
 * 读取配置（isolate 内 15s 缓存）。
 * D1 读失败/表结构未迁移时回落到默认值，绝不让配置读取阻塞搜题。
 */
export async function loadWebAIConfig(env: Env, force = false): Promise<WebAIConfig> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.cfg;
  let cfg = { ...DEFAULT_WEBAI_CONFIG };
  try {
    const placeholders = WEBAI_SETTING_KEYS.map(() => '?').join(',');
    const res = await env.DB.prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
      .bind(...WEBAI_SETTING_KEYS)
      .all<{ key: string; value: string }>();
    cfg = buildWebAIConfig(res.results || []);
  } catch {
    /* 未迁移/读取失败：用默认值（enabled=true + fallback，无桥时会给出明确报错） */
  }
  cache = { cfg, at: Date.now() };
  return cfg;
}

/** 配置变更后立即失效缓存（settings 保存后调用） */
export function invalidateWebAIConfig(): void {
  cache = null;
}

/** 仅测试用：重置缓存 */
export function resetWebAIConfigCache(): void {
  cache = null;
}