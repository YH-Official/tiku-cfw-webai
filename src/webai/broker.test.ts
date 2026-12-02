import { describe, it, expect } from 'vitest';
import { WebAIBridge, cmpVer } from './broker';

/** 最小可用的 DurableObjectState 替身（本 DO 只用 state.id 做诊断输出） */
function fakeState(): DurableObjectState {
  return { id: { toString: () => 'test-object' } } as unknown as DurableObjectState;
}

function post(path: string, body: unknown): Request {
  return new Request('https://webai.internal' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function json(res: Response): Promise<Record<string, unknown>> {
  return (await res.json()) as Record<string, unknown>;
}

describe('cmpVer（桥版本压制）', () => {
  it('按数字段比较', () => {
    expect(cmpVer('1.2.0', '1.1.9')).toBe(1);
    expect(cmpVer('1.0.0', '1.0.0')).toBe(0);
    expect(cmpVer('1.0', '1.0.1')).toBe(-1);
  });
});

describe('WebAIBridge（题目中转队列）', () => {
  it('入队 → 桥取题 → 回传答案 → 等待方拿到答案', async () => {
    const broker = new WebAIBridge(fakeState());

    const enq = await json(
      await broker.fetch(post('/enqueue', { text: '1+1 等于几？', timeout: 5000 }))
    );
    expect(enq.ok).toBe(true);
    const cxId = String(enq.cxId);

    const next = await json(await broker.fetch(new Request('https://webai.internal/next?site=chat.deepseek.com&v=1.0.0&cap=1')));
    const item = next.item as { cxId: string; text: string } | null;
    expect(item?.cxId).toBe(cxId);
    expect(item?.text).toBe('1+1 等于几？');

    // 等待方先挂起，桥后回传
    const waiting = broker.fetch(post('/wait', { id: cxId, timeoutMs: 2000 }));
    await new Promise((r) => setTimeout(r, 20));
    await broker.fetch(
      post('/answer', { cxId, text: '答案：2', site: 'chat.deepseek.com', ver: '1.0.0' })
    );
    const got = await json(await waiting);
    expect(got.done).toBe(true);
    expect(got.text).toBe('答案：2');
    expect(got.site).toBe('chat.deepseek.com');
  });

  it('答案先到也能被 /wait 取到（不丢答案）', async () => {
    const broker = new WebAIBridge(fakeState());
    const enq = await json(await broker.fetch(post('/enqueue', { text: 'q', timeout: 5000 })));
    const cxId = String(enq.cxId);
    await broker.fetch(post('/answer', { cxId, text: '答案：A' }));
    const got = await json(await broker.fetch(post('/wait', { id: cxId, timeoutMs: 500 })));
    expect(got.done).toBe(true);
    expect(got.text).toBe('答案：A');
  });

  it('等不到答案时按超时返回 timeout 标记', async () => {
    const broker = new WebAIBridge(fakeState());
    const enq = await json(await broker.fetch(post('/enqueue', { text: 'q', timeout: 5000 })));
    const got = await json(
      await broker.fetch(post('/wait', { id: String(enq.cxId), timeoutMs: 1000 }))
    );
    expect(got.done).toBe(false);
    expect(got.timeout).toBe(true);
  });

  it('桥答不了可退回队列，重派超过上限后拒绝', async () => {
    const broker = new WebAIBridge(fakeState());
    const enq = await json(await broker.fetch(post('/enqueue', { text: 'q', timeout: 5000 })));
    const item = (await json(await broker.fetch(new Request('https://webai.internal/next?cap=1')))).item as Record<string, unknown>;

    const r1 = await json(await broker.fetch(post('/requeue', { item })));
    expect(r1.ok).toBe(true);
    const back1 = (await json(await broker.fetch(new Request('https://webai.internal/next?cap=1')))).item as Record<string, unknown>;
    expect(back1.cxId).toBe(enq.cxId);

    const r2 = await json(await broker.fetch(post('/requeue', { item: back1 })));
    expect(r2.ok).toBe(true);
    const back2 = (await json(await broker.fetch(new Request('https://webai.internal/next?cap=1')))).item as Record<string, unknown>;

    const r3 = await json(await broker.fetch(post('/requeue', { item: back2 })));
    expect(r3.ok).toBe(false); // tries 已超过 MAX_REQUEUE
  });

  it('没有输入框的页面不派题', async () => {
    const broker = new WebAIBridge(fakeState());
    // 先上报「本页有输入框」
    await broker.fetch(new Request('https://webai.internal/next?site=chat.deepseek.com&cap=1'));
    await broker.fetch(post('/enqueue', { text: 'q', timeout: 5000 }));
    // 再上报「没有输入框」：30s 内不派题
    const res = await json(await broker.fetch(new Request('https://webai.internal/next?site=chat.deepseek.com&cap=0')));
    expect(res.item).toBe(null);
    expect(res.noInput).toBe(true);
  });

  it('低版本桥被更高版本压制（只轮询不取题）', async () => {
    const broker = new WebAIBridge(fakeState());
    await broker.fetch(post('/enqueue', { text: 'q', timeout: 5000 }));
    await broker.fetch(new Request('https://webai.internal/next?site=chat.deepseek.com&v=1.3.0&cap=1'));
    const res = await json(await broker.fetch(new Request('https://webai.internal/next?site=chat.deepseek.com&v=1.1.0&cap=1')));
    expect(res.item).toBe(null);
    expect(res.stale).toBe(true);
    expect(res.current).toBe('1.3.0');
  });

  it('站点定向：站点不匹配的桥取不到题', async () => {
    const broker = new WebAIBridge(fakeState());
    await broker.fetch(post('/enqueue', { text: 'q', site: 'www.kimi.com', timeout: 5000 }));
    const res = await json(await broker.fetch(new Request('https://webai.internal/next?site=chat.deepseek.com&v=1.0.0&cap=1')));
    expect(res.item).toBe(null);
  });

  it('/status 汇总在线桥与队列', async () => {
    const broker = new WebAIBridge(fakeState());
    await broker.fetch(post('/enqueue', { text: 'q', timeout: 5000 }));
    await broker.fetch(new Request('https://webai.internal/next?site=yuanbao.tencent.com&v=1.3.4&cap=1'));
    await broker.fetch(post('/enqueue', { text: 'q2', timeout: 5000 }));
    const st = await json(await broker.fetch(new Request('https://webai.internal/status')));
    expect(st.bridgeOnline).toBe(true);
    expect(st.pending).toBe(1);
    const sites = st.sites as Array<{ host: string; ver: string }>;
    expect(sites[0].host).toBe('yuanbao.tencent.com');
    expect(sites[0].ver).toBe('1.3.4');
  });

  it('过期题目被淘汰，不再派给桥', async () => {
    const broker = new WebAIBridge(fakeState());
    // ttl 最小 90s，这里直接构造一条超期题目：入队后手动把 at 改成很早
    const enq = await json(await broker.fetch(post('/enqueue', { text: 'old', timeout: 5000 })));
    const internal = broker as unknown as { queue: Array<{ at: number }> };
    internal.queue.forEach((t) => {
      t.at = Date.now() - 10 * 60 * 1000;
    });
    const res = await json(await broker.fetch(new Request('https://webai.internal/next?cap=1')));
    expect(res.item).toBe(null);
    expect(String(enq.cxId)).toBeTruthy();
  });
});