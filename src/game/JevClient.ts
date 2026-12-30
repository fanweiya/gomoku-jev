import { loadAiConfig } from './AiConfig';
import { createBoard, formatBoardWithCoordinates, cellKey } from './GomokuCore';
import { allowsServerKey } from '../../functions/api/upstream-allowlist';

export interface MoveChoice {
  row: number;
  col: number;
  key: string;
  confidence: number;
  source: 'jev' | 'fallback';
  probabilities: Record<string, number>;
}

export interface CandidateMove {
  row: number;
  col: number;
  key: string;
  description: string;
  score?: number;
}

export async function chooseAiMove(
  boardString: string,
  candidates: CandidateMove[],
  moveHistory?: { row: number; col: number; color: 1 | 2 }[]
): Promise<MoveChoice> {
  if (!candidates || candidates.length === 0) {
    return {
      row: -1,
      col: -1,
      key: '',
      confidence: 0,
      source: 'fallback',
      probabilities: {},
    };
  }

  const fallbackChoice: MoveChoice = {
    row: candidates[0].row,
    col: candidates[0].col,
    key: candidates[0].key,
    confidence: 0,
    source: 'fallback',
    probabilities: {},
  };

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, 8000);

  try {
    const config = loadAiConfig();

    // 空模型不再静默替换为 jev-preview：custom 未填模型时直接报错，
    // 由外层 catch 降级为本地启发式，不发出用错模型的请求。
    if (!config.model) {
      throw new Error('模型名称为空：自定义通道请在设置中填写模型。');
    }

    // Non-Clef endpoints require a client key; fall back locally before triggering guaranteed 401 responses.
    if (!config.apiKey && !allowsServerKey(config.endpoint)) {
      return fallbackChoice;
    }

    const criteria: Record<string, string> = {};
    for (const item of candidates) {
      criteria[item.key] = item.description || item.key;
    }

    const recentStr = moveHistory && moveHistory.length > 0
      ? moveHistory.slice(-5).map(m => (m.color === 1 ? '黑' : '白') + `(${String.fromCharCode(65 + m.col)}${m.row + 1})`).join(' -> ')
      : '';
    const desc = recentStr
      ? `五子棋对局：AI执白棋(O)，人类玩家执黑棋(X)。最近落子时序: ${recentStr}`
      : '五子棋对局：AI执白棋后手，人类玩家执黑棋先手刚完成下子';

    const payload = {
      model: config.model,
      state: {
        board_size: 15,
        board: boardString,
        description: desc,
        recent_moves: recentStr || undefined,
        candidate_keys: candidates.map((item) => item.key),
        candidates: candidates.map((item) => ({
          row: item.row,
          col: item.col,
          key: item.key,
          description: item.description,
        })),
      },
      questions: {
        next_move: {
          type: 'choice',
          instructions: '评估五子棋当前盘面，在提供的候选位置中选择胜率最高的位置。',
          criteria,
        },
      },
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (config.endpoint) {
      headers['x-jev-endpoint'] = config.endpoint;
    }
    if (config.apiKey) {
      headers['x-jev-api-key'] = config.apiKey;
    }
    if (config.customHeaders && Object.keys(config.customHeaders).length > 0) {
      headers['x-jev-custom-headers'] = JSON.stringify(config.customHeaders);
    }

    const response = await fetch('/api/jev', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    if (!response.ok) {
      return fallbackChoice;
    }

    const data = await response.json();
    const chosenKey = data?.answers?.next_move?.choice;
    const selected = candidates.find((item) => item.key === chosenKey);

    if (selected) {
      const confidence = typeof data?.answers?.next_move?.confidence === 'number'
        ? data.answers.next_move.confidence
        : 0;

      const rawProbabilities: unknown = data?.answers?.next_move?.probabilities;
      const probabilities: Record<string, number> = {};
      if (rawProbabilities && typeof rawProbabilities === 'object') {
        for (const [key, value] of Object.entries(rawProbabilities)) {
          if (typeof value === 'number' && Number.isFinite(value)) {
            probabilities[key] = value;
          }
        }
      }

      return {
        row: selected.row,
        col: selected.col,
        key: selected.key,
        confidence,
        source: 'jev',
        probabilities,
      };
    }

    return fallbackChoice;
  } catch {
    return fallbackChoice;
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function testAiConnection(config: {
  endpoint?: string;
  model?: string;
  apiKey?: string;
  customHeaders?: Record<string, string>;
}): Promise<{ ok: boolean; message: string }> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort();
  }, 10000);

  try {
    // 测试连接同样不做静默替换：空模型直接报不通过，不发请求。
    if (!config.model) {
      return { ok: false, message: '模型名称不能为空：自定义通道请在设置中填写模型。' };
    }
    // 测试 payload 与真实对局使用同一套棋盘文本与坐标 key 格式，
    // 避免上游模型按错误格式回答导致测试结论失真。
    const testKey = cellKey(7, 8);
    const payload = {
      model: config.model,
      state: {
        board_size: 15,
        board: formatBoardWithCoordinates(createBoard()),
        description: '五子棋测试连通性',
        candidate_keys: [testKey],
        candidates: [{ row: 7, col: 8, key: testKey, description: '测试位置' }],
      },
      questions: {
        next_move: {
          type: 'choice',
          instructions: '测试连接',
          criteria: { [testKey]: '测试位置' },
        },
      },
    };

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (config.endpoint) {
      headers['x-jev-endpoint'] = config.endpoint;
    }
    if (config.apiKey) {
      headers['x-jev-api-key'] = config.apiKey;
    }
    if (config.customHeaders && Object.keys(config.customHeaders).length > 0) {
      headers['x-jev-custom-headers'] = JSON.stringify(config.customHeaders);
    }

    const response = await fetch('/api/jev', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const bodyText = await response.text();
    if (response.ok) {
      // 只看 200 会把选了候选外坐标、空对象、HTML 错误页都报成成功，
      // 而对局里这些响应全部走本地兜底。测试结论必须与对局可用性一致：
      // 响应须给出候选内的选点（此处唯一候选 testKey）才算连接成功。
      let choice: unknown;
      try {
        choice = JSON.parse(bodyText)?.answers?.next_move?.choice;
      } catch {
        choice = undefined;
      }
      if (choice === testKey) {
        return { ok: true, message: '连接成功，服务正常响应！' };
      }
      return { ok: false, message: '连接失败：服务有响应，但未给出可用选点，对局将走本地兜底。' };
    }

    let detail = '';
    try {
      const errJson = JSON.parse(bodyText);
      detail = errJson.error || errJson.message || bodyText.slice(0, 100);
    } catch {
      detail = bodyText.slice(0, 100);
    }
    return { ok: false, message: `连接失败 (${response.status}): ${detail}` };
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `请求异常: ${errorMsg}` };
  } finally {
    clearTimeout(timeoutId);
  }
}
