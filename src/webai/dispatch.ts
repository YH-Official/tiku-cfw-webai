import type { Env } from '../types/env';
import { WebAIError, type WebAIDispatchResult } from './types';

/**
 * 搜题侧调用：把题投进 Durable Object 队列，再长轮询等桥回答案。
 *
 * 与 courseauto 主脚本的 `/api/webai/ask` + 轮询 `/api/webai/answer/:id` 相比，
 * 这里把「投递 → 等待」合并成两次 DO 调用（enqueue + wait），
 * 省掉 Worker 侧 sleep 轮询，也不占用 D1 写入。
 */

/** DO 实例名：全局单例即可（一个题库 Worker 一套桥） */
const DO_NAME = 'global';

/** 桥的在线状态（/api/webai/status 与 dispatch 的快速失败都用它） */
export interface BridgeStatus {
  bridgeOnline: boolean;
  bridgeSeenAgoMs: number | null;
  sites: Array<{ host: string; ver: string; tick: boolean; cap: boolean; seenAgoMs: number }>;
  pending: number;
  waiting: number;
  stats?: Record<string, number>;
}

function stubOf(env: Env): DurableObjectStub | null {
  if (!env.WEBAI) return null;
  try {
    return env.WEBAI.get(env.WEBAI.idFromName(DO_NAME));
  } catch {
    return null;
  }
}

/** 读取桥状态；未绑定 DO 时返回离线状态（不抛错） */
export async function getBridgeStatus(env: Env): Promise<BridgeStatus> {
  const stub = stubOf(env);
  if (!stub) {
    return { bridgeOnline: false, bridgeSeenAgoMs: null, sites: [], pending: 0, waiting: 0 };
  }
  try {
    const res = await stub.fetch('https://webai.internal/status');
    if (!res.ok) throw new Error(`status ${res.status}`);
    return (await res.json()) as BridgeStatus;
  } catch {
    return { bridgeOnline: false, bridgeSeenAgoMs: null, sites: [], pending: 0, waiting: 0 };
  }
}

export interface WebAICallOptions {
  text: string;
  /** data URL 图片（Worker 已把远程图抓成 base64） */
  images?: string[];
  /** 等待上限（毫秒），包含桥取题与作答时间 */
  timeoutMs: number;
  /** 只派给该站点（空 = 任意） */
  site?: string;
  env: Env;
  /** 调用方已在前面做过 assertBridgeReady 时置 true，省一次 DO 往返 */
  skipStatusCheck?: boolean;
}

/**
 * 桥可用性快速检查：DO 未绑定 / 没有桥在线 / 指定站点不在线时立刻抛错。
 * 放在「抓图、拼提示词」之前调用——桥根本不在线时不该先花时间下载图片。
 */
export async function assertBridgeReady(env: Env, site?: string): Promise<void> {
  const stub = stubOf(env);
  if (!stub) {
    throw new WebAIError('网页 AI 桥未绑定（wrangler.toml 缺少 WEBAI Durable Object 绑定）', 'config');
  }
  const status = await getBridgeStatus(env);
  if (!status.bridgeOnline) {
    throw new WebAIError(
      '网页 AI 桥不在线：请先在浏览器里打开 AI 网页（如 https://chat.deepseek.com）并启用油猴脚本「题库网页AI桥」，保持该标签页开着',
      'offline'
    );
  }
  if (site && !status.sites.some((s) => s.host === site)) {
    throw new WebAIError(
      `网页 AI 桥不在指定站点 ${site} 上（当前在线：${status.sites.map((s) => s.host).join('、') || '无'}）`,
      'offline'
    );
  }
}

/**
 * 投递题目并等待网页 AI 回答。
 * 失败一律转成 WebAIError（kind 用于 dispatcher 判定能否回落 API 渠道）。
 */
export async function callWebAI(opts: WebAICallOptions): Promise<WebAIDispatchResult> {
  const { env } = opts;
  const stub = stubOf(env);
  if (!stub) {
    throw new WebAIError('网页 AI 桥未绑定（wrangler.toml 缺少 WEBAI Durable Object 绑定）', 'config');
  }

  const timeoutMs = Math.max(5_000, Math.min(opts.timeoutMs || 45_000, 120_000));

  // 快速失败：桥根本没在线时，没必要让搜题请求干等满超时（OCS 侧更难排障）
  if (!opts.skipStatusCheck) await assertBridgeReady(env, opts.site);

  const enqStart = Date.now();
  let cxId = '';
  try {
    const res = await stub.fetch('https://webai.internal/enqueue', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: opts.text,
        images: opts.images ?? [],
        timeout: timeoutMs,
        expect: 1,
        site: opts.site || '',
      }),
    });
    const body = (await res.json()) as { ok?: boolean; cxId?: string; error?: string };
    if (!res.ok || !body.ok || !body.cxId) {
      throw new WebAIError(`题目入队失败：${body.error || res.status}`, 'bridge');
    }
    cxId = body.cxId;
  } catch (err) {
    if (err instanceof WebAIError) throw err;
    throw new WebAIError(`题目入队失败：${err instanceof Error ? err.message : String(err)}`, 'bridge');
  }

  let answer: { done?: boolean; text?: string; error?: string; site?: string; ver?: string; timeout?: boolean };
  try {
    const res = await stub.fetch('https://webai.internal/wait', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: cxId, timeoutMs }),
    });
    answer = (await res.json()) as typeof answer;
    if (!res.ok) throw new WebAIError(`等待答案失败：HTTP ${res.status}`, 'bridge');
  } catch (err) {
    if (err instanceof WebAIError) throw err;
    throw new WebAIError(`等待答案失败：${err instanceof Error ? err.message : String(err)}`, 'timeout');
  }

  if (answer.timeout) {
    throw new WebAIError(`网页 AI 未在 ${Math.round(timeoutMs / 1000)}s 内给出答案（桥可能未打开/页面结构变更）`, 'timeout');
  }
  if (answer.error) {
    throw new WebAIError(`网页 AI 桥报错：${answer.error}`, 'bridge');
  }
  const text = String(answer.text || '');
  if (!text.trim()) {
    throw new WebAIError('网页 AI 返回空内容（可能被站点风控/未登录）', 'bridge');
  }

  return {
    raw: text,
    site: String(answer.site || ''),
    ver: String(answer.ver || ''),
    queueMs: 0,
    answerMs: Date.now() - enqStart,
  };
}