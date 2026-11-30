import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// BgmSynth 跑在浏览器里；在 Node 测试环境注入可控替身，复现
// 「两次 play() promise 同时结算」的泄漏场景：自动播放被允许但
// mp3 加载慢，期间发生首次手势或快速关-开 toggle，两个 play()
// promise 先后挂起、后一起结算（HTML 规范下第二次 play() 不会
// 中止第一个 promise）。
type Deferred = { promise: Promise<void>; resolve: () => void; reject: (err: Error) => void };

class FakeAudio {
  static instances: FakeAudio[] = [];
  volume = 0.38;
  loop = false;
  preload = '';
  paused = true;
  playDeferreds: Deferred[] = [];

  constructor(_src?: string) {
    FakeAudio.instances.push(this);
  }

  addEventListener(): void {}
  removeAttribute(): void {}
  load(): void {}

  play(): Promise<void> {
    this.paused = false;
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((r, j) => {
      resolve = r;
      reject = j;
    });
    const deferred = { promise, resolve, reject };
    this.playDeferreds.push(deferred);
    return promise;
  }

  pause(): void {
    this.paused = true;
  }
}

// 兜底合成器的可观测替身：startFallbackSynth 一旦真实启动，必建
// AudioContext、起 2 个 drone 振荡器、排 1 个下音符定时器；守卫
// 生效时三者全无。用实例/振荡器计数断言，不只断言 mock 被调。
class FakeGainParam {
  setValueAtTime(): void {}
  setTargetAtTime(): void {}
  linearRampToValueAtTime(): void {}
  exponentialRampToValueAtTime(): void {}
}

class FakeGainNode {
  gain = new FakeGainParam();
  connect(): void {}
  disconnect(): void {}
}

class FakeOscillator {
  type = '';
  frequency = new FakeGainParam();
  started = false;
  stopped = false;
  connect(): void {}
  start(): void {
    this.started = true;
  }
  stop(): void {
    this.stopped = true;
  }
}

class FakeBiquadFilter {
  type = '';
  frequency = new FakeGainParam();
  connect(): void {}
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = [];
  state = 'running';
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillator[] = [];
  resumed = false;
  suspended = false;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  resume(): void {
    this.resumed = true;
  }
  suspend(): void {
    this.suspended = true;
  }
  close(): void {}
  createGain(): FakeGainNode {
    return new FakeGainNode();
  }
  createOscillator(): FakeOscillator {
    const osc = new FakeOscillator();
    this.oscillators.push(osc);
    return osc;
  }
  createBiquadFilter(): FakeBiquadFilter {
    return new FakeBiquadFilter();
  }
}

function stubGlobals(): void {
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {} });
  vi.stubGlobal('window', {
    // 委托给全局定时器，vi.useFakeTimers() 才能接管。
    setInterval: (...args: Parameters<typeof setInterval>) => setInterval(...args),
    clearInterval: (...args: Parameters<typeof clearInterval>) => clearInterval(...args),
    setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args),
    clearTimeout: (...args: Parameters<typeof clearTimeout>) => clearTimeout(...args),
    addEventListener: () => {},
    removeEventListener: () => {},
    AudioContext: FakeAudioContext,
  });
}

stubGlobals();

import { AncientBgmSynth } from '../src/systems/BgmSynth';

describe('AncientBgmSynth 双 play() 淡入泄漏', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    FakeAudio.instances.length = 0;
    FakeAudioContext.instances.length = 0;
    // afterEach 会 unstub 全部全局替身，每轮用例前重建。
    stubGlobals();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('两次 play() promise 同时结算只留一个淡入 interval，stop 后暂停', async () => {
    const synth = new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    // 两次 start() 各挂起一个 play() promise。
    synth.start();
    synth.start();
    expect(audio.playDeferreds).toHaveLength(2);

    // 两个 promise 一起结算 → fadeInAudio 被调两次。
    audio.playDeferreds[0].resolve();
    audio.playDeferreds[1].resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    // 入口 stopFade() 保证同一时刻只有一个淡入 interval；
    // 否则先建的 interval 泄漏空转，淡出也被它清掉、audio 永远不 pause。
    expect(vi.getTimerCount()).toBe(1);

    // 淡入跑完（16 步 × 40ms），音量到达目标、interval 释放。
    await vi.advanceTimersByTimeAsync(16 * 40 + 100);
    expect(audio.volume).toBeCloseTo(0.38);
    expect(vi.getTimerCount()).toBe(0);

    // stop() 后淡出跑完（12 步 × 35ms），audio 暂停、音量复位。
    synth.stop();
    await vi.advanceTimersByTimeAsync(12 * 35 + 100);
    expect(audio.paused).toBe(true);
    expect(audio.volume).toBeCloseTo(0.38);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop 后 play() promise reject 时 .catch() 守卫接住，不启动兜底合成器', async () => {
    // 在原型上监听：.catch() 守卫生效时 startFallbackSynth 根本不
    // 被调用；若只剩入口守卫兜底，本断言会失败 —— 两层守卫可区分。
    const fallbackSpy = vi.spyOn(
      AncientBgmSynth.prototype as unknown as { startFallbackSynth: () => void },
      'startFallbackSynth',
    );
    try {
      const synth = new AncientBgmSynth();
      const audio = FakeAudio.instances[0];

      synth.start();
      expect(audio.playDeferreds).toHaveLength(1);

      // stop() 在先，play() promise 随后才拒绝（被 pause 中断的
      // play() 以 AbortError 拒绝的真实时序）。
      synth.stop();
      audio.playDeferreds[0].reject(new Error('AbortError'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // .catch() 守卫（isPlaying 为 false 即返回）生效：兜底合成器
      // 全程未建 —— 未调用入口、无 AudioContext、无 drone、无下音符
      // 定时器。拒绝已被 .catch() 接住，无未处理异常。
      expect(fallbackSpy).not.toHaveBeenCalled();
      expect(FakeAudioContext.instances).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(1); // 仅剩 stop() 触发的淡出 interval

      // 淡出跑完，audio 暂停、无残留定时器。
      await vi.advanceTimersByTimeAsync(12 * 35 + 100);
      expect(audio.paused).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(FakeAudioContext.instances).toHaveLength(0);
    } finally {
      fallbackSpy.mockRestore();
    }
  });

  it('stop→start 往返后 play() 再 reject，兜底合成器仍能正常启动', async () => {
    const synth = new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    // 第一轮：play() 拒绝 → 兜底合成器真实启动。
    synth.start();
    audio.playDeferreds[0].reject(new Error('NotAllowedError'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.oscillators.every((osc) => osc.started)).toBe(true);
    expect(vi.getTimerCount()).toBe(1); // scheduleNextNote 的下音符定时器

    // stop()：drone 振荡器逐个停止、下音符定时器清除；500ms 后
    // 增益断开、ctx 挂起。
    synth.stop();
    expect(ctx.oscillators.every((osc) => osc.stopped)).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(vi.getTimerCount()).toBe(0);

    // 第二轮：重新 start()，play() 再拒绝 → 兜底合成器重新启动，
    // 不是被上一轮的 stop 锁死：新起 2 个 drone、新排下音符定时器。
    synth.start();
    expect(audio.playDeferreds).toHaveLength(2);
    audio.playDeferreds[1].reject(new Error('NotAllowedError'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(ctx.oscillators).toHaveLength(4);
    expect(ctx.oscillators.slice(2).every((osc) => osc.started)).toBe(true);
    expect(vi.getTimerCount()).toBe(1);
  });

  it('已 stop 状态下直接调 startFallbackSynth，入口守卫生效、不启动', async () => {
    const synth = new AncientBgmSynth();

    // 私有入口直接调用：已 stop（isPlaying 为 false）时守卫返回，
    // 不建 AudioContext、不排任何定时器。
    (synth as unknown as { startFallbackSynth: () => void }).startFallbackSynth();
    expect(FakeAudioContext.instances).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);

    // 守卫是纯返回、不是锁死状态：随后正常 start() + play() 拒绝，
    // 兜底合成器仍能启动。
    const audio = FakeAudio.instances[0];
    synth.start();
    audio.playDeferreds[0].reject(new Error('NotAllowedError'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(FakeAudioContext.instances).toHaveLength(1);
    expect(FakeAudioContext.instances[0].oscillators).toHaveLength(2);
  });
});
