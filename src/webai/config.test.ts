import { describe, it, expect } from 'vitest';
import { buildWebAIConfig, parseWebAIMode, DEFAULT_WEBAI_CONFIG } from './config';
import { tokenOk } from './routes';

describe('parseWebAIMode', () => {
  it('识别三种模式并回落 fallback', () => {
    expect(parseWebAIMode('only')).toBe('only');
    expect(parseWebAIMode('PREFER')).toBe('prefer');
    expect(parseWebAIMode('fallback')).toBe('fallback');
    expect(parseWebAIMode('乱写的')).toBe('fallback');
    expect(parseWebAIMode(null)).toBe('fallback');
  });
});

describe('buildWebAIConfig', () => {
  it('空表用默认值（免 Key 开箱可用：enabled + fallback）', () => {
    const cfg = buildWebAIConfig([]);
    expect(cfg.enabled).toBe(true);
    expect(cfg.mode).toBe('fallback');
    expect(cfg.timeoutSec).toBe(DEFAULT_WEBAI_CONFIG.timeoutSec);
  });

  it('读取并归一化设置值', () => {
    const cfg = buildWebAIConfig([
      { key: 'webai_enabled', value: '0' },
      { key: 'webai_mode', value: 'only' },
      { key: 'webai_timeout', value: '999' },
      { key: 'webai_site', value: ' chat.deepseek.com ' },
      { key: 'webai_max_images', value: '-3' },
      { key: 'webai_token', value: 'secret' },
    ]);
    expect(cfg.enabled).toBe(false);
    expect(cfg.mode).toBe('only');
    // 越界值被夹到上限（120），负数被夹到下限（0）
    expect(cfg.timeoutSec).toBe(120);
    expect(cfg.maxImages).toBe(0);
    expect(cfg.site).toBe('chat.deepseek.com');
    expect(cfg.token).toBe('secret');
  });
});

describe('tokenOk（桥令牌校验）', () => {
  it('未配置令牌时放行', () => {
    expect(tokenOk('', null)).toBe(true);
    expect(tokenOk('', 'anything')).toBe(true);
  });

  it('配置令牌后必须一致', () => {
    expect(tokenOk('abc', 'abc')).toBe(true);
    expect(tokenOk('abc', 'ABC')).toBe(false);
    expect(tokenOk('abc', null)).toBe(false);
  });
});