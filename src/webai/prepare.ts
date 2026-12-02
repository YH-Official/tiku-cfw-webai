import type { QuestionType } from '../ai/types';
import { buildSystemPrompt } from '../ai/prompt';
import { extractImageMatches, parseImagePatterns } from '../utils/question-images';
import { fetchImagesAsDataUrls } from '../ai/image-fetch';
import { buildWebAIPrompt } from './prompt';

/**
 * 把一次搜题请求转成「网页 AI 能直接吃掉的一条消息」。
 *
 * 图片处理与视觉渠道不同：网页 AI 的图只能在浏览器侧上传（Worker 传不了文件），
 * 所以这里把图统一转成 data URL 塞进任务，由桥脚本还原成 File 上传：
 *   1. OCS v2 直传的 base64 图（inlineImages）—— 已是 data URL，直接用；
 *   2. 客户端 images 里的 http(s) 图 —— Worker 侧伪装下载后转 base64；
 *   3. 题干/选项里内嵌的图片性 URL（超星 /ananas/ 之类）—— 同上。
 * 全部失败的图会退化成文本里的 URL，模型仍可凭文字作答。
 */

export interface WebAIPrepareInput {
  title: string;
  type?: QuestionType;
  options?: string;
  images?: string[];
  inlineImages?: string[];
  /** OCS v2：题干图片已被换成 [图片N] 占位符的文本 */
  suggestionTitle?: string;
  suggestionOptions?: string;
  imagePatterns?: RegExp[];
  maxImages: number;
  /** settings.system_prompt（为空则用默认提示词） */
  systemPrompt?: string;
  extraPrompt?: string;
}

export interface WebAIPrepared {
  text: string;
  images: string[];
  /** 声明了但没取到 base64 的图片 URL（只用于提示词说明，不影响作答） */
  unresolvedUrls: string[];
}

const isHttp = (s: string): boolean => /^https?:\/\//i.test(s);
const isDataUrl = (s: string): boolean => /^data:image\/[a-z0-9.+-]+;base64,/i.test(s);

/** 把远程图抓成 data URL；失败的保持原样（由模型凭文字作答） */
async function inlineRemoteImages(urls: string[], limit: number): Promise<{ dataUrls: string[]; failed: string[] }> {
  const picked = urls.filter(isHttp).slice(0, limit);
  if (picked.length === 0) return { dataUrls: [], failed: [] };
  const map = await fetchImagesAsDataUrls(picked.map((url) => ({ key: url, url })));
  const dataUrls: string[] = [];
  const failed: string[] = [];
  for (const u of picked) {
    const d = map.get(u);
    if (d) dataUrls.push(d);
    else failed.push(u);
  }
  return { dataUrls, failed };
}

export async function prepareWebAIRequest(input: WebAIPrepareInput): Promise<WebAIPrepared> {
  const patterns = input.imagePatterns ?? parseImagePatterns(null);
  const maxImages = Math.max(0, Math.min(input.maxImages, 6));

  // OCS v2 的占位文本优先（原题 URL 已被换成 [图片N]），否则用原题干
  const useSuggestion = !!(input.suggestionTitle && input.suggestionTitle.trim());
  const title = useSuggestion ? (input.suggestionTitle as string) : input.title;
  const options = useSuggestion ? input.suggestionOptions : input.options;

  const dataUrls: string[] = [];
  const seen = new Set<string>();
  const push = (u: string) => {
    if (dataUrls.length >= maxImages) return;
    if (!u || seen.has(u)) return;
    seen.add(u);
    dataUrls.push(u);
  };

  // 1. OCS v2 直传的 base64 图
  for (const u of input.inlineImages ?? []) {
    if (isDataUrl(u)) push(u);
  }

  // 2. 客户端 images 数组里的远程图
  const remoteFromClient = (input.images ?? []).filter((u) => isHttp(u) && !seen.has(u));
  // 3. 题干/选项内嵌的图片性 URL
  const embedded = extractImageMatches(title, { patterns }).concat(options ? extractImageMatches(options, { patterns }) : []);
  const remoteEmbedded = embedded.filter((m) => m.isImage).map((m) => m.fetchUrl || m.url);

  const remaining = maxImages - dataUrls.length;
  const { dataUrls: fetched, failed } = remaining > 0
    ? await inlineRemoteImages([...new Set([...remoteFromClient, ...remoteEmbedded])], remaining)
    : { dataUrls: [] as string[], failed: [] as string[] };
  for (const u of fetched) push(u);

  const text = buildWebAIPrompt({
    systemPrompt: buildSystemPrompt(input.systemPrompt),
    title,
    type: input.type,
    options,
    imageCount: dataUrls.length,
    extraPrompt: input.extraPrompt,
  });

  return { text, images: dataUrls, unresolvedUrls: failed };
}