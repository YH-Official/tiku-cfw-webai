-- ============================================================
-- 0012 网页 AI 桥（免 Key 答题）
-- 移植自 None-wu/courseauto 的「网页AI桥」：浏览器标签页里的油猴脚本
-- → Worker/Durable Object 中转 → 题库服务，全程不需要 API Key。
-- ============================================================

-- ============ 网页 AI 配置（settings 热更新，管理后台 PUT /api/admin/settings）============
INSERT INTO settings (key, value, description) VALUES
  ('webai_enabled',    '1',        '网页AI免Key答题总开关（1=启用 0=关闭）'),
  ('webai_mode',       'fallback', '使用顺序：fallback=渠道优先，渠道没配/全挂才用网页AI；prefer=网页AI优先；only=只用网页AI'),
  ('webai_timeout',    '45',       '等待网页AI回答的超时秒数（5~120）'),
  ('webai_site',       '',         '优先派题的站点（如 chat.deepseek.com；空=任意在线的桥）'),
  ('webai_prompt',     '',         '追加到网页AI提示词末尾的自定义要求（可空）'),
  ('webai_token',      '',         '桥访问令牌（公开部署建议设置；空=不校验）'),
  ('webai_max_images', '3',        '单题最多附带几张配图（0~6）')
ON CONFLICT(key) DO NOTHING;

-- ============ 桥上报的页面结构（选择器失效时的排查素材）============
-- 桥找不到输入框/回复区时会把页面 DOM 概况 POST 到 /api/probe，
-- 适配新站点时据此写选择器（对标 courseauto 的 extras/probe/*.json）。
CREATE TABLE IF NOT EXISTS webai_probe (
    id         TEXT PRIMARY KEY,
    host       TEXT NOT NULL,          -- AI 站点域名，如 chat.deepseek.com
    path       TEXT NOT NULL DEFAULT '',
    reason     TEXT NOT NULL DEFAULT '', -- 触发原因（没找到输入框/回复未捕获/发送失败…）
    payload    TEXT NOT NULL,          -- 页面结构 JSON（截断到 60KB）
    created_at TEXT DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_webai_probe_created ON webai_probe(created_at);
CREATE INDEX IF NOT EXISTS idx_webai_probe_host ON webai_probe(host);