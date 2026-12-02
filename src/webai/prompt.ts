import type { QuestionType } from '../ai/types';
import { buildUserMessage } from '../ai/prompt';

/**
 * 给网页 AI 的提示词。
 *
 * 与「API 渠道」的关键差别：网页版 AI（DeepSeek/元宝/Kimi/豆包/Qwen/GLM）没有 system 角色，
 * 所有约束只能拼进用户消息里，所以这里把系统提示词 + 题干 + 输出协议拼成一条文本，
 * 由桥一次性塞进输入框。输出协议让回复的最后一行固定为 `答案：X`，
 * 这样即使模型夹带解释，也能用正则稳定抠出答案（见 ./answer.ts）。
 */

export interface WebAIPromptInput {
  systemPrompt: string;
  title: string;
  type?: QuestionType;
  options?: string;
  /** 附带的题目配图张数（桥会上传为附件） */
  imageCount: number;
  /** settings.webai_prompt 追加的自定义要求 */
  extraPrompt?: string;
}

/** 输出协议：尾部固定 `答案：X` */
export const WEBAI_ANSWER_PROTOCOL = [
  '【作答要求（必须严格遵守）】',
  '1. 只输出最终答案，不要解释推理过程、不要复述题目、不要寒暄。',
  '2. 最后单独一行，以「答案：」开头给出答案，例如：答案：A',
  '3. 多选题用 # 连接，例如：答案：A#C；判断题输出 答案：正确 或 答案：错误；填空题多空用 # 连接，例如：答案：北京#上海',
  '4. 不要使用 markdown 代码块，不要输出多个「答案：」行。',
].join('\n');

/** 拼出投递给桥的完整文本 */
export function buildWebAIPrompt(input: WebAIPromptInput): string {
  const lines: string[] = [];
  if (input.systemPrompt && input.systemPrompt.trim()) {
    lines.push(input.systemPrompt.trim(), '');
  }
  lines.push(buildUserMessage(input.title, input.type, input.options));

  if (input.imageCount > 0) {
    lines.push('');
    lines.push(
      input.imageCount === 1
        ? '题目配图：见本条消息随附的 1 张图片（对应题干中的 [图片1]）。'
        : `题目配图：见本条消息随附的 ${input.imageCount} 张图片（按 [图片1]…[图片${input.imageCount}] 顺序对应）。`
    );
  }

  lines.push('', WEBAI_ANSWER_PROTOCOL);
  if (input.extraPrompt && input.extraPrompt.trim()) {
    lines.push('', input.extraPrompt.trim());
  }
  return lines.join('\n');
}