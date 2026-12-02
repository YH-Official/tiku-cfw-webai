// 列出账号下的 zone（用 wrangler 的 OAuth 凭据），只打印域名与状态，不输出 token。
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const cfgPath = `${homedir()}/AppData/Roaming/xdg.config/.wrangler/config/default.toml`;
const toml = readFileSync(cfgPath, 'utf8');
const pick = (key) => {
  const m = new RegExp(`^\\s*${key}\\s*=\\s*"([^"]+)"`, 'm').exec(toml);
  return m ? m[1] : '';
};
const token = pick('oauth_token');
if (!token) throw new Error('没有找到 wrangler OAuth token，先 npx wrangler login');

const res = await fetch('https://api.cloudflare.com/client/v4/zones?per_page=50', {
  headers: { Authorization: 'Bearer ' + token, 'User-Agent': 'dsh' },
});
const j = await res.json();
if (!j.success) {
  console.error('API 失败:', JSON.stringify(j.errors || j).slice(0, 300));
  process.exit(1);
}
if (!j.result.length) {
  console.log('该账号下没有 zone（域名未托管在 Cloudflare）');
} else {
  for (const z of j.result) {
    console.log(`${z.name}\tstatus=${z.status}\tzoneId=${z.id}\tns=${(z.name_servers || []).join(',')}`);
  }
}