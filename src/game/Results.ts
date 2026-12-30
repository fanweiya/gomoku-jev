export type GameResult = 'win' | 'lose' | 'draw';

/** 只用到 localStorage 的这几个方法，方便单测注入内存存储 */
export interface ResultStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

const LEGACY_KEY = 'gomoku-jev-results';
const ENTRY_PREFIX = 'gomoku-jev-result:';
const MAX_RESULTS = 30;

interface ResultEntry {
  id: string;
  result: GameResult;
  finishedAt: number;
}

function isGameResult(value: unknown): value is GameResult {
  return value === 'win' || value === 'lose' || value === 'draw';
}

/**
 * 旧版整键数组的解析：localStorage 是外部数据，损坏（截断、非数组、非法条目）
 * 一律按无可读历史处理，绝不抛错阻断新一局的保存。
 */
function parseLegacyResults(raw: string | null): GameResult[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isGameResult);
}

function parseEntry(id: string, raw: string | null): ResultEntry | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') return null;
  const { result, finishedAt } = parsed as { result?: unknown; finishedAt?: unknown };
  if (!isGameResult(result)) return null;
  return {
    id,
    result,
    finishedAt: typeof finishedAt === 'number' && Number.isFinite(finishedAt) ? finishedAt : 0,
  };
}

/** 每局一个键：两个标签同时终局各写各的键，不再靠读旧数组追加而互相覆盖 */
export function createResultId(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function legacyEntries(storage: ResultStorage): ResultEntry[] {
  return parseLegacyResults(storage.getItem(LEGACY_KEY)).map((result, index) => ({
    // 补零保证字典序即原数组顺序；finishedAt=0 排在所有按局记录之前
    id: `legacy-${String(index).padStart(6, '0')}`,
    result,
    finishedAt: 0,
  }));
}

function storedEntries(storage: ResultStorage): ResultEntry[] {
  const entries: ResultEntry[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key || !key.startsWith(ENTRY_PREFIX)) continue;
    const entry = parseEntry(key.slice(ENTRY_PREFIX.length), storage.getItem(key));
    if (entry) entries.push(entry);
  }
  return entries;
}

function allEntries(storage: ResultStorage): ResultEntry[] {
  return [...legacyEntries(storage), ...storedEntries(storage)].sort(
    (a, b) => a.finishedAt - b.finishedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/** 最近 30 局结果（旧到新）。读端决定保留范围，物理清理只是顺带回收。 */
export function readResults(storage: ResultStorage): GameResult[] {
  return allEntries(storage)
    .slice(-MAX_RESULTS)
    .map((entry) => entry.result);
}

/**
 * 终局只写本局一个键。旧整键数组先按确定性编号迁成按局条目再删旧键，
 * 两个标签同时迁移写的是同一批键同一批值，天然幂等；旧值损坏则直接丢弃。
 * 写完顺带清掉 30 局之外的最旧条目，清理竞态最多让物理条数少一两条，
 * 读端 slice(-30) 的语义不受影响。
 */
export function recordGameResult(
  storage: ResultStorage,
  result: GameResult,
  id: string,
  finishedAt: number = Date.now(),
): void {
  for (const entry of legacyEntries(storage)) {
    storage.setItem(
      ENTRY_PREFIX + entry.id,
      JSON.stringify({ result: entry.result, finishedAt: entry.finishedAt }),
    );
  }
  if (storage.getItem(LEGACY_KEY) !== null) {
    storage.removeItem(LEGACY_KEY);
  }
  storage.setItem(ENTRY_PREFIX + id, JSON.stringify({ result, finishedAt }));

  const entries = allEntries(storage);
  for (const entry of entries.slice(0, Math.max(0, entries.length - MAX_RESULTS))) {
    storage.removeItem(ENTRY_PREFIX + entry.id);
  }
}

/** 近 10 局统计文案；无记录返回空串 */
export function readRecordText(storage: ResultStorage): string {
  const recent = readResults(storage).slice(-10);
  if (recent.length === 0) return '';
  const wins = recent.filter((r) => r === 'win').length;
  const losses = recent.filter((r) => r === 'lose').length;
  const draws = recent.length - wins - losses;
  return `近 ${recent.length} 局 ${wins} 胜 ${losses} 负 ${draws} 和`;
}
