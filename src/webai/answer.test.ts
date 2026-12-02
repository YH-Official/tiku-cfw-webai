import { describe, it, expect } from 'vitest';
import { cleanWebAIReply, extractWebAIAnswerText, extractWebAIAnswer } from './answer';
import { buildWebAIPrompt } from './prompt';

describe('cleanWebAIReply（清洗网页 AI 回复）', () => {
  it('去掉站点/模型固定文案与 markdown 围栏', () => {
    const raw = ['已深度思考（用时 6 秒）', '', '```', '答案：B', '```', '', '内容由 AI 生成，请仔细甄别'].join('\n');
    expect(cleanWebAIReply(raw)).toBe('答案：B');
  });

  it('保留正文里的分隔线以外内容（--- 视为噪声）', () => {
    expect(cleanWebAIReply('第一行\n---\n答案：正确')).toBe('第一行\n答案：正确');
  });
});

describe('extractWebAIAnswerText（抠答案）', () => {
  it('优先取最后一行「答案：X」', () => {
    const raw = '这道题考查的是牛顿第二定律。\n\n答案：B';
    expect(extractWebAIAnswerText(raw)).toBe('B');
  });

  it('多个答案行取最后一条', () => {
    expect(extractWebAIAnswerText('答案：A\n再想想\n答案：C')).toBe('C');
  });

  it('兼容 ANSWER: 前缀与加粗写法', () => {
    expect(extractWebAIAnswerText('思考……\n**答案**：A#C')).toBe('A#C');
    expect(extractWebAIAnswerText('ANSWER: True')).toBe('True');
  });

  it('短回复整段当答案', () => {
    expect(extractWebAIAnswerText('B')).toBe('B');
    expect(extractWebAIAnswerText('正确')).toBe('正确');
  });

  it('长回复且无答案行时取末行并剥列表序号', () => {
    const raw = ['解析：第一句很长很长的解释文字，'.repeat(4), '3. C'].join('\n');
    expect(extractWebAIAnswerText(raw)).toBe('C');
  });

  it('空回复返回空串', () => {
    expect(extractWebAIAnswerText('')).toBe('');
    expect(extractWebAIAnswerText('已深度思考（用时 3 秒）')).toBe('');
  });
});

describe('extractWebAIAnswer（含题型归一化）', () => {
  it('多选字母合并且用 # 连接', () => {
    expect(extractWebAIAnswer('答案：A、C', 'multiple')).toBe('A#C');
  });

  it('判断题归一化', () => {
    expect(extractWebAIAnswer('答案：对', 'judgement')).toBe('正确');
    expect(extractWebAIAnswer('答案：false', 'judgement')).toBe('错误');
  });

  it('填空题保留 # 分隔', () => {
    expect(extractWebAIAnswer('答案：北京#上海', 'completion')).toBe('北京#上海');
  });

  it('非选择题保留正文', () => {
    expect(extractWebAIAnswer('答案：光合作用')).toBe('光合作用');
  });
});

describe('buildWebAIPrompt（提示词拼装）', () => {
  it('包含系统提示词、题干、选项与输出协议', () => {
    const text = buildWebAIPrompt({
      systemPrompt: '你是答题助手',
      title: '以下哪个是质数？',
      type: 'single',
      options: 'A. 4\nB. 7',
      imageCount: 0,
    });
    expect(text).toContain('你是答题助手');
    expect(text).toContain('题目类型：单选题');
    expect(text).toContain('题目：以下哪个是质数？');
    expect(text).toContain('B. 7');
    expect(text).toContain('答案：');
  });

  it('有配图时说明图片顺序', () => {
    const text = buildWebAIPrompt({ systemPrompt: '', title: '看图作答 [图片1]', imageCount: 2 });
    expect(text).toContain('2 张图片');
    expect(text).toContain('[图片2]');
  });

  it('追加自定义要求', () => {
    const text = buildWebAIPrompt({ systemPrompt: '', title: 'x', imageCount: 0, extraPrompt: '请优先参考教材版本' });
    expect(text).toContain('请优先参考教材版本');
  });
});