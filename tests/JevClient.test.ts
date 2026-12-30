import { beforeEach, describe, expect, it, vi } from 'vitest';

// JevClient 使用浏览器 fetch；在 Node 测试环境里注入可控替身，
// 按用例验证请求构造、响应解析与超时降级三条路径。
// vi.stubGlobal 会被 hoisted 到文件顶部，先于 JevClient 的模块初始化。
const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);
const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => {
    storage.set(key, value);
  },
});

import { chooseAiMove, testAiConnection } from "../src/game/JevClient";

const CANDIDATES = [
  { row: 7, col: 7, key: "H8", description: "center point" },
  { row: 7, col: 8, key: "I8", description: "side point" },
];

describe("chooseAiMove", () => {
  beforeEach(() => {
    fetchMock.mockClear();
    storage.clear();
    storage.set(
      "gomoku_jev_ai_config",
      JSON.stringify({ providerId: "typesafe", apiKey: "test-key" }),
    );
  });
  it('returns the fallback choice for an empty candidate list', async () => {
    const choice = await chooseAiMove('board', []);
    expect(choice.source).toBe('fallback');
    expect(choice.row).toBe(-1);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a choice question built from the candidates', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      answers: { next_move: { choice: 'I8', confidence: 0.42, probabilities: { H8: 0.3, I8: 0.7 } } },
    }), { status: 200 }));
    const choice = await chooseAiMove('X O .', CANDIDATES);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/jev');
    expect(init.method).toBe('POST');
    const payload = JSON.parse(init.body);
    expect(payload.model).toBe('jev-preview');
    expect(payload.questions.next_move.criteria).toEqual({ H8: 'center point', I8: 'side point' });
    expect(payload.state.candidate_keys).toEqual(['H8', 'I8']);
    expect(choice).toMatchObject({ row: 7, col: 8, key: 'I8', confidence: 0.42, source: 'jev' });
    expect(choice.probabilities).toEqual({ H8: 0.3, I8: 0.7 });
  });

  it('drops non-number probabilities from the upstream response', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      answers: { next_move: { choice: 'I8', confidence: 0.7, probabilities: { H8: '0.3', I8: 0.7, ZZ9: null } } },
    }), { status: 200 }));
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(choice.probabilities).toEqual({ I8: 0.7 });
  });

  it('falls back to the first candidate on HTTP failure', async () => {
    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(choice.source).toBe('fallback');
    expect(choice.key).toBe('H8');
    expect(choice.confidence).toBe(0);
  });

  it('falls back when the model answers with an unknown key', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      answers: { next_move: { choice: 'ZZ9', confidence: 0.9 } },
    }), { status: 200 }));
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(choice.source).toBe('fallback');
    expect(choice.key).toBe('H8');
  });

  it('falls back when the request rejects (timeout or network)', async () => {
    fetchMock.mockRejectedValueOnce(new Error('aborted'));
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(choice.source).toBe('fallback');
    expect(choice.key).toBe('H8');
  });

  it('falls back when the response body is not JSON', async () => {
    fetchMock.mockResolvedValueOnce(new Response('<html>proxy error</html>', { status: 200 }));
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(choice.source).toBe('fallback');
    expect(choice.key).toBe('H8');
  });

  it('falls back locally without calling /api/jev when client-key preset lacks apiKey', async () => {
    storage.clear();
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(choice.source).toBe('fallback');
    expect(choice.key).toBe('H8');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('calls /api/jev without client apiKey when using server-key Clef endpoint', async () => {
    storage.set(
      "gomoku_jev_ai_config",
      JSON.stringify({ providerId: "cf-clef", apiKey: "" }),
    );
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      answers: { next_move: { choice: 'I8', confidence: 0.5 } },
    }), { status: 200 }));
    const choice = await chooseAiMove('board', CANDIDATES);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(choice.source).toBe('jev');
    expect(choice.key).toBe('I8');
  });
});

describe("testAiConnection", () => {
  beforeEach(() => {
    fetchMock.mockClear();
    storage.clear();
  });

  const config = { model: "jev-preview", apiKey: "test-key" };

  it('200 且选点在候选内才报连接成功', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      answers: { next_move: { choice: 'I8', confidence: 0.9 } },
    }), { status: 200 }));
    const result = await testAiConnection(config);
    expect(result.ok).toBe(true);
  });

  it('200 但选点在候选外报失败（对局会走本地兜底）', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      answers: { next_move: { choice: 'ZZ9', confidence: 0.9 } },
    }), { status: 200 }));
    const result = await testAiConnection(config);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('未给出可用选点');
  });

  it('200 空对象与 HTML 错误页都报失败', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    expect((await testAiConnection(config)).ok).toBe(false);
    fetchMock.mockResolvedValueOnce(new Response('<html>proxy</html>', { status: 200 }));
    expect((await testAiConnection(config)).ok).toBe(false);
  });

  it('非 200 仍报失败并带状态码', async () => {
    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
    const result = await testAiConnection(config);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('500');
  });
});
