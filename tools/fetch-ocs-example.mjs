// 从线上拉一份 OCS 配置，脱敏后写入 ocs-config.example.json
// 用法: node tools/fetch-ocs-example.mjs <adminPassword> [base]
const [, , password, baseArg] = process.argv;
const base = (baseArg || 'https://tiku-cfw.yhoffice.workers.dev').replace(/\/$/, '');
if (!password) {
  console.error('用法: node tools/fetch-ocs-example.mjs <adminPassword> [base]');
  process.exit(1);
}

const login = await fetch(base + '/api/admin/login', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ password }),
});
const { token } = await login.json();
if (!token) throw new Error('登录失败');

const res = await fetch(base + '/api/admin/keys/key-default/ocs-config', {
  headers: { Authorization: 'Bearer ' + token },
});
const data = await res.json();
const config = JSON.parse(data.config);

const sanitized = JSON.parse(
  JSON.stringify(config)
    .replaceAll(base, 'https://YOUR-WORKER.workers.dev')
    .replace(/tk_[a-f0-9]{24}/g, 'tk_你的题库APIKey')
);

const { writeFileSync } = await import('node:fs');
writeFileSync('ocs-config.example.json', JSON.stringify(sanitized, null, 2), 'utf8');
console.log(JSON.stringify(sanitized, null, 2));