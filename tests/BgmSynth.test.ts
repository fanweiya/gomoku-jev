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
  private pendingPlays = new Set<Deferred>();
  private listeners = new Map<string, Set<() => void>>();

  constructor(_src?: string) {
    FakeAudio.instances.push(this);
  }

  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  removeAttribute(): void {}
  load(): void {}

  // 派发媒体 error 事件，驱动 initAudioElement() 注册的兜底接线。
  emitError(): void {
    for (const fn of this.listeners.get('error') ?? []) fn();
  }

  play(): Promise<void> {
    // 真实语义：play() 挂起期间元素仍 paused，播放真正开始（promise
    // resolve）才置 paused=false；被拒（NotAllowedError/AbortError）
    // 后元素仍 paused。此前替身在 play() 里无条件置 paused=false，
    // 用例的关键断言建立在这一失真之上（审查 N4）。
    let resolve!: () => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<void>((r, j) => {
      resolve = r;
      reject = j;
    });
    const deferred: Deferred = {
      promise,
      resolve: () => {
        this.pendingPlays.delete(deferred);
        this.paused = false;
        resolve();
      },
      reject: (err: Error) => {
        this.pendingPlays.delete(deferred);
        this.paused = true;
        reject(err);
      },
    };
    this.pendingPlays.add(deferred);
    this.playDeferreds.push(deferred);
    return promise;
  }

  pause(): void {
    this.paused = true;
    // HTML 规范：pause() 会中断挂起的 play()，使其以 AbortError 拒绝
    // ——生产注释描述的正是这一真实时序，替身须能复现。
    for (const deferred of [...this.pendingPlays]) {
      deferred.reject(new Error('AbortError'));
    }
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
  // 自动播放策略下新建的 AudioContext 常处于 suspended；用例可经
  // 此旋钮让下一个实例以 suspended 诞生（beforeEach 复位）。
  static initialState = 'running';
  state = FakeAudioContext.initialState;
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillator[] = [];
  resumed = false;
  suspended = false;

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  // state 必须随 suspend()/resume() 真实迁移：生产代码三处分支都以
  // ctx.state === 'suspended' 为判断条件，替身只改布尔位会让这些
  // 分支永不进入且无从断言（审查 N1）。
  resume(): void {
    this.resumed = true;
    this.state = 'running';
  }
  suspend(): void {
    this.suspended = true;
    this.state = 'suspended';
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
    FakeAudioContext.initialState = 'running';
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
    // 「拒绝已被 .catch() 接住」必须有可失败的观测：收集本用例期间
    // 的 unhandledRejection，结尾断言为空。删掉源码 .catch() 后拒绝
    // 无人接管、本断言即失败（此前仅靠注释声明，审查 N3）。
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const synth = new AncientBgmSynth();
      const audio = FakeAudio.instances[0];

      synth.start();
      expect(audio.playDeferreds).toHaveLength(1);

      // stop() 在先，play() promise 随后才拒绝（被 pause 中断的
      // play() 以 AbortError 拒绝的真实时序）。此时 play() 尚未真正
      // 开始播放、元素仍 paused，stop() 不会建淡出 interval —— 此前
      // 断言「剩 1 个淡出 interval」是替身在 play() 里提前置
      // paused=false 的失真产物（审查 N4）。
      synth.stop();
      audio.playDeferreds[0].reject(new Error('AbortError'));
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // .catch() 守卫（isPlaying 为 false 即返回）生效：兜底合成器
      // 全程未建 —— 未调用入口、无 AudioContext、无 drone、无下音符
      // 定时器、无任何残留定时器；元素保持 paused。
      expect(fallbackSpy).not.toHaveBeenCalled();
      expect(FakeAudioContext.instances).toHaveLength(0);
      expect(vi.getTimerCount()).toBe(0);
      expect(audio.paused).toBe(true);

      // 让出一个真实宏任务，Node 才有机会发出 unhandledRejection；
      // .catch() 存在时收集为空。
      vi.useRealTimers();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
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
    // 增益断开、ctx 挂起 —— state 必须真的迁到 suspended，此前替身
    // 只改布尔位且从未被断言，删掉源码 ctx.suspend() 测试也全绿
    //（审查 N1）。
    synth.stop();
    expect(ctx.oscillators.every((osc) => osc.stopped)).toBe(true);
    await vi.advanceTimersByTimeAsync(600);
    expect(vi.getTimerCount()).toBe(0);
    expect(ctx.suspended).toBe(true);
    expect(ctx.state).toBe('suspended');

    // 第二轮：重新 start()，play() 再拒绝 → 兜底合成器重新启动，
    // 不是被上一轮的 stop 锁死：新起 2 个 drone、新排下音符定时器。
    // start() 入口先把 suspended 的 ctx resume 回 running（源码
    // start() 的 resume 分支，此前从未被任何用例走进，审查 N1）。
    synth.start();
    expect(ctx.resumed).toBe(true);
    expect(ctx.state).toBe('running');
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

  it('兜底新建的 AudioContext 处于 suspended 时被 resume 后才发声', async () => {
    // 自动播放策略下新建 ctx 常为 suspended：startFallbackSynth 建
    // ctx 后必须先 resume（源码 startFallbackSynth 的 resume 分支，
    // 此前从未被走进，删掉它测试也全绿，审查 N1）。
    FakeAudioContext.initialState = 'suspended';
    const synth = new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    synth.start();
    audio.playDeferreds[0].reject(new Error('NotAllowedError'));
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.resumed).toBe(true);
    expect(ctx.state).toBe('running');
    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.oscillators.every((osc) => osc.started)).toBe(true);
    expect(vi.getTimerCount()).toBe(1); // scheduleNextNote 的下音符定时器
  });

  it('mp3 触发 error 事件时走兜底合成器，stop 后 error 被守卫拦下', async () => {
    // initAudioElement() 的 error 监听与 .catch() 同属守卫调用图；
    // 此前 FakeAudio.addEventListener 是空实现、无从派发，这条接线
    // 完全无测（审查 N2）。
    const synth = new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    // 播放中（play() 尚挂起）文件加载失败 → error → 兜底启动。
    synth.start();
    audio.emitError();
    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.oscillators.every((osc) => osc.started)).toBe(true);
    expect(vi.getTimerCount()).toBe(1); // scheduleNextNote 的下音符定时器

    // stop 后再来 error：监听内的 isPlaying 守卫拦下，不再启动。
    synth.stop();
    await vi.advanceTimersByTimeAsync(600);
    audio.emitError();
    expect(ctx.oscillators).toHaveLength(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('pause() 中断挂起的 play() 时 promise 以 AbortError 拒绝且元素仍 paused', async () => {
    // 替身语义自检（审查 N4）：复现生产注释所述真实时序，靠手动
    // reject 拼不出来。
    new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    const playPromise = audio.play();
    const settled = playPromise.then(
      () => 'resolved',
      (err: Error) => `rejected:${err.message}`,
    );
    expect(audio.paused).toBe(true); // 挂起期间尚未开始播放

    audio.pause();
    await expect(settled).resolves.toBe('rejected:AbortError');
    expect(audio.paused).toBe(true);
  });
});
