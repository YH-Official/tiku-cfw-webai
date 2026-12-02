import { describe, it, expect, vi, beforeEach } from 'vitest';
import { dispatchAI } from '../ai/dispatcher';
import { callOpenAI } from '../ai/openai-client';
import { AIError, type AIChannelRow } from '../ai/types';
import type { Env } from '../types/env';
import { resetWebAIConfigCache } from './config';

vi.mock('../ai/openai-client', () => ({ callOpenAI: vi.fn() }));
vi.mock('../ai/image-fetch', () => ({ fetchImagesAsDataUrls: vi.fn(async () => new Map()) }));

const mockedCall = vi.mocked(callOpenAI);

/** 桥的假行为：在线/离线、回什么答案、超时 */
interface BridgeBehavior {
  online?: boolean;
  text?: string;
  error?: string;
  timeout?: boolean;
  host?: string;
}

/** 假 DurableObjectNamespace：把 DO 的三次调用（status/enqueue/wait）直接应答 */
function fakeWebai(b: BridgeBehavior) {
  const host = b.host || 'chat.deepseek.com';
  const calls: string[] = [];
  const stub = {
    async fetch(input: RequestInfo | URL): Promise<Response> {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      calls.push(url);
      if (url.includes('/status')) {
        return Response.json({
          ok: true,
          bridgeOnline: !!b.online,
          bridgeSeenAgoMs: b.online ? 500 : null,
          sites: b.online ? [{ host, ver: '1.0.0', tick: true, cap: true, seenAgoMs: 500 }] : [],
          pending: 0,
          waiting: 0,
        });
      }
      if (url.includes('/enqueue')) return Response.json({ ok: true, cxId: 'cx1' });
      if (url.includes('/wait')) {
        if (b.timeout) return Response.json({ ok: true, done: false, timeout: true, error: '等待网页 AI 回答超时' });
        return Response.json({ ok: true, done: !b.error, text: b.text ?? '', error: b.error ?? '', site: host, ver: '1.0.0' });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    },
  };
  const ns = {
    idFromName: () => ({ toString: () => 'fake' }),
    get: () => stub,
  } as unknown as DurableObjectNamespace;
  return { ns, calls };
}

function makeChannel(overrides: Partial<AIChannelRow> = {}): AIChannelRow {
  return {
    id: 'ch1', name: '渠道A', type: 'text', base_url: 'https://a.test/v1',
    model: 'test-model', api_key: 'sk-abcdefghijklmnop', weight: 1,
    temperature: 0.7, max_tokens: 4096, extra_params: null, thinking_level: null,
    enabled: 1, use_count: 0, fail_count: 0,
    last_used: null, disabled_until: null,
    created_at: '2024-01-01 00:00:00', updated_at: '2024-01-01 00:00:00',
    ...overrides,
  };
}

/** 极简 D1 mock：settings/ai_channels 返回固定数据 */
function makeEnv(opts: { channels?: AIChannelRow[]; settings?: Record<string, string>; webai?: DurableObjectNamespace }) {
  const db = {
    prepare(sql: string) {
      const stmt = {
        sql,
        params: [] as unknown[],
        bind(...ps: unknown[]) {
          stmt.params = ps;
          return stmt;
        },
        async all<T>(): Promise<{ results: T[] }> {
          if (/FROM settings/.test(sql)) {
            return { results: Object.entries(opts.settings || {}).map(([key, value]) => ({ key, value })) as T[] };
          }
          if (/FROM ai_channels/.test(sql)) return { results: (opts.channels || []) as T[] };
          return { results: [] };
        },
        async first<T>(): Promise<T | null> {
          return null;
        },
        async run() {
          return { meta: { changes: 1 } };
        },
      };
      return stmt;
    },
    async batch() {
      return [];
    },
  };
  return { DB: db, WEBAI: opts.webai } as unknown as Env;
}

const okResult = {
  content: '渠道答案',
  model: 'test-model',
  usage: null,
  url: 'https://a.test/v1/chat/completions',
  httpStatus: 200,
  rawRequest: '{}',
  rawResponse: '{}',
};

describe('dispatchAI × 网页 AI 免 Key 通道', () => {
  beforeEach(() => {
    resetWebAIConfigCache();
    mockedCall.mockReset();
  });

  it('没配任何 API Key、桥在线 → 直接用网页 AI 答案（免 Key）', async () => {
    const { ns, calls } = fakeWebai({ online: true, text: '解析……\n答案：B' });
    const env = makeEnv({ channels: [], webai: ns });

    const r = await dispatchAI({ title: '以下哪个是质数？', type: 'single', options: 'A. 4\nB. 7', env });

    expect(r.content).toBe('B');
    expect(r.channelName).toBe('网页AI');
    expect(r.model).toBe('bridge@1.0.0');
    expect(r.attempts[0].ok).toBe(true);
    expect(r.attempts[0].key).toContain('无 Key');
    expect(calls.some((u) => u.includes('/enqueue'))).toBe(true);
    // 全程没有走 OpenAI 兼容接口
    expect(mockedCall).not.toHaveBeenCalled();
  });

  it('桥离线且没有任何渠道 → 报 no_channel，并给出「桥不在线」的可操作提示', async () => {
    const { ns } = fakeWebai({ online: false });
    const env = makeEnv({ channels: [], webai: ns });
    await expect(dispatchAI({ title: '题', env })).rejects.toMatchObject({ errorType: 'no_channel' });
    await expect(dispatchAI({ title: '题', env })).rejects.toThrow(/网页 AI 桥不在线/);
  });

  it('未绑定 Durable Object → 与「没配模型」同样快速失败（不下载图片）', async () => {
    const env = makeEnv({ channels: [] });
    await expect(dispatchAI({ title: '题 https://x/a.png', images: ['https://x/a.png'], env })).rejects.toMatchObject({
      errorType: 'no_channel',
    });
  });

  it('prefer 模式：网页 AI 优先，成功时渠道一次都不调', async () => {
    const { ns } = fakeWebai({ online: true, text: '答案：正确' });
    const env = makeEnv({ channels: [makeChannel()], settings: { webai_mode: 'prefer' }, webai: ns });

    const r = await dispatchAI({ title: '地球是圆的', type: 'judgement', env });
    expect(r.content).toBe('正确');
    expect(r.channelName).toBe('网页AI');
    expect(mockedCall).not.toHaveBeenCalled();
  });

  it('prefer 模式：网页 AI 答复为空 → 回落 API 渠道', async () => {
    const { ns } = fakeWebai({ online: true, text: '' });
    mockedCall.mockResolvedValue(okResult);
    const env = makeEnv({ channels: [makeChannel()], settings: { webai_mode: 'prefer' }, webai: ns });

    const r = await dispatchAI({ title: '题', env });
    expect(r.content).toBe('渠道答案');
    expect(mockedCall).toHaveBeenCalledTimes(1);
  });

  it('only 模式：桥超时直接失败，不回落到渠道', async () => {
    const { ns } = fakeWebai({ online: true, timeout: true });
    mockedCall.mockResolvedValue(okResult);
    const env = makeEnv({ channels: [makeChannel()], settings: { webai_mode: 'only' }, webai: ns });

    const err = await dispatchAI({ title: '题', env }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AIError);
    expect((err as AIError).errorType).toBe('timeout');
    expect(mockedCall).not.toHaveBeenCalled();
  });

  it('fallback 模式且渠道可用 → 渠道优先，不打扰桥', async () => {
    const { ns, calls } = fakeWebai({ online: true, text: '答案：A' });
    mockedCall.mockResolvedValue(okResult);
    const env = makeEnv({ channels: [makeChannel()], webai: ns });

    const r = await dispatchAI({ title: '题', env });
    expect(r.content).toBe('渠道答案');
    expect(calls.length).toBe(0);
  });

  it('webai_enabled=0 → 完全不走网页 AI', async () => {
    const { ns, calls } = fakeWebai({ online: true, text: '答案：A' });
    const env = makeEnv({ channels: [], settings: { webai_enabled: '0' }, webai: ns });

    await expect(dispatchAI({ title: '题', env })).rejects.toMatchObject({ errorType: 'no_channel' });
    expect(calls.length).toBe(0);
  });

  it('桥指定站点不在线 → 快速失败并说明当前在线站点', async () => {
    const { ns } = fakeWebai({ online: true, host: 'chat.deepseek.com' });
    const env = makeEnv({ channels: [], settings: { webai_site: 'www.kimi.com' }, webai: ns });
    await expect(dispatchAI({ title: '题', env })).rejects.toThrow(/不在指定站点/);
  });
});