import { parseAIAnswer } from '../ai/answer-parser';
import type { QuestionType } from '../ai/types';

/**
 * 网页 AI 回复 → 答案。
 *
 * 网页版 AI 的回复天生「脏」：思考过程、markdown、UI 文案（已深度思考/内容由 AI 生成）
 * 都可能混进来，而且不像 API 渠道那样能被 system prompt 严格约束。所以解析分两步：
 *   1. 清洗 + 优先抠「最后一行 答案：X」（提示词协议约定的形态）；
 *   2. 抠不到就退化：短回复整段当答案，长回复取最后一行；
 *   3. 交给与 API 渠道完全相同的 parseAIAnswer（字母归一化、多选 #、判断题标准化）。
 */

/** 模型/站点侧的噪声行（桥脚本已剥过 UI 按钮，这里补模型自身的固定文案） */
const NOISE_LINE_RE = [
  /^已(深度)?思考\s*[（(].*[)）]\s*$/,
  /^深度思考\s*[（(].*[)）]\s*$/,
  /^内容由\s*AI\s*生成.*$/i,
  /^以上内容(由|为).*生成.*$/,
  /^本回答由\s*AI\s*生成.*$/i,
  /^AI\s*生成内容.*$/i,
  /^（?用时\s*\d+(\.\d+)?\s*秒）?$/,
  /^-{3,}$/,
  /^\*{3,}$/,
];

/** 答案行：`答案：A` / `**答案**：A` / `ANSWER: A` / `最终答案：A` */
const ANSWER_LINE_RE = /^\s*(?:[*_`\s]*)(?:最终答案|正确答案|答案|ANSWER)\s*(?:[*_`\s]*)\s*[:：]\s*(.+?)\s*$/i;

/** 行首列表序号：`1. A` / `3、C` / `(2) B` */
const LIST_PREFIX_RE = /^\s*(?:\(?\d{1,3}\)?[.、)）:：]|[-*•·])\s*/;

/** 清洗桥回传的原始文本 */
export function cleanWebAIReply(raw: string): string {
  let t = String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .trim();
  // 代码块保留内容，去掉围栏
  t = t.replace(/```[a-zA-Z0-9_-]*\n?([\s\S]*?)```/g, '$1').trim();
  const kept: string[] = [];
  for (const line of t.split('\n')) {
    const s = line.trim();
    if (!s) {
      kept.push('');
      continue;
    }
    if (NOISE_LINE_RE.some((re) => re.test(s))) continue;
    kept.push(s);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * 从回复中提取答案文本（未做题型归一化）。
 * 导出以便单测覆盖各种「不听话」的回复形态。
 */
export function extractWebAIAnswerText(raw: string): string {
  const text = cleanWebAIReply(raw);
  if (!text) return '';

  // 1. 最后一行 `答案：X` 优先（提示词协议约定的形态，多答案行取最后一条）
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = ANSWER_LINE_RE.exec(lines[i]);
    if (m && m[1].trim()) return m[1].trim().replace(/^[`"'*《]+|[`"'*》]+$/g, '').trim();
  }

  // 2. 很短（≤60 字）且不含多行的回复：整段就是答案
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length > 0 && flat.length <= 60 && !/[。！？!?]/.test(flat)) return flat;

  // 3. 退化：取最后一个非空行，去掉列表序号与 markdown 强调
  for (let i = lines.length - 1; i >= 0; i--) {
    let s = lines[i].trim();
    if (!s) continue;
    s = s.replace(LIST_PREFIX_RE, '').replace(/^[*_`]+|[*_`]+$/g, '').trim();
    if (!s) continue;
    // 只取该行里最靠后的「A」「AB」「正确」这类短片段（模型常在末尾总结成一行）
    const tail = /(?:^|[\s，,：:])([A-H](?:[#、,，\s]*[A-H])*|正确|错误|对|错|True|False)\s*[。.]?$/i.exec(s);
    if (tail) return tail[1].trim();
    if (s.length <= 120) return s;
  }
  return '';
}

/**
 * 最终答案：清洗 → 提取 → 与 API 渠道同一套题型归一化。
 * 返回空串表示「没抓到可用答案」（调用方按拒答/失败处理，不入题库缓存）。
 */
export function extractWebAIAnswer(raw: string, type?: QuestionType | string): string {
  const candidate = extractWebAIAnswerText(raw);
  if (!candidate) return '';
  return parseAIAnswer(candidate, type);
}