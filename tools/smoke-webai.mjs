// 端到端冒烟：本地 wrangler dev 上模拟「题库服务 ↔ 网页AI桥 ↔ OCS 搜题」
// 用法: node tools/smoke-webai.mjs [base] [apiKey]
// 流程：桥心跳 → OCS 发起搜题 → 桥取题并回传答案 → 搜题返回答案 → 再搜一次验证缓存命中
const BASE = (process.argv[2] || 'http://127.0.0.1:8799').replace(/\/$/, '');
const KEY = process.argv[3] || 'tk_smoke00000000000000000000000000';
const SITE = 'chat.deepseek.com';

const j = async (p, opt) => {
  const r = await fetch(BASE + p, opt);
  const t = await r.text();
  try {
    return { status: r.status, body: JSON.parse(t) };
  } catch {
    return { status: r.status, body: t };
  }
};

async function bridgePoll() {
  const r = await j(`/api/webai/next?site=${SITE}&v=1.0.0&cap=1&tick=1`);
  return r.body;
}

async function main() {
  console.log('· health:', (await j('/api/health')).status);

  // ① 桥上线（两次心跳，其中一次带 cap=1 表示页面有输入框）
  await bridgePoll();
  await new Promise((r) => setTimeout(r, 100));
  const st = await j('/api/webai/status');
  console.log('· 桥状态:', JSON.stringify({ online: st.body.bridgeOnline, sites: st.body.sites?.map((s) => s.host), mode: st.body.mode }));

  // ② 桥的后台循环：每 400ms 来取题，取到就「作答」回传
  let stop = false;
  let served = 0;
  const loop = (async () => {
    while (!stop) {
      try {
        const o = await bridgePoll();
        if (o && o.item && o.item.cxId) {
          served++;
          console.log('· 桥取到题目:', JSON.stringify(o.item.text.slice(0, 40)), '…');
          await new Promise((r) => setTimeout(r, 150)); // 模拟填充+发送+抓回复的耗时
          await j('/api/webai/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cxId: o.item.cxId, text: '思考：7 是质数。\n答案：B', site: SITE, ver: '1.0.0' }),
          });
          console.log('· 桥已回传答案');
        }
      } catch (e) {
        console.log('! 桥轮询异常', e.message);
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  })();

  // ③ OCS 搜题（不配任何 API Key 渠道，只靠网页 AI）
  const t0 = Date.now();
  const search = await j('/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
    body: JSON.stringify({ title: '以下哪个是质数？', type: 'single', options: 'A. 4\nB. 7\nC. 9' }),
  });
  const ms = Date.now() - t0;
  console.log('· 搜题响应:', JSON.stringify(search.body), `(${ms}ms)`);

  // ④ 再搜同一题：应直接命中 D1 缓存（此时桥已停，证明不需要每次都有桥）
  stop = true;
  await loop;
  const cached = await j('/api/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
    body: JSON.stringify({ title: '以下哪个是质数？', type: 'single', options: 'A. 4\nB. 7\nC. 9' }),
  });
  console.log('· 二次搜题（缓存）:', JSON.stringify(cached.body));

  const ok =
    search.body?.code === 1 &&
    String(search.body?.answer || '').includes('B') &&
    cached.body?.code === 1 &&
    served === 1;
  console.log(ok ? '\n✅ 冒烟通过：免 Key 链路（桥 → DO → 题库 → 缓存）全部打通' : '\n❌ 冒烟失败');
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('冒烟异常:', e);
  process.exit(1);
});