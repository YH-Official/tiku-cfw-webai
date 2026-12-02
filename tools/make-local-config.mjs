// 生成本机私有配置 wrangler.local.toml（真实 D1 ID + 自定义域名），供
//   npx wrangler deploy -c wrangler.local.toml
// 使用。该文件在 .gitignore 里，不会进仓库。
//
// 用法: node tools/make-local-config.mjs <D1_DATABASE_ID> [customDomain]
import { readFileSync, writeFileSync } from 'node:fs';

const [, , id, customDomain] = process.argv;
if (!id) {
  console.error('用法: node tools/make-local-config.mjs <D1_DATABASE_ID> [customDomain]');
  process.exit(1);
}

let out = readFileSync('wrangler.toml', 'utf8').replace('YOUR_D1_DATABASE_ID', id);

if (customDomain) {
  // workers_dev / routes 都是**顶层**配置，必须放在任何 [table] 之前，否则会被当成上一个表的键
  out = out.replace(/^name = /m, 'workers_dev = true\nname = ');
  out += `
# ===== 本机私有：自定义域名入口 =====
# workers.dev 在部分网络（含国内直连）会被 DNS 污染/阻断，OCS 在浏览器里会直接
# "TypeError: Failed to fetch"。绑定自己托管在 Cloudflare 的域名即可解决。
# 两个入口同时保留：海外/代理走 workers.dev，国内走自定义域名。
[[routes]]
pattern = "${customDomain}"
custom_domain = true
`;
}

writeFileSync('wrangler.local.toml', out, 'utf8');
console.log('已生成 wrangler.local.toml（database_id=' + id + (customDomain ? '，domain=' + customDomain : '') + '）');