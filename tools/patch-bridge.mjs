// 把 courseauto 的「网页AI桥」油猴脚本改造成 Tiku-cfw 版：
//   - 中转地址从 127.0.0.1:8790 换成自己的 Worker 域名（可在 AI 页 URL 上带 ?relay= 或用油猴菜单设置）
//   - 支持访问令牌（settings.webai_token）与 /api/probe 上报
//   - 其余 DOM 填充/发送/抓取逻辑原样保留（那是这套方案最值钱的部分）
// 用法：node tools/patch-bridge.mjs <源文件> <目标文件>
import { readFileSync, writeFileSync } from 'node:fs';

const [, , src, dst] = process.argv;
if (!src || !dst) {
  console.error('用法: node tools/patch-bridge.mjs <src.user.js> <dst.user.js>');
  process.exit(1);
}

let code = readFileSync(src, 'utf8');
const originals = code;

/** 必须命中的替换（找不到就报错，避免静默漏改） */
function must(from, to, label) {
  if (!code.includes(from)) throw new Error(`未找到待替换片段: ${label}`);
  code = code.replace(from, to);
}

// ---------- 1. 脚本头 ----------
const headerEnd = code.indexOf('// ==/UserScript==');
if (headerEnd < 0) throw new Error('脚本头缺失');
const newHeader = `// ==UserScript==
// @name         题库网页AI桥 · Tiku-cfw
// @namespace    tiku-cfw-webai
// @version      1.0.0
// @description  免 API Key 答题：从题库 Worker 取题 → 自动填入网页版 AI 输入框 → 发送 → 抓取回答 → 回传。基于 courseauto 的网页AI桥（MIT）移植。
// @author       Tiku-cfw + courseauto contributors
// @license      MIT
// @homepageURL  https://github.com/None-wu/courseauto
// @updateURL    https://raw.githubusercontent.com/None-wu/courseauto/main/userscripts/courseauto-webai-bridge.user.js
// @match        *://chat.deepseek.com/*
// @match        *://chatgpt.com/*
// @match        *://chat.openai.com/*
// @match        *://www.kimi.com/*
// @match        *://kimi.moonshot.cn/*
// @match        *://www.doubao.com/*
// @match        *://yuanbao.tencent.com/*
// @match        *://tongyi.aliyun.com/*
// @match        *://chat.qwen.ai/*
// @match        *://chatglm.cn/*
// @match        *://www.chatglm.cn/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @connect      *
// ==/UserScript==`;
code = code.slice(0, 0) + newHeader + code.slice(headerEnd + '// ==/UserScript=='.length);

// ---------- 2. 版本号 ----------
must(
  `  const BRIDGE_VER = (function () {
    try { return (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || 'unknown'; }
    catch (e) { return 'unknown'; }
  })();`,
  `  const BRIDGE_VER = (function () {
    try { return (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version) || '1.0.0'; }
    catch (e) { return '1.0.0'; }
  })();

  /* ==================== 中转地址（题库 Worker） ====================
   * 三种配置方式，优先级从高到低：
   *   ① 在本页地址栏加 ?relay=https://你的worker.workers.dev （会记住）
   *   ② 油猴菜单「设置题库 Worker 地址」
   *   ③ 直接改下面这行 DEFAULT_RELAY */
  const DEFAULT_RELAY = 'https://YOUR-WORKER.workers.dev';

  function gmv(key, def) {
    try { return (typeof GM_getValue === 'function' && GM_getValue(key, def)) || def; } catch (e) { return def; }
  }
  function smv(key, val) {
    try { if (typeof GM_setValue === 'function') GM_setValue(key, val); } catch (e) { /* ignore */ }
  }
  function normalizeRelay(u) {
    return String(u || '').trim().replace(/\\/+$/, '');
  }
  function resolveRelay() {
    try {
      const q = new URL(location.href).searchParams.get('relay');
      if (q && /^https?:\\/\\//i.test(q)) smv('tikuRelay', normalizeRelay(q));
    } catch (e) { /* ignore */ }
    let saved = '';
    try { saved = localStorage.getItem('tikuRelay') || ''; } catch (e) { /* ignore */ }
    if (!saved) saved = String(gmv('tikuRelay', '') || '');
    return normalizeRelay(saved) || normalizeRelay(DEFAULT_RELAY);
  }
  function resolveToken() {
    try {
      const q = new URL(location.href).searchParams.get('tok');
      if (q) smv('tikuToken', q);
    } catch (e) { /* ignore */ }
    let saved = '';
    try { saved = localStorage.getItem('tikuToken') || ''; } catch (e) { /* ignore */ }
    if (!saved) saved = String(gmv('tikuToken', '') || '');
    return String(saved || '').trim();
  }
  try {
    if (typeof GM_registerMenuCommand === 'function') {
      GM_registerMenuCommand('设置题库 Worker 地址', function () {
        const cur = resolveRelay();
        const v = prompt('题库 Worker 地址（如 https://tiku.example.workers.dev）', cur);
        if (v && /^https?:\\/\\//i.test(v.trim())) {
          smv('tikuRelay', normalizeRelay(v));
          try { localStorage.setItem('tikuRelay', normalizeRelay(v)); } catch (e) { /* ignore */ }
          location.reload();
        }
      });
      GM_registerMenuCommand('设置访问令牌（webai_token）', function () {
        const cur = resolveToken();
        const v = prompt('访问令牌（服务端未设置 webai_token 时留空）', cur);
        if (v !== null) {
          smv('tikuToken', v.trim());
          try { localStorage.setItem('tikuToken', v.trim()); } catch (e) { /* ignore */ }
          location.reload();
        }
      });
    }
  } catch (e) { /* 非油猴环境忽略 */ }

  const configured = function () {
    return !!RELAY && !/YOUR-WORKER/.test(RELAY);
  };`
);

// ---------- 3. RELAY 定义 ----------
must(
  `  const RELAY = (function () {
    try { return localStorage.getItem('cxRelay') || 'http://127.0.0.1:8790'; } catch (e) { return 'http://127.0.0.1:8790'; }
  })().replace(/\\/$/, '');`,
  `  const RELAY = resolveRelay();
  const TOKEN = resolveToken();
  /** 给所有中转请求统一带上令牌（服务端配了 webai_token 才校验） */
  function withTok(u) {
    if (!TOKEN) return u;
    return u + (u.indexOf('?') >= 0 ? '&' : '?') + 'tok=' + encodeURIComponent(TOKEN);
  }`
);

// ---------- 4. probeReport 里的中转地址 ----------
must(
  `      const relay = (function () { try { return localStorage.getItem('cxRelay') || 'http://127.0.0.1:8790'; } catch (e) { return 'http://127.0.0.1:8790'; } })();`,
  `      const relay = RELAY;`
);

// ---------- 5. 各处请求带令牌 ----------
must(`      await xfetch(relay + '/api/probe', {`, `      await xfetch(withTok(relay + '/api/probe'), {`, 'probe');
must(
  `      await xfetch(RELAY + '/api/webai/answer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cxId, text, error, site: location.host, ver: BRIDGE_VER })
      });`,
  `      await xfetch(withTok(RELAY + '/api/webai/answer'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cxId, text, error, site: location.host, ver: BRIDGE_VER })
      });`,
  'storeRelayAnswer'
);
must(
  `      const r = await xfetch(RELAY + '/api/webai/next?site=' + encodeURIComponent(location.host) + '&v=' + encodeURIComponent(BRIDGE_VER) + '&cap=' + (cap ? 1 : 0) + '&tick=' + (ticker ? 1 : 0), { method: 'GET' });`,
  `      const r = await xfetch(withTok(RELAY + '/api/webai/next?site=' + encodeURIComponent(location.host) + '&v=' + encodeURIComponent(BRIDGE_VER) + '&cap=' + (cap ? 1 : 0) + '&tick=' + (ticker ? 1 : 0)), { method: 'GET' });`,
  'next'
);
must(
  `          await xfetch(RELAY + '/api/webai/answer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cxId: item.cxId, text, site: location.host, ver: BRIDGE_VER })
          });`,
  `          await xfetch(withTok(RELAY + '/api/webai/answer'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cxId: item.cxId, text, site: location.host, ver: BRIDGE_VER })
          });`,
  'relayLoop answer'
);
must(
  `              const rr = await xfetch(RELAY + '/api/webai/requeue', {`,
  `              const rr = await xfetch(withTok(RELAY + '/api/webai/requeue'), {`,
  'requeue'
);
must(
  `            await xfetch(RELAY + '/api/webai/answer', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ cxId: item.cxId, text: '', error: emsg, site: location.host, ver: BRIDGE_VER })
            });`,
  `            await xfetch(withTok(RELAY + '/api/webai/answer'), {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ cxId: item.cxId, text: '', error: emsg, site: location.host, ver: BRIDGE_VER })
            });`,
  'relayLoop error answer'
);

// ---------- 6. 角标：显示中转地址配置状态 ----------
must(
  `        el.textContent = '桥 ' + BRIDGE_VER;`,
  `        el.textContent = configured() ? ('桥 ' + BRIDGE_VER) : '桥未配置中转地址';
        if (!configured()) el.title = '在本页地址栏加 ?relay=https://你的worker.workers.dev 后回车（会自动记住）';`
);

if (code === originals) throw new Error('没有任何改动，检查源文件是否已打过补丁');
writeFileSync(dst, code, 'utf8');
console.log('已生成:', dst, code.length, 'chars');