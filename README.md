# Tiku-cfw · 网页 AI 免 Key 版

> 基于 Cloudflare Worker 的 AI 题库服务，兼容 [OCS 网课助手](https://docs.ocsjs.com) AnswererWrapper 规范。
> 已合并 [courseauto](https://github.com/None-wu/courseauto) 的「网页 AI 桥」：**不填任何 API Key，也能靠你已登录的网页版 AI 自动答题**（见 [docs/webai.md](docs/webai.md)）。

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

[![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/YH-Official/tiku-cfw-webai)

## 一键部署

| 方式 | 命令 / 操作 | 适合 |
|------|------------|------|
| **A. 一条命令（推荐）** | `npx wrangler login` → `npm run deploy:setup -- --domain tiku.你的域名.com` | 有 Node ≥ 20 的机器，全自动：建 D1 → 跑迁移 → 下发密钥 → 绑域名 → 部署 → 生成 API Key |
| **B. 点按钮** | 上方 `Deploy to Cloudflare Workers` | 零本地环境，点一下把仓库克隆进你的 Cloudflare 账号并部署 |

**方式 A** 跑完会打印 Worker 地址、管理员密码、题库 API Key，并生成可直接粘贴的 `ocs-config.json`。

> `--domain` 强烈建议加：`*.workers.dev` 在国内会被 DNS 污染，浏览器直连报
> `TypeError: Failed to fetch`（详见[排错](#workersdev-打不开怎么办failed-to-fetch-的头号原因)）。
> 域名必须已托管在同一个 Cloudflare 账号下；不加该参数则只部署 workers.dev 入口。

**方式 B** 是 Cloudflare 的 Deploy 按钮：它只负责把 Worker + Durable Object 部署起来，
D1 数据库与表结构需要补两步（按钮部署后到仓库的 Actions 里跑一次即可）：

1. 点击按钮 → 授权 GitHub 与 Cloudflare → 完成部署（若提示 D1 绑定无效，先到 Cloudflare 控制台
   「Storage & Databases → D1」新建 `tiku-cfw-db`，把 `database_id` 填进自己 fork 的 `wrangler.toml` 再重新点一次）。
2. 在自己的 fork 里配置三个 Secrets（`CLOUDFLARE_API_TOKEN`、`CLOUDFLARE_ACCOUNT_ID`、`D1_DATABASE_ID`），
   然后手动运行一次 **Actions → Migrate**（建表 + 写入 `webai_*` 设置），再运行 **Actions → Deploy**。

> 两种方式都不需要填任何 AI API Key：默认 `webai_mode=fallback`，没配渠道时自动使用网页 AI 桥。
> 部署完打开 `https://<你的子域>.workers.dev/webai` 安装油猴脚本即可（详见 [docs/webai.md](docs/webai.md)）。

### 部署后必做

```bash
# 设置管理密钥（方式 A 会自动做；方式 B 请在控制台或本地执行）
echo '{"ADMIN_PASSWORD":"你的强密码","JWT_SECRET":"随机 64 位 hex"}' > .secrets.json
npx wrangler secret bulk .secrets.json && rm .secrets.json
```

- 管理面板：`https://<你的子域>.workers.dev/`
- 桥状态页：`https://<你的子域>.workers.dev/webai`
- OCS 配置：面板里「题库密钥 → 复制 OCS 配置」，或参考 [ocs-config.example.json](ocs-config.example.json)

## 简介

Tiku-cfw 是一个部署在 Cloudflare Workers 上的 AI 题库服务。它接收来自 OCS 网课助手脚本的搜题请求，先查询本地缓存（D1 数据库），未命中时调用 AI 大模型生成答案并自动缓存，避免重复消耗 Token。

本版本在原有「API Key 渠道」之外增加了一条**零成本通道**：题目经 Durable Object 队列投递给浏览器里开着的 AI 网页
（DeepSeek / 元宝 / Kimi / 豆包 / 通义 / Qwen / GLM / ChatGPT），由油猴脚本代填代答再回传。
两种通道共用同一套提示词协议、答案解析、题库缓存与日志，可在设置里用 `webai_mode` 决定优先级。

### 核心特性

- 🆓 **免 Key 答题** — 移植 courseauto 的网页 AI 桥：油猴脚本在你的 AI 网页里自动填题/发送/抓回复，Worker 侧用 Durable Object 排队与长轮询，全程不需要任何 API Key
- 🔍 **OCS 兼容** — 搜题接口完全兼容 OCS `AnswererWrapper` 规范，配置即用
- 🤖 **多模型调度** — 模型条目化（一个条目 = 端点 + 模型 + 单 Key + 权重 + 视觉开关 + 思考等级），加权随机分流 + 失败自动熔断冷却（到期自动恢复，无需人工重置），支持一键测试连通（成功自动恢复）
- 💾 **智能缓存** — 题目归一化后精确匹配，命中缓存秒回，永不过期
- 🖼️ **图片支持** — 带图题目自动路由到支持视觉的模型（可开关绕过纯文本模型）；支持 OCS 5.x **图片题优化**（直接接收 base64 图与 `[图片N]` 占位文本，按原位内联），也支持题干内嵌图片 URL 的服务端抓取；纯文本题默认全量模型参与，可在设置中限定仅纯文本模型
- 📊 **Web 管理面板** — 仪表盘（题库查询 + Token 用量双分区、14 天趋势图）、题库管理、在线搜题、题库密钥管理、模型列表配置、搜索日志（含 Token 用量与答案纠错）
- 🌓 **明暗主题** — 跟随系统或手动切换
- 🚀 **零成本部署** — Cloudflare Workers 免费额度 + D1 免费额度 + GitHub Actions 自动部署

## 技术栈

| 层级 | 技术 |
|------|------|
| 运行时 | Cloudflare Workers |
| 数据库 | Cloudflare D1 (SQLite) |
| AI | OpenAI 兼容接口 |
| 语言 | TypeScript |
| 前端 | Tailwind CSS + 原生 JS SPA |
| 部署 | GitHub Actions → Cloudflare Workers |

## 部署细节

### GitHub Actions 自动部署

全程在浏览器中操作，无需安装任何命令行工具。

#### 1. Fork / 使用此模板

点击 GitHub 仓库的 **Use this template** 或 **Fork** 创建自己的仓库。

#### 2. 创建 D1 数据库

登录 [Cloudflare 控制台](https://dash.cloudflare.com/) → **Workers & Pages** → **D1** → **Create database**，名称填 `tiku-cfw-db`，创建后复制 **Database ID**。

#### 3. 创建 API Token

访问 [API Tokens](https://dash.cloudflare.com/profile/api-tokens) → **Create Token** → 选择 **Edit Cloudflare Workers** 模板 → 权限中添加 **D1** → **Edit** → 创建后复制。

#### 4. 获取 Account ID

在 Cloudflare 控制台首页右侧栏可以看到 **Account ID**。

#### 5. 设置 GitHub Secrets

在仓库 **Settings** → **Secrets and variables** → **Actions** → **New repository secret**：

| Secret 名称 | 值 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 步骤 3 的 Token |
| `CLOUDFLARE_ACCOUNT_ID` | 步骤 4 的 Account ID |
| `D1_DATABASE_ID` | 步骤 2 的 Database ID |

#### 6. 运行数据库迁移

在仓库 **Actions** 标签页 → 选择 **Migrate** → **Run workflow** → 等待执行完成。

#### 7. 部署

推送代码到 `main` 分支，**Deploy** workflow 自动触发。也可以在 **Actions** → **Deploy** → **Run workflow** 手动触发。

#### 8. 设置生产密钥（可选但建议）

在 Cloudflare 控制台 → Worker 详情 → **Settings** → **Variables and Secrets**：

| 变量名 | 类型 | 说明 |
|---|---|---|
| `ADMIN_PASSWORD` | Secret | 管理面板登录密码 |
| `JWT_SECRET` | Secret | JWT 签名密钥（随机字符串） |

不设置则使用默认值（`password` / `change-me-in-production`）。

#### 9. 访问

部署成功后访问 `https://tiku-cfw.<your-subdomain>.workers.dev`，用密码登录管理面板。

---

### 命令行部署

```bash
git clone https://github.com/YH-Official/tiku-cfw-webai.git
cd tiku-cfw-webai
npm install
npx wrangler login

# ★ 一条命令全自动：建 D1 → 迁移 → 下发密钥 → 部署 → 生成 API Key
npm run deploy:setup

# ── 下面是它内部做的事，想手动控制时逐步执行 ──
# npx wrangler d1 create tiku-cfw-db              # 把返回的 database_id 填进 wrangler.toml
# npx wrangler d1 execute tiku-cfw-db --remote --file=migrations/0001_init.sql
# npx wrangler d1 execute tiku-cfw-db --remote --file=migrations/0002_seed.sql
# npx wrangler d1 execute tiku-cfw-db --remote --file=migrations/0012_webai.sql
# npx wrangler deploy
# npx wrangler secret put ADMIN_PASSWORD
# npx wrangler secret put JWT_SECRET
```

> `npm run deploy:setup` 不会改动仓库里的 `wrangler.toml`，真实 D1 ID 写在
> `wrangler.local.toml`（已 gitignore）；之后再次部署用 `npm run deploy:local`。

---

### 本地开发

```bash
npm install                 # Node ≥ 20（本机若设了 NODE_ENV=production，加 --include=dev）
npm run db:migrate:local   # 本地建表
npm run db:seed:local      # 写入初始数据
npm run db:migrate:share:local  # 密钥分享功能（0004，可选）
npm run db:migrate:token:local  # Token 用量统计（0005，可选，不执行则仪表盘 Token 显示为 0）
npm run db:migrate:rate:local   # 登录/搜题限流（0006，可选，不执行则限流不生效）
npm run db:migrate:params:local # 默认参数调整 + 思考参数列（0009，可选）
npm run db:migrate:imgpat:local # 图片 URL 匹配模式设置（0010，可选，不执行则用内置默认）
npm run db:migrate:think:local # 思考等级列 + 纯文本路由设置（0011，可选，不执行则思考等级与绕过开关不可用）
npm run db:migrate:webai:local # 网页 AI 免 Key 通道（0012，可选，不执行则 webai_* 设置与探针表缺失）
npm run dev                 # 启动开发服务器 → http://localhost:8787（/webai = 桥状态页）

node tools/smoke-webai.mjs http://127.0.0.1:8787 tk_xxx   # 端到端冒烟：模拟桥跑通免 Key 答题

npm test                    # 单元测试
npm run typecheck           # 类型检查
```

依赖版本：`wrangler ^4`（v3 已弃用）、`@cloudflare/workers-types ^5`、`typescript ^5.9`。

> ⚠️ 不要直接升 TypeScript 7：本项目的 `tsconfig.json` 使用了 `baseUrl` + `paths`，
> TS 7 已移除 `baseUrl`（报 TS5102）。若需升级，先把 `@/*` 别名改成相对路径导入。

默认密码 `password`。

### 密钥分享链接

管理面板「题库密钥」页面可为每个密钥单独开启「分享 OCS 配置」开关，开启后生成免登录链接（`/share.html?token=...`），打开即可查看并复制完整的 OCS 配置。关闭开关或密钥被禁用/过期后链接立即失效。注意：配置中包含题库密钥，请勿将链接转发给他人。

---

## 安全须知

- **密钥明文存储**：题库密钥与各 AI 渠道的 API Key 以明文保存在 D1 数据库中，管理面板可直接查看。拿到 D1 访问权即拿到全部密钥，请勿将 D1 凭据泄露给他人；建议为 AI 渠道使用可设置消费上限、可随时作废的独立 Key，并定期轮换。
- **分享链接即密钥**：开启「分享 OCS 配置」后，链接内含题库密钥，任何拿到链接的人都能消耗你的 AI 额度。仅在必要时开启，用完及时关闭（关闭后链接立即失效）。
- **接口限流**：登录接口按 IP 限流（5 分钟 10 次尝试）；搜题接口按密钥限流（默认每分钟 120 次，可在「系统设置 → 搜题限流」调整，0 = 不限流）。持续收到 429 请检查客户端是否异常重试。限流依赖迁移 0006，未执行时自动放行。
- 生产环境务必通过 Cloudflare 控制台或 `wrangler secret put` 设置 `ADMIN_PASSWORD` 与 `JWT_SECRET`，不要使用默认值。

---

## 使用指南

### 1. 配置模型

在管理面板「模型列表」页面：
1. 添加模型条目（填写 API 地址、模型 ID、权重、API Key，按需开启「支持视觉」与「思考等级」）
   - 「支持视觉」开关：开启后该模型既答文本题也答带图题（列表显示「文本/图片」双标签）；带图题只会调度开启视觉的模型
   - 纯文本题默认全部模型参与；在「系统设置 → AI 答题」开启「纯文本题绕过视觉模型」后仅调度纯文本模型
   - 「思考等级」（off/low/medium/high）：按模型 ID 自动映射厂商思考参数（qwen → `enable_thinking`、GLM/豆包 → `thinking`、其余 → `reasoning_effort`）；非推理模型保持默认，需完全自定义参数时用「附加请求参数」
   - 权重越高被选中概率越大（按比例分流）；失败达阈值自动熔断，冷却后自动恢复
   - 同一模型想配多个 Key：复制条目、换 Key、设相同权重（均匀分摊流量）
2. 启用模型条目

### 2. 创建题库密钥

在管理面板「题库密钥」页面创建密钥 → 点击「复制 OCS 配置」→ 获得完整的 OCS 题库配置 JSON。

### 3. OCS 对接

在管理面板「题库密钥」页点「复制 OCS 配置」，把 JSON **整体**粘到 OCS 的题库配置里（`AnswererWrapper[]` 数组）。
现成范例见 [ocs-config.example.json](ocs-config.example.json)。按
[OCS 官方 AnswererWrapper 规范](https://docs.ocsjs.com/docs/other/api#AnswererWrapper)，本服务做了这些适配：

| OCS 规范要求 | 本服务实现 |
|---|---|
| 探活：对 `url` 发 `HEAD`（405/501 才回退 `GET`），需 2xx–3xx | 非 POST 一律 200，`HEAD` 返回空体 |
| `handler` 返回 `[题目, 答案]` | `res.code === 1 ? [res.question, res.answer] : [res.msg, undefined]` |
| 搜不到时要能提示用户 | 失败时把原因放进 `msg`（如「未找到题目：网页 AI 桥不在线…」），handler 转成提示 |
| 多选题答案用特殊符号分隔，**不能返回数组** | 统一返回 `A#C` 这种字符串（判断题 `正确`/`错误`） |
| `data` 里的 `${title}/${type}/${options}` 占位符 | 全支持；`${type}` 兼容 `single/multiple/judgement/completion` 与中文题型、`unknown` |
| 4.7.21+ 的 `data` 自定义字段解析（`{ handler }`） | 用于图片题优化：`images`/`suggestion_title`/`suggestion_options` 三个字段 |
| 图片题优化：`data` 必须显式引用 images 类字段 | 已声明，脚本不再弹「暂不支持图片、公式」警告 |
| 跨域：`type: "fetch"` 受 CORS 约束 | `/api/search` 对任意 Origin 回 `Access-Control-Allow-Origin`（鉴权靠 Bearer Key，CORS 不是安全边界） |

#### 接入排错

| 现象 | 原因 / 处理 |
|---|---|
| OCS 报 `TypeError: Failed to fetch`，且服务端 `search_logs` **一条记录都没有** | 请求根本没到 Worker，99% 是 `*.workers.dev` 在国内被 DNS 污染/阻断。见下方「workers.dev 打不开怎么办」 |
| OCS 报 `TypeError: Failed to fetch`，但日志里有 `bad_input` / 4xx 记录 | 旧版本客户端或中间层拦截；升级到本版本（`/api/search` 恒 200） |
| 题库卡片红字「连接失败（状态码）」 | 域名写错或被墙；`curl -I https://你的域名/api/search` 应是 200 |
| 能连通但一直「未找到题目」 | `msg` 会带原因：`网页 AI 桥不在线` → 去 `/webai` 把桥开起来；`没有可用的文本模型` → 面板里配模型或把 `webai_mode` 设为 `only` |
| `API Key 无效` | 面板「题库密钥」里被删/换过；重新复制最新配置（旧 Key 立即失效） |
| 面板提示「当前题库配置暂不支持图片、公式等题目处理」 | 配置是从别处抄的，缺少 `images` 等字段；用本服务生成的配置 |

#### workers.dev 打不开怎么办（`Failed to fetch` 的头号原因）

`*.workers.dev` 在国内网络常被 DNS 污染（解析到 `202.160.x.x` 之类假 IP）或被直接阻断，
浏览器直连必然超时——**而 Worker 本身完全正常**，服务端一条请求都收不到。
给 Worker 绑一个自己托管在 Cloudflare 的域名（免费、几分钟）即可：

```toml
# wrangler.toml / wrangler.local.toml
workers_dev = true            # 保留 workers.dev 入口（海外/代理可用）
[[routes]]
pattern = "tiku.你的域名.com"   # 该域名必须已托管在同一个 Cloudflare 账号
custom_domain = true
```

```bash
npx wrangler deploy
curl -I https://tiku.你的域名.com/api/search   # 期望 200
```

然后把 OCS 配置里的 `homepage` / `url` 换成新域名（面板在哪个域名下打开，复制出来的配置就用哪个域名）。

> 一键部署脚本也支持：`node tools/make-local-config.mjs <D1_ID> <你的域名>`，它会把
> `workers_dev` 与 `[[routes]]` 写进本机私有配置 `wrangler.local.toml` 再部署。

> 若使用自建/其它题库，也需在 `data` 里引用图片字段才会被 OCS 判定为「支持图片题优化」，
> 否则脚本会提示「当前题库配置暂不支持图片、公式等题目处理」。

---

## 网页 AI 免 Key 答题

不填 API Key 也能答题，原理是「借你浏览器里已登录的网页版 AI」：

```
OCS ─▶ Worker(dispatchAI) ─▶ Durable Object 队列 ─▶ 油猴脚本(在 AI 网页里) ─▶ 网页版 AI
                                       ▲                                     │
                                       └────────── 抓回复 + 回传答案 ◀────────┘
```

三步开起来（详见 [docs/webai.md](docs/webai.md)）：

1. 部署时执行 `migrations/0012_webai.sql`（新增 `webai_*` 设置与 `webai_probe` 表），`wrangler deploy` 带上 `WEBAI` Durable Object。
2. 打开 `https://你的域名/webai`：下载安装 `tiku-webai-bridge.user.js`，点「打开并带上中转地址」把 AI 页面开起来（脚本会记住 `?relay=你的域名`），保持该标签页开着并已登录。
3. 设置里选模式：
   - `webai_mode=only`：只用网页 AI（完全不配 API Key）
   - `webai_mode=fallback`（默认）：先用 API 渠道，没配 Key 或全挂时才用网页 AI
   - `webai_mode=prefer`：先问网页 AI，失败再走 API 渠道

`/webai` 页面会实时显示桥在线状态、站点列表与队列长度；`POST /api/webai/test` 可用题库 Key 一件自测整条链路。

> 安全提示：桥的取题/回传接口默认公开。公开部署建议设置 `webai_token`（在 `/webai` 页或油猴菜单里填同一个值），避免别人来取走题目或伪造答案。

---

## API 参考

### 搜题接口

```
POST /api/search
Authorization: Bearer <api-key>
Content-Type: application/json

{
  "title": "题目内容",
  "type": "single",            // 可选: single/multiple/judgement/completion
                                // 兼容 OCS 5.x 的 'unknown' 与中文题型（自动折叠/归一化）
  "options": "A. xxx\nB. xxx", // 可选；也接受字符串数组（按行拼接）
  "images": ["https://..."],    // 可选，http(s) 图片地址 **或 base64 data URL**

  // ↓ 图片题优化 v2（OCS 5.1.0+ 图片题优化开启时提交）
  "suggestion_title": "如图 [图片1] 所示……",   // 可选，图片 URL 已换成 [图片N] 的题干
  "suggestion_options": "A. [图片2]\nB. 乙"     // 可选，同上（选项）
}
```

- `images` 中的 `data:image/*;base64,...` 直接交给视觉模型（不抓取）；单张 ≤ 8 MiB、总量 ≤ 24 MiB、≤ 10 张
- `images` 不是数组、`options` 不是字符串/数组、`suggestion_*` 不是字符串时**忽略该字段**（不报错），
  以兼容不支持 `{ handler }` 字段解析的老版本 OCS
- 未替换的 `${title}` / `${type}` / `${options}` / `${images}` 占位符按「未提供」处理
- `suggestion_title` / `suggestion_options` 中的 `[图片N]` 会按 N（从 1 起）内联 `images[N-1]` 到原文位置
- 缓存键包含 base64 图片的内容哈希：同题同图命中缓存，换了图不会串答案
- 非 POST 请求（`HEAD`/`GET`/`PUT`…）返回 200 探测响应，供 OCS 5.x 状态探测使用

**响应（HTTP 恒为 200，结果看 `code`）**

| code | 含义 | 说明 |
|------|------|------|
| `1` | 成功 | `{code:1, question, answer, msg:"成功"}`；多选答案形如 `A#C`，判断题 `正确`/`错误` |
| `0` | 未找到 | `{code:0, msg:"未找到题目：<原因>", error:"<原因>"}`，原因会显示在 OCS 面板上 |
| `-1` | 出错 | 密钥无效/过期、限流、请求体非法等，`msg` 为可读原因 |

> 为什么不用 4xx：OCS 拿不到状态码文案，只会显示「请求失败」；改由 `code`+`msg` 表达后，
> 密钥错、限流、题目为空都能在面板里看到具体原因。

### 网页 AI 桥接口（免 Key 通道）

| 方法 | 路径 | 鉴权 | 说明 |
|------|------|------|------|
| GET | `/api/webai/next` | `webai_token`（可选） | 桥轮询取题，兼心跳。参数 `site/v/cap/tick` 与 courseauto 原协议一致 |
| POST | `/api/webai/answer` | 同上 | 桥回传答案 `{cxId,text,error,site,ver}` |
| POST | `/api/webai/requeue` | 同上 | 桥答不了把题退回（最多重派 2 次） |
| GET | `/api/webai/status` | 无 | 桥在线状态、站点列表、队列长度、当前配置 |
| POST | `/api/probe` | 同上 | 桥上报页面结构（选择器失效排查），落 D1 `webai_probe` |
| POST | `/api/webai/test` | 题库 API Key | 自测：投一道题并等答案，返回原始回复与解析结果 |
| GET | `/webai` | 无 | 桥状态诊断页 + 安装引导 |

### 管理面板 API

| 方法 | 路径 | 说明 |
|------|------|------|
| POST | `/api/admin/login` | 登录 |
| GET | `/api/admin/dashboard` | 仪表盘 |
| GET/POST | `/api/admin/questions` | 题目列表/创建 |
| PUT/DELETE | `/api/admin/questions/:id` | 编辑/删除 |
| GET | `/api/admin/questions/by-hash/:hash` | 按归一化哈希查题目（日志纠错用） |
| POST | `/api/admin/questions/import` | 批量导入 |
| GET | `/api/admin/questions/export` | 导出 |
| GET/POST | `/api/admin/keys` | 题库密钥管理 |
| PUT/DELETE | `/api/admin/keys/:id` | 编辑/删除 |
| GET | `/api/admin/keys/:id/ocs-config` | 获取 OCS 配置（管理面板复制用） |
| GET | `/api/share/ocs/:token` | 免登录查看 OCS 配置（分享开关开启后有效） |
| GET/POST | `/api/admin/channels` | 模型管理（创建需含 api_key） |
| PUT/DELETE | `/api/admin/channels/:id` | 编辑/删除模型条目 |
| POST | `/api/admin/channels/:id/test` | 测试模型连通性（成功自动恢复） |
| POST | `/api/admin/channels/:id/recover` | 立即解除熔断冷却 |
| POST | `/api/admin/debug/search` | 在线搜题（管理面板，走完整生产链路） |
| GET/PUT | `/api/admin/settings` | 系统设置 |
| GET/DELETE | `/api/admin/logs` | 搜索日志列表/清空 |
| GET | `/api/admin/logs/:id` | 单条日志详情（含 AI 请求/响应信封与尝试链） |
| GET | `/api/health` | 健康检查 |

完整接口规范参考 [OCS-API-参考文档.md](../OCS-API-参考文档.md)。

---

## 项目结构

```
Tiku-cfw/
├── .github/workflows/
│   ├── deploy.yml              # 推送 main 自动部署
│   └── migrate.yml             # 手动触发数据库迁移
├── docs/webai.md               # ★ 网页 AI 免 Key 通道：原理、协议映射、排错
├── src/
│   ├── index.ts                # Worker 入口，路由分发（导出 WebAIBridge DO）
│   ├── api/                    # 搜题接口（OCS + 调试共用核心）+ 健康检查
│   ├── admin/                  # 管理后台 API（8 个模块，含在线搜题）
│   ├── ai/                     # 多模型调度器（含 Token 用量采集 + 网页 AI 通道接入）
│   ├── webai/                  # ★ 网页 AI 免 Key 答题：DO 队列/长轮询/提示词/解析/路由
│   ├── cache/                  # 题目归一化 + 哈希
│   ├── auth/                   # JWT + API Key 认证
│   ├── types/                  # 类型定义
│   ├── utils/                  # 工具函数
│   └── web/
│       ├── index.html          # Web 管理面板 SPA
│       ├── webai.html          # /webai 桥状态诊断页
│       └── userscripts/tiku-webai-bridge.user.js  # 桥梁脚本（courseauto 桥移植版）
├── tools/
│   ├── patch-bridge.mjs        # 从上游桥脚本重新生成移植版
│   └── smoke-webai.mjs         # 本地端到端冒烟（模拟桥）
├── migrations/                 # D1 数据库迁移 SQL（0012 = 网页 AI）
├── wrangler.toml               # Cloudflare 配置（含 WEBAI Durable Object）
├── package.json
└── LICENSE
```

## 致谢

本项目的「网页 AI 免 Key 答题」不是从零写的，而是把别人的轮子搬到了 Worker 上：

| 来源 | 用到什么 | 许可 |
|------|----------|------|
| [None-wu/courseauto](https://github.com/None-wu/courseauto) | 网页 AI 桥的全部思路：油猴脚本填题/发送/抓回复、`/api/webai/*` 中转协议、版本压制与重派、`/api/probe` 结构自愈 | MIT（见 [licenses/courseauto-MIT.txt](licenses/courseauto-MIT.txt)） |
| [EchoPing07/Tiku-cfw](https://github.com/EchoPing07/Tiku-cfw) | 题库服务主体：多模型调度、题目归一化与缓存、OCS 兼容接口、管理面板 | MIT |
| [OCS 网课助手](https://docs.ocsjs.com) | 搜题请求方与 `AnswererWrapper` 配置规范 | — |

移植部分（Durable Object 队列、长轮询、提示词协议、答案解析、`src/webai/*`）为本项目新增；
桥梁脚本的 DOM 逻辑原样保留上游实现，仅替换中继地址与令牌注入（见 `tools/patch-bridge.mjs`）。

## License

[MIT](LICENSE) © 2026 EchoPing
