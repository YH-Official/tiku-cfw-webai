import type { WebAIAnswer, WebAISiteState, WebAITask } from './types';

/**
 * 网页 AI 桥的中转队列（Durable Object）。
 *
 * 对标 courseauto `local/core.mjs` 里那段内存中转：
 *   webaiQueue（待取题目）+ webaiAnswers（cxId → 答案）+ webaiBridgeSites（桥在线表）
 * 区别在于它现在跑在 DO 里，好处是：
 *   1. 全局单实例，多标签页/多桥不会各取一份题（Node 版是单进程，Worker 版天然多 isolate，
 *      放 D1 又要轮询写库，DO 正好是「唯一内存」）；
 *   2. `/wait` 可以真的挂住一个请求等答案（长轮询），搜题请求不必自己做 sleep 循环。
 */

/** 队列上限（超出丢最旧的，防止没人取题时无限堆积） */
const MAX_QUEUE = 50;
/** 答案缓存上限（给晚到的 `/wait` 兜底） */
const MAX_ANSWERS = 80;
/** 桥在线判定窗口：桥 2s 一跳，30s 足够容忍后台标签页的偶发断档 */
const BRIDGE_ONLINE_MS = 30_000;
/** 「本页有输入框」的信任窗口：没有输入框的页面 30s 内不派题 */
const CAP_WINDOW_MS = 30_000;
/** 答案在内存里保留多久（超时后迟到的答案也能被 /wait 二次取到） */
const ANSWER_RETENTION_MS = 120_000;
/** 回答等待上限（客户端侧兜底，正常由调用方传入更小的值） */
const MAX_WAIT_MS = 120_000;
/** 同一道题最多被退回重派几次 */
const MAX_REQUEUE = 2;

/** 版本号比较：1.2.0 > 1.1.9（按数字段，不能用字符串比较） */
export function cmpVer(a: string, b: string): number {
  const pa = String(a || '0').split('.').map((x) => parseInt(x, 10) || 0);
  const pb = String(b || '0').split('.').map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

const VER_RE = /^\d+(\.\d+)*$/;

function jsonRes(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}

export class WebAIBridge {
  private queue: WebAITask[] = [];
  private answers = new Map<string, WebAIAnswer>();
  private waiters = new Map<string, Array<(a: WebAIAnswer) => void>>();
  private sites = new Map<string, WebAISiteState>();
  private lastSeenAt = 0;
  /** 计数器只用于 /status 的诊断展示 */
  private stats = { enqueued: 0, answered: 0, requeued: 0, expired: 0, timedOut: 0 };

  constructor(private state: DurableObjectState) {
    this.state = state;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const p = url.pathname.replace(/\/+$/, '') || '/';
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') return new Response(null, { status: 204 });

    try {
      if (p === '/enqueue' && method === 'POST') return await this.enqueue(request);
      if (p === '/next' && (method === 'GET' || method === 'POST')) return await this.next(url);
      if (p === '/answer' && method === 'POST') return await this.answer(request);
      if (p === '/requeue' && method === 'POST') return await this.requeue(request);
      if (p === '/wait' && method === 'POST') return await this.wait(request);
      if (p === '/status' && method === 'GET') return this.status();
      if (p === '/drain' && method === 'POST') return this.drain();
      return jsonRes({ ok: false, error: '未知的桥梁内接口' }, 404);
    } catch (err) {
      return jsonRes({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
    }
  }

  /* ------------------------------ 内部工具 ------------------------------ */

  /** 淘汰过期题目/答案 */
  private sweep(now = Date.now()): void {
    for (let i = this.queue.length - 1; i >= 0; i--) {
      if (now - this.queue[i].at > (this.queue[i].ttl || 90_000)) {
        this.queue.splice(i, 1);
        this.stats.expired++;
      }
    }
    for (const [id, a] of this.answers) {
      if (now - a.at > ANSWER_RETENTION_MS) this.answers.delete(id);
    }
    while (this.answers.size > MAX_ANSWERS) {
      const k = this.answers.keys().next().value as string | undefined;
      if (k === undefined) break;
      this.answers.delete(k);
    }
  }

  /** 唤醒等答案的请求 */
  private settle(id: string, answer: WebAIAnswer): void {
    this.answers.set(id, answer);
    const list = this.waiters.get(id);
    if (!list || list.length === 0) return;
    this.waiters.delete(id);
    for (const fn of list) {
      try {
        fn(answer);
      } catch {
        /* 单个等待者异常不影响其他 */
      }
    }
  }

  /* ------------------------------ 端点 ------------------------------ */

  /** 入队：一条待答题目 */
  private async enqueue(request: Request): Promise<Response> {
    const body = (await request.json()) as Partial<WebAITask>;
    const cxId = String(body.cxId || `cx${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
    const timeout = Math.max(5_000, Number(body.timeout) || 45_000);
    const task: WebAITask = {
      cxId,
      text: String(body.text || ''),
      images: Array.isArray(body.images) ? body.images.filter((s): s is string => typeof s === 'string').slice(0, 6) : [],
      expect: Number(body.expect) || 1,
      timeout,
      ttl: Math.max(90_000, timeout + 45_000),
      site: String(body.site || ''),
      tries: 0,
      at: Date.now(),
    };
    if (!task.text.trim() && task.images.length === 0) return jsonRes({ ok: false, error: '题目内容为空' }, 400);
    this.sweep();
    this.queue.push(task);
    while (this.queue.length > MAX_QUEUE) this.queue.shift();
    this.stats.enqueued++;
    return jsonRes({ ok: true, cxId, pending: this.queue.length });
  }

  /** 桥取题（桥每 2s 轮询一次） */
  private async next(url: URL): Promise<Response> {
    const wantSite = url.searchParams.get('site') || '';
    const wantVer = url.searchParams.get('v') || '?';
    const wantCap = url.searchParams.get('cap') === '1';
    const tick = url.searchParams.get('tick') === '1';
    const now = Date.now();

    this.lastSeenAt = now;
    if (wantSite) {
      const prev = this.sites.get(wantSite);
      // 版本压制：同站点可能同时开着新旧两个标签页，旧版桥会抢题却答不好，
      // 30s 内见过更高版本就让低版本桥只轮询不取题
      if (prev && prev.ver && VER_RE.test(prev.ver) && VER_RE.test(wantVer) && cmpVer(wantVer, prev.ver) < 0 && now - prev.at < 30_000) {
        return jsonRes({ ok: true, item: null, stale: true, current: prev.ver });
      }
      const capAt = wantCap ? now : (prev?.capAt || 0);
      this.sites.set(wantSite, { at: now, ver: wantVer, capAt, tick });
      if (!wantCap && now - capAt < CAP_WINDOW_MS) {
        // 页面连输入框都没有（首页/安装引导页）：派给它也答不了，题目会白丢
        return jsonRes({ ok: true, item: null, noInput: true });
      }
    }

    this.sweep(now);
    const idx = this.queue.findIndex((it) => (it.site ? wantSite === it.site : true));
    if (idx === -1) return jsonRes({ ok: true, item: null });
    const [item] = this.queue.splice(idx, 1);
    return jsonRes({ ok: true, item });
  }

  /** 桥回传答案 */
  private async answer(request: Request): Promise<Response> {
    const body = (await request.json()) as Partial<WebAIAnswer> & { cxId?: string };
    const cxId = String(body.cxId || '');
    if (!cxId) return jsonRes({ ok: false, error: '缺少 cxId' }, 400);
    const answer: WebAIAnswer = {
      text: String(body.text || ''),
      error: String(body.error || ''),
      site: String(body.site || ''),
      ver: String(body.ver || ''),
      at: Date.now(),
    };
    this.stats.answered++;
    this.settle(cxId, answer);
    return jsonRes({ ok: true });
  }

  /** 桥答不了：把题退回队列，让另一个开着的 AI 页接手 */
  private async requeue(request: Request): Promise<Response> {
    const body = (await request.json()) as { item?: Partial<WebAITask> };
    const it = body?.item;
    if (!it || !it.cxId) return jsonRes({ ok: false, error: '缺少 item.cxId' }, 400);
    const tries = Number(it.tries || 0) + 1;
    if (tries > MAX_REQUEUE) return jsonRes({ ok: false, tries, error: '重派次数已用尽' });
    this.queue.push({
      cxId: String(it.cxId),
      text: String(it.text || ''),
      images: Array.isArray(it.images) ? (it.images as string[]) : [],
      expect: Number(it.expect) || 1,
      timeout: Number(it.timeout) || 45_000,
      ttl: Number(it.ttl) || 90_000,
      site: String(it.site || ''),
      tries,
      at: Date.now(),
    });
    this.stats.requeued++;
    return jsonRes({ ok: true, tries });
  }

  /** 搜题侧长轮询：等到答案或超时 */
  private async wait(request: Request): Promise<Response> {
    const body = (await request.json()) as { id?: string; timeoutMs?: number };
    const id = String(body?.id || '');
    if (!id) return jsonRes({ ok: false, error: '缺少 id' }, 400);

    const cached = this.answers.get(id);
    if (cached) {
      this.answers.delete(id);
      return jsonRes({ ok: true, done: !!cached.text && !cached.error, ...cached });
    }

    const timeoutMs = Math.min(Math.max(1_000, Number(body.timeoutMs) || 45_000), MAX_WAIT_MS);
    const res = await new Promise<Response>((resolve) => {
      let settled = false;
      const finish = (r: Response) => {
        if (settled) return;
        settled = true;
        resolve(r);
      };
      const timer = setTimeout(() => {
        this.stats.timedOut++;
        const arr = this.waiters.get(id);
        if (arr) {
          const next = arr.filter((f) => f !== onAnswer);
          if (next.length) this.waiters.set(id, next);
          else this.waiters.delete(id);
        }
        finish(jsonRes({ ok: true, done: false, error: `等待网页 AI 回答超时（${Math.round(timeoutMs / 1000)}s）`, timeout: true }));
      }, timeoutMs);
      const onAnswer = (a: WebAIAnswer) => {
        clearTimeout(timer);
        this.answers.delete(id);
        finish(jsonRes({ ok: true, done: !!a.text && !a.error, ...a }));
      };
      const arr = this.waiters.get(id) || [];
      arr.push(onAnswer);
      this.waiters.set(id, arr);
    });
    return res;
  }

  /** 桥在线状态 */
  private status(): Response {
    const now = Date.now();
    const sites: Array<{ host: string; ver: string; tick: boolean; cap: boolean; seenAgoMs: number }> = [];
    for (const [host, info] of this.sites) {
      if (info.at && now - info.at < BRIDGE_ONLINE_MS) {
        sites.push({ host, ver: info.ver, tick: !!info.tick, cap: now - (info.capAt || 0) < CAP_WINDOW_MS, seenAgoMs: now - info.at });
      }
    }
    this.sweep(now);
    return jsonRes({
      ok: true,
      objectId: this.state.id.toString(),
      bridgeOnline: this.lastSeenAt > 0 && now - this.lastSeenAt < BRIDGE_ONLINE_MS,
      bridgeSeenAgoMs: this.lastSeenAt ? now - this.lastSeenAt : null,
      sites,
      pending: this.queue.length,
      waiting: this.waiters.size,
      stats: this.stats,
    });
  }

  /** 清空队列（调试/应急） */
  private drain(): Response {
    const n = this.queue.length;
    this.queue = [];
    this.answers.clear();
    return jsonRes({ ok: true, dropped: n });
  }
}