import { describe, expect, it } from 'vitest';
import {
  readRecordText,
  readResults,
  recordGameResult,
  type ResultStorage,
} from '../src/game/Results';

function memoryStorage(initial: Record<string, string> = {}): ResultStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size;
    },
  };
}

describe('recordGameResult / readResults', () => {
  it('损坏的旧战绩不再阻断保存，接连两局都存得下来', () => {
    const storage = memoryStorage({ 'gomoku-jev-results': '[' });
    recordGameResult(storage, 'lose', 'game-1', 1000);
    expect(readResults(storage)).toEqual(['lose']);
    expect(readRecordText(storage)).toBe('近 1 局 0 胜 1 负 0 和');
    recordGameResult(storage, 'lose', 'game-2', 2000);
    expect(readResults(storage)).toEqual(['lose', 'lose']);
    expect(readRecordText(storage)).toBe('近 2 局 0 胜 2 负 0 和');
    expect(storage.getItem('gomoku-jev-results')).toBeNull();
  });

  it('旧整键数组迁移为按局条目，顺序与非法条目过滤保持原样', () => {
    const storage = memoryStorage({
      'gomoku-jev-results': JSON.stringify(['win', null, 42, 'draw']),
    });
    expect(readResults(storage)).toEqual(['win', 'draw']);
    recordGameResult(storage, 'lose', 'game-1', 1000);
    expect(readResults(storage)).toEqual(['win', 'draw', 'lose']);
    expect(storage.getItem('gomoku-jev-results')).toBeNull();
  });

  it('两个标签各写本局的键，互不覆盖；同局重写幂等', () => {
    const storage = memoryStorage();
    recordGameResult(storage, 'win', 'tab-a-game', 1000);
    recordGameResult(storage, 'lose', 'tab-b-game', 1001);
    expect(readResults(storage)).toEqual(['win', 'lose']);
    recordGameResult(storage, 'win', 'tab-a-game', 1000);
    expect(readResults(storage)).toEqual(['win', 'lose']);
  });

  it('损坏的按局条目被忽略，不影响其余战绩', () => {
    const storage = memoryStorage({
      'gomoku-jev-result:broken': '{oops',
      'gomoku-jev-result:bad-result': JSON.stringify({ result: 'maybe', finishedAt: 1 }),
    });
    recordGameResult(storage, 'draw', 'game-1', 1000);
    expect(readResults(storage)).toEqual(['draw']);
  });

  it('只保留最近 30 局，统计文案取近 10 局', () => {
    const storage = memoryStorage();
    for (let i = 0; i < 35; i++) {
      recordGameResult(storage, i % 2 === 0 ? 'win' : 'lose', `game-${i}`, 1000 + i);
    }
    const results = readResults(storage);
    expect(results).toHaveLength(30);
    expect(results[0]).toBe('lose'); // 第 6 局（i=5）
    expect(storage.length).toBeLessThanOrEqual(30);
    expect(readRecordText(storage)).toBe('近 10 局 5 胜 5 负 0 和');
  });

  it('无记录时统计文案为空串', () => {
    expect(readRecordText(memoryStorage())).toBe('');
  });
});
