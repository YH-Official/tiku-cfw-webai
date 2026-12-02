# 部署记录

> 这是作者本人的一份真实部署记录（含具体账号资源 ID），供参考。
> 想部署自己的一套：直接点 README 顶部的 `Deploy to Cloudflare Workers` 按钮，
> 或本地执行 `npm run deploy:setup`。

## 源码仓库

| 项 | 地址 |
|----|------|
| GitHub | https://github.com/YH-Official/tiku-cfw-webai |
| 一键部署按钮 | https://deploy.workers.cloudflare.com/?url=https://github.com/YH-Official/tiku-cfw-webai |

## 线上地址

| 用途 | 地址 |
|------|------|
| 站点首页 / 管理面板 | https://tiku-cfw.yhoffice.workers.dev/ |
| 网页 AI 桥状态页 | https://tiku-cfw.yhoffice.workers.dev/webai |
| 桥梁油猴脚本 | https://tiku-cfw.yhoffice.workers.dev/userscripts/tiku-webai-bridge.user.js |
| OCS 搜题接口 | POST https://tiku-cfw.yhoffice.workers.dev/api/search |
| 桥取题 / 回传 | GET `/api/webai/next` · POST `/api/webai/answer` |
| 健康检查 | https://tiku-cfw.yhoffice.workers.dev/api/health |

## Cloudflare 资源

| 资源 | 名称 / ID | 说明 |
|------|-----------|------|
| Worker | `tiku-cfw` | 版本号见控制台，含定时任务 `17 3 * * *`（清理过期日志） |
| Durable Object | `WebAIBridge`（绑定 `WEBAI`，migration tag `v1`） | 免 Key 答题的题目队列 + 答案长轮询 |
| D1 | `tiku-cfw-db` / `35bdf456-8d71-454a-967d-ad8d0d137ce4` | 已执行 0001~0012 全部迁移 |
| Secret | `ADMIN_PASSWORD`、`JWT_SECRET` | 已随机生成并写入，不落在仓库里 |
| 静态资源 | `ASSETS` ← `src/web` | 管理面板、`/webai` 页、油猴脚本 |

> 注意：`wrangler.toml` 的 `[vars]` 已故意留空。Workers 不允许 Secret 与普通变量同名，
> 若把 `ADMIN_PASSWORD` / `JWT_SECRET` 写回 `[vars]`，`wrangler secret bulk` 会直接失败。

## 重新部署

```bash
npx wrangler deploy
```

密钥变更：

```bash
echo '{"ADMIN_PASSWORD":"新密码","JWT_SECRET":"新随机串"}' > .secrets.json
npx wrangler secret bulk .secrets.json && rm .secrets.json
```

迁移（已全部执行过，重复执行安全）：

```bash
npx wrangler d1 execute tiku-cfw-db --remote --file=migrations/0012_webai.sql
```

## 启用免 Key 答题（三步）

1. 浏览器装好 Tampermonkey / Violentmonkey，打开
   `https://tiku-cfw.yhoffice.workers.dev/webai`，点「下载 tiku-webai-bridge.user.js」安装。
2. 在 `/webai` 页选一个 AI 站点（推荐 DeepSeek）→「打开并带上中转地址」，
   该链接形如 `https://chat.deepseek.com/?relay=https://tiku-cfw.yhoffice.workers.dev`，脚本会自动记住。
3. 保持这个标签页开着并已登录；`/webai` 显示「桥在线」后，OCS 搜题就会走免 Key 通道。

自测（用题库 API Key）：

```bash
curl -X POST https://tiku-cfw.yhoffice.workers.dev/api/webai/test \
  -H "Authorization: Bearer <题库 API Key>" -H "Content-Type: application/json" \
  -d '{"title":"以下哪个是质数？","type":"single","options":"A. 4\nB. 7"}'
```

## 本机注意

- 本机 Node 直连 workers.dev 会超时（系统代理 `127.0.0.1:7890`，undici 默认不走系统代理）。
  本地跑脚本时加环境变量：

  ```powershell
  $env:HTTPS_PROXY='http://127.0.0.1:7890'; $env:HTTP_PROXY='http://127.0.0.1:7890'; $env:NODE_USE_ENV_PROXY='1'
  ```

  PowerShell 的 `Invoke-WebRequest` / `curl.exe` 会自动走系统代理，不受影响；线上 Worker 本身与代理无关。