// 一键部署到 Cloudflare Workers（命令行版，等价于 README 里的 Deploy 按钮 + 后续手工步骤）
//
//   npm run deploy:setup          # 需要先 npx wrangler login
//
// 它会依次完成：
//   1. 校验登录状态
//   2. 找到 / 创建 D1 数据库 tiku-cfw-db，并把 database_id 写进 wrangler.local.toml
//   3. 依次执行 migrations/*.sql（已执行过的报 duplicate column 属正常，自动跳过）
//   4. 生成并下发 ADMIN_PASSWORD / JWT_SECRET（仅当尚未设置时，值会打印一次）
//   5. 部署 Worker（含 WEBAI Durable Object）
//   6. 生成一个题库 API Key、写入 D1，并打印可直接粘贴的 OCS 配置
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';

const DB_NAME = 'tiku-cfw-db';
const LOCAL_CONF = 'wrangler.local.toml';
const PLACEHOLDER = 'YOUR_D1_DATABASE_ID';

/** `--domain <域名>`：给 Worker 绑自定义域名（国内必须，workers.dev 直连会被墙） */
const DOMAIN = (() => {
  const i = process.argv.indexOf('--domain');
  return i >= 0 ? String(process.argv[i + 1] || '').trim() : '';
})();

/** 与 src/utils/ocs.ts 的 OCS_HANDLER 保持一致（失败时把 msg 交给 OCS 显示） */
const OCS_HANDLER =
  'return (res)=> res.code === 1 ? [res.question, res.answer] : [res.msg || "未找到题目", undefined]';

const log = (msg) => console.log(`\n\u001b[36m▸ ${msg}\u001b[0m`);
const ok = (msg) => console.log(`  \u001b[32m✓\u001b[0m ${msg}`);
const warn = (msg) => console.log(`  \u001b[33m!\u001b[0m ${msg}`);

/** 直接跑 node_modules 里的 wrangler 入口：不经过 shell，避免 Windows 的引号/转义坑 */
const WRANGLER_BIN = resolve('node_modules/wrangler/bin/wrangler.js');

/** 执行 wrangler，返回输出（失败抛错；allowFail 时原样返回） */
function run(args, { allowFail = false } = {}) {
  const res = existsSync(WRANGLER_BIN)
    ? spawnSync(process.execPath, [WRANGLER_BIN, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    : spawnSync('npx', ['wrangler', ...args], { encoding: 'utf8', shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const out = `${res.stdout || ''}${res.stderr || ''}`;
  if (res.status !== 0 && !allowFail) {
    console.error(out);
    throw new Error(`命令失败: wrangler ${args.join(' ')}`);
  }
  return out;
}

function jsonOf(text) {
  const start = text.indexOf('[');
  const objStart = text.indexOf('{');
  const from = start >= 0 && (objStart < 0 || start < objStart) ? start : objStart;
  if (from < 0) return null;
  try {
    return JSON.parse(text.slice(from));
  } catch {
    return null;
  }
}

/** 1. 登录校验 */
function checkLogin() {
  log('检查 Cloudflare 登录状态');
  const out = run(['whoami'], { allowFail: true });
  if (/You are not authenticated|not logged in|请登录/i.test(out) || !/Account ID/i.test(out)) {
    console.error(out);
    throw new Error('尚未登录 Cloudflare，请先运行：npx wrangler login');
  }
  const m = /│\s*([^│]+?)\s*│\s*([0-9a-f]{32})\s*│/.exec(out);
  ok(m ? `账号 ${m[1].trim()}（${m[2]}）` : '已登录');
  return m ? m[2] : '';
}

/** 2. D1 数据库 */
function ensureDatabase() {
  log(`查找 D1 数据库 ${DB_NAME}`);
  const list = jsonOf(run(['d1', 'list', '--json'], { allowFail: true })) || [];
  const found = list.find((d) => d.name === DB_NAME);
  if (found) {
    ok(`已存在：${found.uuid}`);
    return found.uuid;
  }
  warn('不存在，正在创建…');
  const out = run(['d1', 'create', DB_NAME]);
  const id = /database_id\s*=\s*"([0-9a-f-]{36})"/.exec(out)?.[1] || /"uuid":\s*"([0-9a-f-]{36})"/.exec(out)?.[1];
  if (!id) {
    console.error(out);
    throw new Error('创建成功但没解析出 database_id，请手动填入 wrangler.local.toml');
  }
  ok(`已创建：${id}`);
  return id;
}

/** 把 database_id 落到 wrangler.local.toml（不动仓库里的 wrangler.toml） */
function writeLocalConfig(dbId) {
  log('生成本机私有配置 wrangler.local.toml');
  const src = readFileSync('wrangler.toml', 'utf8');
  if (!src.includes(PLACEHOLDER)) {
    warn('wrangler.toml 里没有占位符，跳过（可能已经是真实 ID）');
    return;
  }
  let out = src.replace(PLACEHOLDER, dbId);
  // 自定义域名：workers.dev 在部分网络（含国内直连）会被 DNS 污染，绑域名才是可用入口
  if (DOMAIN) {
    // workers_dev / [[routes]] 都是顶层配置，必须放在任何 [table] 之前
    out = out.replace(/^name = /m, 'workers_dev = true\nname = ');
    out += `
# ===== 自定义域名入口（由 npm run deploy:setup -- --domain 生成）=====
[[routes]]
pattern = "${DOMAIN}"
custom_domain = true
`;
    ok(`自定义域名：${DOMAIN}`);
  } else {
    warn('未指定 --domain：如果目标用户在国内，workers.dev 直连会 "Failed to fetch"（见 README）');
  }
  writeFileSync(LOCAL_CONF, out, 'utf8');
  ok(LOCAL_CONF + '（已在 .gitignore 中，不会提交）');
}

/** 3. 数据库迁移 */
function migrate() {
  log('执行数据库迁移');
  const files = readdirSync('migrations').filter((f) => f.endsWith('.sql')).sort();
  for (const f of files) {
    const out = run(['d1', 'execute', DB_NAME, '--remote', '--json', `--file=migrations/${f}`, '-c', LOCAL_CONF], {
      allowFail: true,
    });
    if (/"success":\s*true/.test(out)) ok(f);
    else if (/duplicate column/i.test(out)) warn(`${f}（列已存在，属正常）`);
    else warn(`${f} 失败：${(out.match(/"error":\s*"([^"]+)/) || [])[1] || out.slice(-200)}`);
  }
}

/** 4. 密钥 */
function ensureSecrets() {
  log('检查 ADMIN_PASSWORD / JWT_SECRET');
  const list = jsonOf(run(['secret', 'list'], { allowFail: true })) || [];
  const names = new Set(list.map((s) => s.name));
  const need = {};
  if (!names.has('ADMIN_PASSWORD')) need.ADMIN_PASSWORD = 'tkadm-' + randomBytes(8).toString('hex');
  if (!names.has('JWT_SECRET')) need.JWT_SECRET = randomBytes(32).toString('hex');
  if (Object.keys(need).length === 0) {
    ok('已设置，跳过');
    return null;
  }
  writeFileSync('.secrets.json', JSON.stringify(need), 'utf8');
  run(['secret', 'bulk', '.secrets.json']);
  // 立刻删掉临时文件（值会打印给用户，不留在磁盘）
  try {
    writeFileSync('.secrets.json', '', 'utf8');
  } catch { /* ignore */ }
  ok('已下发 ' + Object.keys(need).join('、'));
  return need;
}

/** 5. 部署 */
function deploy() {
  log('部署 Worker（含 WEBAI Durable Object）');
  const out = run(['deploy', '-c', LOCAL_CONF]);
  const url = (DOMAIN ? `https://${DOMAIN}` : '') || /https:\/\/[a-z0-9.-]+\.workers\.dev/.exec(out)?.[0] || '';
  ok(url ? `已上线：${url}` : '部署完成（URL 见上方输出）');
  return url;
}

/** 6. 题库 API Key + OCS 配置 */
function createApiKey(url) {
  log('生成题库 API Key');
  // 已经有密钥就复用，避免每次部署都多造一个
  const queryOut = run(['d1', 'execute', DB_NAME, '--remote', '--json', '-c', LOCAL_CONF, '--command', 'SELECT key FROM api_keys LIMIT 1;'], {
    allowFail: true,
  });
  const parsed = jsonOf(queryOut);
  const existingKey = Array.isArray(parsed) ? parsed[0]?.results?.[0]?.key : null;
  if (existingKey) {
    ok('已存在：' + existingKey);
    return existingKey;
  }
  const key = 'tk_' + randomBytes(12).toString('hex');
  run(
    [
      'd1',
      'execute',
      DB_NAME,
      '--remote',
      '--json',
      '-c',
      LOCAL_CONF,
      '--command',
      `INSERT OR IGNORE INTO api_keys (id, key, name, enabled) VALUES ('key-default', '${key}', '默认密钥', 1);`,
    ],
    { allowFail: true }
  );
  // 回读校验：确保确实写进了 D1（迁移没跑过时这里会失败）
  const verify = jsonOf(
    run(['d1', 'execute', DB_NAME, '--remote', '--json', '-c', LOCAL_CONF, '--command', 'SELECT key FROM api_keys LIMIT 1;'], {
      allowFail: true,
    })
  );
  const written = Array.isArray(verify) ? verify[0]?.results?.[0]?.key : null;
  if (!written) {
    warn('写入失败（迁移是否已执行？可先 npm run db:migrate:webai）');
  } else if (written !== key) {
    warn('复用已存在的密钥：' + written);
    return written;
  } else {
    ok('已写入 api_keys');
  }
  const base = url || (DOMAIN ? `https://${DOMAIN}` : 'https://YOUR-WORKER.workers.dev');
  const ocs = [
    {
      name: 'Tiku-cfw',
      homepage: base,
      url: `${base}/api/search`,
      method: 'post',
      contentType: 'json',
      type: 'fetch',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      // 与 src/utils/ocs.ts 保持一致：图片题优化三件套 + 失败时把 msg 交给 OCS 显示
      data: {
        title: '${title}',
        type: '${type}',
        options: '${options}',
        images: { handler: 'return (env) => env.images' },
        suggestion_title: { handler: 'return (env) => env.suggestion_title' },
        suggestion_options: { handler: 'return (env) => env.suggestion_options' },
      },
      handler: OCS_HANDLER,
    },
  ];
  if (!existsSync('ocs-config.json')) writeFileSync('ocs-config.json', JSON.stringify(ocs, null, 2), 'utf8');
  return key;
}

function main() {
  console.log('\n\x1b[1mTiku-cfw · 一键部署（Cloudflare Workers）\x1b[0m');
  checkLogin();
  const dbId = ensureDatabase();
  writeLocalConfig(dbId);
  migrate();
  const secrets = ensureSecrets();
  const url = deploy();
  const key = createApiKey(url);

  console.log('\n\x1b[1m完成\x1b[0m');
  console.log(`  站点        ${url || '(见上方)'}`);
  console.log(`  管理面板    ${url || ''}/          （密码见下）`);
  console.log(`  桥状态页    ${url || ''}/webai`);
  console.log(`  题库 API Key ${key}`);
  if (secrets?.ADMIN_PASSWORD) console.log(`  管理员密码   ${secrets.ADMIN_PASSWORD}`);
  console.log('\n下一步：');
  console.log('  1) 打开 /webai 下载并安装油猴脚本，点「打开并带上中转地址」');
  console.log('  2) 保持 AI 标签页登录，即可免 Key 答题');
  console.log('  3) 把 ocs-config.json 粘到 OCS 题库配置\n');
}

main();