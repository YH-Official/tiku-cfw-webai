// 生成本机私有配置 wrangler.local.toml（真实 D1 ID），供 `wrangler deploy -c wrangler.local.toml` 使用。
// 这个文件在 .gitignore 里，不会进仓库。
import { readFileSync, writeFileSync } from 'node:fs';

const id = process.argv[2];
if (!id) {
  console.error('用法: node tools/make-local-config.mjs <D1_DATABASE_ID>');
  process.exit(1);
}
const src = readFileSync('wrangler.toml', 'utf8');
if (!src.includes('YOUR_D1_DATABASE_ID')) throw new Error('wrangler.toml 里没有 placeholder');
writeFileSync('wrangler.local.toml', src.replace('YOUR_D1_DATABASE_ID', id), 'utf8');
console.log('已生成 wrangler.local.toml（database_id=' + id + '）');