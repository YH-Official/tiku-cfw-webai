import type { Env } from '../types/env';
import { json, error } from '../utils/response';
import { requireApiKey } from '../auth/middleware';
import { loadWebAIConfig } from './config';
import { getBridgeStatus, callWebAI } from './dispatch';
import { extractWebAIAnswer } from './answer';
import { uuid } from '../utils/id';

/**
 * 桥脚本（油猴）与运维台共用的 HTTP 入口。
 *
 * 协议与 courseauto `local/core.mjs` 保持一致，只是路径挂到 Worker 上：
 *   GET  /api/webai/next      桥轮询取题（同时充当心跳）
 *   POST /api/webai/answer    桥回传答案
 *   POST /api/webai/requeue   桥答不了，退回队列
 *   GET  /api/webai/status    桥在线状态（诊断页用）
 *   POST /api/probe           桥上报页面结构（选择器失效时的排查素材）
 *   POST /api/webai/test      管理侧自测：投一道题并等答案（需 API Key）
 *
 * 这些响应强制 `Access-Control-Allow-Origin: *`：DeepSeek/ChatGPT 等站点 CSP 很严，
 * 页面内 fetch 打不到 Worker 时桥会退化成 GM_xmlhttpRequest（不受 CSP 限制），
 * 但只要有一次降级到普通 fetch，没有通配 ACAO 就会被浏览器拦掉。
 */

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, x-webai-token',
  'Access-Control-Max-Age': '86400',
};

function jsonCors(data: unknown, status = 200): Response {
  const res = json(data, status);
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}

function stubOf(env: Env): DurableObjectStub | null {
  if (!env.WEBAI) return null;
  try {
    return env.WEBAI.get(env.WEBAI.idFromName('global'));
  } catch {
    return null;
  }
}

/** 令牌校验：配置了 webai_token 就必须匹配（query / body / header 三选一） */
export function tokenOk(expected: string, provided: string | null | undefined): boolean {
  const exp = String(expected || '').trim();
  if (!exp) return true;
  return String(provided || '').trim() === exp;
}

/** 判断一个路径是否属于网页 AI 桥命名空间 */
export function isWebAIPath(path: string): boolean {
  return path.startsWith('/api/webai') || path === '/api/probe' || path === '/api/probe/list';
}

export async function webaiRoutes(request: Request, env: Env, path: string, url: URL): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

  const cfg = await loadWebAIConfig(env);
  const stub = stubOf(env);

  // ---------- 桥：取题 ----------
  if (path === '/api/webai/next' && method === 'GET') {
    if (!tokenOk(cfg.token, url.searchParams.get('tok'))) return jsonCors({ ok: false, error: 'token 无效' }, 401);
    if (!stub) return jsonCors({ ok: false, error: '网页 AI 桥未绑定（缺少 WEBAI Durable Object）', disabled: true });
    const qs = new URLSearchParams({
      site: url.searchParams.get('site') || '',
      v: url.searchParams.get('v') || '?',
      cap: url.searchParams.get('cap') || '0',
      tick: url.searchParams.get('tick') || '0',
    });
    const res = await stub.fetch(`https://webai.internal/next?${qs.toString()}`);
    return jsonCors(await res.json(), res.status);
  }

  // ---------- 桥：回传答案 ----------
  if (path === '/api/webai/answer' && method === 'POST') {
    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonCors({ ok: false, error: '请求体必须是 JSON' }, 400);
    }
    const tok = url.searchParams.get('tok') || (body.tok as string) || request.headers.get('x-webai-token');
    if (!tokenOk(cfg.token, tok)) return jsonCors({ ok: false, error: 'token 无效' }, 401);
    if (!stub) return jsonCors({ ok: false, error: '网页 AI 桥未绑定' }, 503);
    const res = await stub.fetch('https://webai.internal/answer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return jsonCors(await res.json(), res.status);
  }

  // ---------- 桥：答不了，退回队列 ----------
  if (path === '/api/webai/requeue' && method === 'POST') {
    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonCors({ ok: false, error: '请求体必须是 JSON' }, 400);
    }
    const tok = url.searchParams.get('tok') || ((body.item as Record<string, unknown> | undefined)?.tok as string) || request.headers.get('x-webai-token');
    if (!tokenOk(cfg.token, tok)) return jsonCors({ ok: false, error: 'token 无效' }, 401);
    if (!stub) return jsonCors({ ok: false, error: '网页 AI 桥未绑定' }, 503);
    const res = await stub.fetch('https://webai.internal/requeue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return jsonCors(await res.json(), res.status);
  }

  // ---------- 状态（诊断页/运维） ----------
  if (path === '/api/webai/status' && method === 'GET') {
    const status = await getBridgeStatus(env);
    return jsonCors({
      ok: true,
      ...status,
      enabled: cfg.enabled,
      mode: cfg.mode,
      timeoutSec: cfg.timeoutSec,
      preferSite: cfg.site || null,
      tokenRequired: !!cfg.token,
      durableObject: !!env.WEBAI,
    });
  }

  // ---------- 桥：页面结构上报 ----------
  if (path === '/api/probe' && method === 'POST') {
    let body: Record<string, unknown> = {};
    try {
      body = (await request.json()) as Record<string, unknown>;
    } catch {
      return jsonCors({ ok: false, error: '请求体必须是 JSON' }, 400);
    }
    const host = String(body.host || 'unknown').slice(0, 120);
    const reason = String(body.reason || '').slice(0, 300);
    const payload = JSON.stringify(body).slice(0, 60_000);
    try {
      await env.DB.prepare(
        'INSERT INTO webai_probe (id, host, path, reason, payload, created_at) VALUES (?, ?, ?, ?, ?, datetime(\'now\'))'
      )
        .bind(uuid(), host, String(body.path || '').slice(0, 300), reason, payload)
        .run();
      // 只留最近 200 条，避免探针数据把 D1 撑大
      await env.DB.prepare(
        'DELETE FROM webai_probe WHERE id NOT IN (SELECT id FROM webai_probe ORDER BY created_at DESC LIMIT 200)'
      ).run();
      return jsonCors({ ok: true });
    } catch (err) {
      return jsonCors({ ok: false, error: `保存失败（0012 迁移是否已执行？）：${err instanceof Error ? err.message : String(err)}` }, 500);
    }
  }

  // ---------- 自测：投一道题并等答案（需 API Key，便于 OCS 面板里点「测一下」） ----------
  if (path === '/api/webai/test' && method === 'POST') {
    const authResult = await requireApiKey(request, env);
    if (!authResult.ok) return authResult.response;
    let body: { title?: string; type?: string; options?: string } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return error('请求体格式错误');
    }
    const title = String(body.title || '1+1 等于几？');
    try {
      const started = Date.now();
      const result = await callWebAI({
        text: title,
        timeoutMs: cfg.timeoutSec * 1000,
        site: cfg.site,
        env,
      });
      return jsonCors({
        ok: true,
        raw: result.raw,
        answer: extractWebAIAnswer(result.raw, body.type),
        site: result.site,
        ver: result.ver,
        durationMs: Date.now() - started,
      });
    } catch (err) {
      return jsonCors({ ok: false, error: err instanceof Error ? err.message : String(err) }, 200);
    }
  }

  return jsonCors({ ok: false, error: '接口不存在' }, 404);
}