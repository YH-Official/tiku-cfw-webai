/**
 * 网页 AI 免 Key 答题（WebAI Bridge）类型定义。
 *
 * 设计来源：courseauto 的 `userscripts/courseauto-webai-bridge.user.js` +
 * `local/core.mjs` 的 `/api/webai/*` 中转协议。原实现是「浏览器插件 ↔ 本机 Node 服务」
 * 的局域网中转；这里把中转整体搬到 Worker + Durable Object，于是：
 *   - 桥梁（油猴脚本）跑在任意开着 AI 网页的标签页里（chat.deepseek.com 等）；
 *   - 题库服务（本 Worker）把题目投递到 Durable Object 队列，桥每 2s 来取，答完回传；
 *   - 搜题请求在 DO 上长轮询等待，拿到答案后与「API Key 渠道」走同一套解析/缓存/日志。
 */

/** 投递给桥的题目条目 */
export interface WebAITask {
  /** 任务 ID（对应 courseauto 的 cxId） */
  cxId: string;
  /** 完整提示词（系统提示词 + 题干 + 选项 + 输出格式要求；桥直接塞进 AI 输入框） */
  text: string;
  /** 题目配图（data URL）。桥会把它们还原成 File 上传到 AI 网页 */
  images: string[];
  /** 期望的答题条数（整卷模式用；单题恒为 1） */
  expect: number;
  /** 桥侧等待上限（毫秒） */
  timeout: number;
  /** 队列存活上限（毫秒），超时未取走即淘汰 */
  ttl: number;
  /** 只派给指定站点（空 = 任意站点可接） */
  site: string;
  /** 已被退回重派的次数（>2 不再重派，避免题目在多个标签页之间反复弹跳） */
  tries: number;
  /** 入队时刻 */
  at: number;
}

/** 桥回传的答案 */
export interface WebAIAnswer {
  text: string;
  error: string;
  site: string;
  ver: string;
  at: number;
}

/** 桥的在线状态（对应 courseauto 的 webaiBridgeSites） */
export interface WebAISiteState {
  at: number;
  ver: string;
  /** 最近一次上报「本页有可用输入框」的时刻 */
  capAt: number;
  /** 桥是否跑在节流免疫时钟上（诊断用） */
  tick: boolean;
}

/** 一次网页 AI 调用的结果（交给 dispatcher 组装 DispatchResult） */
export interface WebAIDispatchResult {
  /** 桥抓到的原始回复文本 */
  raw: string;
  /** 回复来源站点（如 chat.deepseek.com） */
  site: string;
  /** 桥版本 */
  ver: string;
  /** 入队到出队（桥取走）的耗时 */
  queueMs: number;
  /** 出队到收到答案的耗时 */
  answerMs: number;
}

/** 网页 AI 配置（settings 表 webai_* 键） */
export interface WebAIConfig {
  /** 总开关 */
  enabled: boolean;
  /** fallback=没配 Key/全挂时才用；prefer=优先网页 AI，失败再走 Key；only=只用网页 AI */
  mode: 'fallback' | 'prefer' | 'only';
  /** 等待网页 AI 回答的超时（秒） */
  timeoutSec: number;
  /** 优先派给哪个站点（空 = 任意） */
  site: string;
  /** 追加到提示词末尾的自定义要求 */
  extraPrompt: string;
  /** 桥访问令牌（空 = 不校验；公开部署建议设置，防止题目被别人取走/答案被伪造） */
  token: string;
  /** 单题最多带几张图 */
  maxImages: number;
}

/** WebAI 相关错误（继承自通用 AIError 语义，由 dispatcher 转换） */
export class WebAIError extends Error {
  /** 失败分类：offline=没有桥在线，timeout=等超时，bridge=桥报错，config=未配置 */
  kind: 'offline' | 'timeout' | 'bridge' | 'config';
  constructor(message: string, kind: 'offline' | 'timeout' | 'bridge' | 'config' = 'bridge') {
    super(message);
    this.name = 'WebAIError';
    this.kind = kind;
  }
}