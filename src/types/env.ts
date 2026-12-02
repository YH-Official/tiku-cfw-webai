export interface Env {
  /** D1 数据库绑定 */
  DB: D1Database;
  /** 前端静态资源绑定 */
  ASSETS: Fetcher;
  /** 管理员密码，默认 "password" */
  ADMIN_PASSWORD: string;
  /** JWT 签名密钥 */
  JWT_SECRET: string;
  /**
   * 网页 AI 桥的中转队列（Durable Object，可选）。
   * 未绑定时「免 Key 答题」通道整体不可用（其它功能不受影响），
   * 绑定时提供全局唯一的题目队列与答案长轮询，见 src/webai/broker.ts。
   */
  WEBAI?: DurableObjectNamespace;
}