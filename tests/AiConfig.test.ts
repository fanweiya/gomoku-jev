import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadAiConfig, parseCustomHeaders } from '../src/game/AiConfig';

// 模型兜底按 providerId 解析：subq 空模型补 subq-snap-1.2 而非
// jev-preview；custom 空模型保持为空（由调用方报错），不做替换。
describe('loadAiConfig model fallback', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    });
  });

  it('resolves the empty model from the stored provider preset', () => {
    store.set(
      'gomoku_jev_ai_config',
      JSON.stringify({ providerId: 'subq', endpoint: '', model: '', apiKey: '' }),
    );
    expect(loadAiConfig().model).toBe('subq-snap-1.2');
  });

  it('keeps an empty custom model empty instead of substituting jev-preview', () => {
    store.set(
      'gomoku_jev_ai_config',
      JSON.stringify({ providerId: 'custom', endpoint: 'https://example.com/v1', model: '', apiKey: '' }),
    );
    const config = loadAiConfig();
    expect(config.model).toBe('');
    expect(config.providerId).toBe('custom');
  });

  it('keeps an explicitly stored model untouched', () => {
    store.set(
      'gomoku_jev_ai_config',
      JSON.stringify({ providerId: 'codiv', endpoint: '', model: 'openjev-0.1', apiKey: '' }),
    );
    expect(loadAiConfig().model).toBe('openjev-0.1');
  });
});

// localStorage 损坏/被改写时先验形状：非对象、未知通道、字段类型错、
// 畸形 endpoint 都不得直入配置。
describe('loadAiConfig stored-shape validation', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    });
  });

  it('falls back to defaults for non-object JSON', () => {
    for (const raw of ['"text"', '42', 'null', '[1,2]']) {
      store.set('gomoku_jev_ai_config', raw);
      expect(loadAiConfig().providerId).toBe('typesafe');
      expect(loadAiConfig().model).toBe('jev-preview');
    }
  });

  it('falls back to defaults for an unknown providerId', () => {
    store.set(
      'gomoku_jev_ai_config',
      JSON.stringify({ providerId: 'evil', endpoint: 'https://evil.example/v1', model: 'x', apiKey: 'k' }),
    );
    const config = loadAiConfig();
    expect(config.providerId).toBe('typesafe');
    expect(config.endpoint).not.toContain('evil.example');
    expect(config.apiKey).toBe('');
  });

  it('drops wrongly-typed fields instead of passing them through', () => {
    store.set(
      'gomoku_jev_ai_config',
      JSON.stringify({
        providerId: 'subq',
        providerName: 123,
        endpoint: 456,
        model: { name: 'x' },
        apiKey: ['k'],
        customHeaders: ['X-Test: 1'],
      }),
    );
    const config = loadAiConfig();
    expect(config.model).toBe('subq-snap-1.2');
    expect(config.apiKey).toBe('');
    expect(config.customHeaders).toEqual({});
    expect(config.endpoint).toContain('api.subq.ai');
  });

  it('keeps only string-valued custom headers', () => {
    store.set(
      'gomoku_jev_ai_config',
      JSON.stringify({
        providerId: 'custom',
        endpoint: 'https://example.com/v1',
        model: 'm',
        apiKey: '',
        customHeaders: { 'X-Good': '1', 'X-Bad': 2 },
      }),
    );
    expect(loadAiConfig().customHeaders).toEqual({ 'X-Good': '1' });
  });

  it('rejects a non-https or malformed endpoint back to the preset', () => {
    for (const endpoint of ['http://example.com/v1', 'not a url', 'javascript:alert(1)']) {
      store.set(
        'gomoku_jev_ai_config',
        JSON.stringify({ providerId: 'subq', endpoint, model: '', apiKey: '' }),
      );
      expect(loadAiConfig().endpoint).toContain('api.subq.ai');
    }
  });
});

describe('parseCustomHeaders', () => {
  it('accepts a plain object with string values', () => {
    expect(parseCustomHeaders({ 'X-A': '1' })).toEqual({
      headers: { 'X-A': '1' },
      valid: true,
    });
    expect(parseCustomHeaders({})).toEqual({ headers: {}, valid: true });
  });

  it('rejects arrays, null, and primitives', () => {
    for (const value of [['X-A: 1'], null, 'X-A: 1', 42, undefined]) {
      expect(parseCustomHeaders(value)).toEqual({ headers: {}, valid: false });
    }
  });

  it('flags non-string values invalid but keeps string entries', () => {
    expect(parseCustomHeaders({ 'X-Good': '1', 'X-Bad': 2 })).toEqual({
      headers: { 'X-Good': '1' },
      valid: false,
    });
  });
});
