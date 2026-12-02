# 网页 AI 免 Key 答题（WebAI Bridge）

> 把 [courseauto](https://github.com/None-wu/courseauto) 的「网页 AI 桥」搬到 Cloudflare Worker，
> 与 [Tiku-cfw](https://github.com/EchoPing07/Tiku-cfw) 的题库链路合并：**不填任何 API Key 也能自动出答案**。

---

## 1. 原项目是怎么做到「免 Key」的

`courseauto` 的答案不是来自任何 API，而是**借你浏览器里已经登录的网页版 AI**：

```
┌─────────────┐  postMessage / HTTP   ┌──────────────┐   DOM 操作   ┌──────────────────┐
│ 刷课助手主脚本 │ ───────────────────▶ │ 网页AI桥(油猴) │ ──────────▶ │ chat.deepseek.com │
│ (题库侧)     │ ◀─────────────────── │              │ ◀────────── │ 元宝/Kimi/豆包…   │
└─────────────┘        答案            └──────────────┘   抓取回复    └──────────────────┘
```

核心在两块代码：

### 1.1 桥梁脚本 `userscripts/courseauto-webai-bridge.user.js`

它注入到 AI 站点页面，做四件事：

| 环节 | 做法（关键细节） |
|------|------------------|
| **取题** | 每 2s `GET {中继}/api/webai/next?site=<host>&v=<版本>&cap=<有没有输入框>&tick=<是否跑在 Worker 定时器上>`；服务端按站点派题 |
| **填题** | `textarea/input` 走 `execCommand('insertText')`（受控组件只改 `value` 不更新框架 state，发送键会一直是灰的）；富文本走「全选删除 + 模拟 paste + `insertText`」 |
| **发送** | 先按语义按钮找（发送/send/submit）；找不到就在输入条父容器里找「含 svg 的小尺寸可点元素」，按"最靠右 + 类名含 primary/send"排序逐个试，点完**校验编辑器是否被清空**；全失败再补一串 pointer/mouse 事件 + 回车 |
| **抓回复** | 双路径：① 已知回复选择器出现新节点；② 不认类名，用「题目末尾 40 字」当锚点，从聊天容器文本里切出锚点之后的内容。判定"说完"靠：文本稳定 1.5s（有操作栏时 800ms）+ 二次确认 1~2s + 不在生成中（发送键变成"停止"）+ 整卷题号覆盖检查 |

另外还有两个工程细节值得抄：

- **节流免疫时钟**：后台标签页的 `setTimeout` 会被浏览器压到 1 次/分钟，桥改用专用 Web Worker 里 `setInterval` 发 tick 驱动所有等待，否则"刷久了就答不上"。
- **结构自愈**：找不到输入框/回复区时把页面 DOM 概况 `POST /api/probe` 回来，据此给站点写新选择器。

### 1.2 中继 `local/core.mjs`（内存队列）

| 端点 | 作用 |
|------|------|
| `POST /api/webai/ask` | 主脚本放题，返回 `cxId` |
| `GET /api/webai/next` | 桥取题（带 `site/v/cap/tick`），顺带做**版本压制**与「没有输入框的页面不派题」 |
| `POST /api/webai/answer` | 桥回传答案（`cxId/text/error/site/ver`） |
| `POST /api/webai/requeue` | 桥答不了把题退回，最多重派 2 次 |
| `GET /api/webai/status` | 桥在线状态（30s 窗口） |
| `GET /api/webai/answer/:cxId` | 主脚本轮询取答案（取走即删） |

题目 TTL 90s（或 `timeout`），答案写两份（`postMessage` + 中继），回程丢一条还有另一条兜底。

---

## 2. 搬到 Worker 上要解决什么

| 原生实现 | 搬到 Worker 后的问题 | 本项目做法 |
|----------|----------------------|-----------|
| 单进程内存队列 | Worker 是多 isolate，没有"唯一内存" | 用 **Durable Object**（`WebAIBridge`）做全局唯一队列，天然单实例 |
| 主脚本 `sleep` 轮询答案 | Worker 里 sleep 轮询既浪费 CPU 又要写库 | DO 提供 `POST /wait` **长轮询**：请求挂住，答案一到立刻返回 |
| 桥访问 `127.0.0.1:8790` | 没有本机服务了 | 桥直接访问你的 Worker 域名（`?relay=` 参数或油猴菜单配置） |
| 只回传文本给刷课助手 | 题库服务要的是"可入库的答案 + 日志 + 缓存" | 复用 Tiku-cfw 的提示词协议、答案解析、D1 缓存、搜索日志与尝试链 |

### 2.1 协议映射（与 courseauto 完全一致的部分保留原样）

| courseauto 端点 | 本项目端点 | 说明 |
|-----------------|-----------|------|
| `POST /api/webai/ask` | 内部（`/api/webai/test` 自测可用） | 搜题请求由 `dispatchAI` 直接投递到 DO，不需要对外暴露 |
| `GET /api/webai/next` | `GET /api/webai/next` | 同样的 `site/v/cap/tick` 参数、版本压制、`noInput` 逻辑 |
| `POST /api/webai/answer` | `POST /api/webai/answer` | 同样的 `cxId/text/error/site/ver` |
| `POST /api/webai/requeue` | `POST /api/webai/requeue` | 最多重派 2 次 |
| `GET /api/webai/status` | `GET /api/webai/status` | 30s 在线窗口 + 站点列表 + 队列长度 |
| `POST /api/probe` | `POST /api/probe` | 落 D1 `webai_probe` 表（保留最近 200 条） |
| `GET /api/webai/answer/:cxId` | DO `POST /wait` | 长轮询取代轮询 |

### 2.2 时序（一次 OCS 搜题）

```
OCS ──POST /api/search──▶ Worker ──▶ dispatchAI
                                     │ ① settings 读 webai_*（15s 缓存）
                                     │ ② assertBridgeReady：DO /status，桥不在线就立刻失败
                                     │ ③ prepareWebAIRequest：拼提示词 + 图片转 base64
                                     ├─▶ DO /enqueue  → { cxId }
                                     └─▶ DO /wait     ──┐（挂住，最长 webai_timeout 秒）
                                                        │
桥（浏览器）──GET /api/webai/next──▶ DO ──▶ 返回题目 ────┘
桥：填输入框 → 发送 → 等回复稳定 → POST /api/webai/answer
                                                        │
DO：settle(cxId) → /wait 立即返回 ◀──────────────────────┘
Worker：extractWebAIAnswer → parseAIAnswer → 写 D1 缓存/日志 → 返回 OCS
```

---

## 3. 代码结构

```
src/webai/
├── types.ts       # 任务/答案/配置/错误类型
├── broker.ts      # ★ Durable Object：队列、长轮询、版本压制、重派、状态
├── config.ts      # settings 读取（webai_*，15s isolate 缓存）
├── prompt.ts      # 拼「网页 AI 一条消息」（系统提示词 + 题干 + 输出协议）
├── prepare.ts     # 图片归一：inline base64 / 远程 URL 抓取 → data URL
├── dispatch.ts    # 搜题侧客户端：assertBridgeReady + enqueue + wait
├── answer.ts      # 回复清洗 → 抠「答案：X」→ 复用 parseAIAnswer
└── routes.ts      # /api/webai/* 与 /api/probe 的 HTTP 入口（强制 CORS *）

src/ai/dispatcher.ts   # 新增「网页 AI 通道」，按 webai_mode 决定顺序
src/web/webai.html     # /webai 诊断页：桥在线状态、安装引导、自测
src/web/userscripts/tiku-webai-bridge.user.js   # 桥梁脚本（courseauto 桥的移植版）
tools/patch-bridge.mjs # 从上游重新生成桥梁脚本（保留 DOM 逻辑，只换中继与令牌）
tools/smoke-webai.mjs  # 本地端到端冒烟（桥 → DO → 题库 → 缓存）
migrations/0012_webai.sql # webai_* 设置默认值 + webai_probe 表
```

### 3.1 与题库链路的融合点

- **提示词**：网页版 AI 没有 system 角色，`buildWebAIPrompt()` 把系统提示词整段拼进用户消息，
  并在末尾加输出协议（最后一行 `答案：X`），保证回复可稳定解析。
- **解析**：`extractWebAIAnswer()` 先洗掉「已深度思考（用时 6 秒）」「内容由 AI 生成」这类噪声，
  取最后一行 `答案：X`；抠不到就退化（短回复整段 / 长回复末行），最后交给与 API 渠道**同一个**
  `parseAIAnswer()`（字母归一化、多选 `#`、判断题标准化）。
- **缓存**：仍走 `performSearch` 的 D1 缓存与入库门槛（拒答/空答案不入库），所以同一道题第二次
  直接命中缓存，不需要桥在线。
- **日志**：`search_logs.ai_channel` 记为 `网页AI(chat.deepseek.com)`，`attempts` 里记一条
  `key: (无 Key · 网页 AI)`，与多模型调度链路并列展示。

---

## 4. 部署与使用

### 4.1 部署

```bash
npx wrangler d1 execute tiku-cfw-db --file=migrations/0012_webai.sql   # 加设置项与探针表
npx wrangler deploy                                                     # 带 WEBAI Durable Object 一起上
```

`wrangler.toml` 已含 DO 绑定与首次迁移声明（`new_sqlite_classes`，免费计划可用）：

```toml
[[durable_objects.bindings]]
name = "WEBAI"
class_name = "WebAIBridge"

[[migrations]]
tag = "v1"
new_sqlite_classes = ["WebAIBridge"]
```

### 4.2 配桥（三步）

1. 打开 `https://你的域名/webai`，下载并安装 `tiku-webai-bridge.user.js`（Tampermonkey / Violentmonkey）。
2. 在该页选一个 AI 站点点「打开并带上中转地址」——它会在地址后加 `?relay=https://你的域名`，
   脚本会记住（也可用油猴菜单「设置题库 Worker 地址」）。
3. 保持这个标签页开着并已登录。`/webai` 页面会显示「桥在线」，此时 OCS 搜题就会走免 Key 通道。

### 4.3 配置项（管理面板 → 系统设置，或 `PUT /api/admin/settings`）

| 键 | 默认 | 说明 |
|----|------|------|
| `webai_enabled` | `1` | 总开关 |
| `webai_mode` | `fallback` | `fallback` 渠道优先、没配 Key/全挂才用网页 AI；`prefer` 网页 AI 优先、失败再走渠道；`only` 只用网页 AI |
| `webai_timeout` | `45` | 等桥作答的秒数（5~120） |
| `webai_site` | 空 | 只派给指定站点（如 `chat.deepseek.com`），空=任意在线桥 |
| `webai_prompt` | 空 | 追加到提示词末尾的自定义要求 |
| `webai_token` | 空 | 桥访问令牌；公开部署建议设置，否则任何人可来取题/伪造答案 |
| `webai_max_images` | `3` | 单题最多带几张图（0~6） |

> 只想白嫖、不配任何 Key：保持 `webai_enabled=1` + `webai_mode=only`，`ai_channels` 留空即可。
> 想两者都要：`prefer`（快问网页 AI）或 `fallback`（省钱，先用自己的 Key）。

### 4.4 自测

```bash
# 桥在线后，用题库 API Key 投一道题并等答案
curl -X POST https://你的域名/api/webai/test \
  -H "Authorization: Bearer tk_xxx" -H "Content-Type: application/json" \
  -d '{"title":"以下哪个是质数？","type":"single","options":"A. 4\nB. 7"}'
```

本地端到端（会启动 `wrangler dev` 并在 Node 里模拟桥）：

```bash
npx wrangler dev --port 8799          # 另开一个终端
node tools/smoke-webai.mjs http://127.0.0.1:8799 tk_xxx
```

---

## 5. 排错

| 现象 | 原因 / 处理 |
|------|-------------|
| 搜题返回「网页 AI 桥不在线」 | AI 标签页关了、脚本没装、`?relay=` 没设对，或该页浏览器后台被冻结。打开 `/webai` 看是否有站点亮着 |
| 桥在线但「回复中没有可用答案」 | 站点改版导致选择器失效。看 `/webai` 与 D1 `webai_probe` 表里的上报，按新 DOM 调 `INPUT_SELECTORS` / `REPLY_SELECTORS` |
| 一直「等待超时」 | 网页版 AI 在生成长回答，或该账号被限流。调大 `webai_timeout`，或换站点 |
| 题目里有图但模型看不到 | 图是内嵌在题干里的图床地址且下载失败（防盗链）。桥只能上传 Worker 拿得到的图；把 `webai_max_images` 调大或改用能直连的图床 |
| 队列持续堆积 | 有多个桥但都不「cap」（页面没有输入框）。关掉多余标签页，只留一个已进入对话页的 |
| 版本压制误伤 | 同一站点开着新旧两版脚本，30s 内低版本只轮询不取题；刷新旧标签页即可 |

## 6. 与上游的关系

- 桥梁脚本的 DOM 逻辑来自 `courseauto`（MIT）：`tools/patch-bridge.mjs` 只替换脚本头、
  中继地址解析与令牌注入，其余原样保留，便于日后跟进上游修复。
- 免 Key 的**思想**（用已登录的网页版 AI 代答）来自 `courseauto`；**契约**（推题/取题/回传/重派）
  保持与其中继一致，因此第三方按该协议写的桥也能直接接。