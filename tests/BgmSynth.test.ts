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

  // 非空时下一次 play() 直接以此错误拒绝（自动播放策略建模，见下）。
  rejectWith: Error | null = null;

  play(): Promise<void> {
    // WHATWG internal play steps：play() 被调用时若 paused 为 true，
    // 同步置 paused=false——发生在数据加载与 promise 结算之前。
    // 「挂起期仍 paused」不是真实语义：上一版替身曾如此建模，使
    // stop() 跳过淡出分支、计数断言建立在替身特有前提上（审查
    // #649 复核不成立）；基线替身在 play() 里置 paused=false 恰与
    // 规范一致，并非失真来源。promise 的 resolve 只表示播放真正
    // 开始，不承担 paused 的迁移。
    if (this.rejectWith) {
      // 自动播放被拒单独建模：依据 WHATWG play() 步骤 1——元素
      // 不被允许播放时，在新建 promise、登记 pending、执行
      // internal play steps 之前，直接返回以 NotAllowedError
      // 拒绝的 promise，故不改 paused、不登记挂起 promise。
      // （此前注释以「Chromium 实测错误拒绝后 paused 保持 true」
      // 为据，该实测未能独立复现，改引规范原文。）
      const err = this.rejectWith;
      this.rejectWith = null;
      return Promise.reject(err);
    }
    this.paused = false;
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
        resolve();
      },
      reject: (err: Error) => {
        this.pendingPlays.delete(deferred);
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
    // 模型简化如实标注：规范是在排队的任务中以 AbortError
    // DOMException 拒绝挂起 promise，替身在此同步执行、且以普通
    // Error（message 为 'AbortError'）代替 DOMException；生产
    // 代码不读拒绝原因，不产生假绿。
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

  constructor() {
    FakeAudioContext.instances.push(this);
  }

  // state 必须随 suspend()/resume() 真实迁移：生产代码三处分支都以
  // ctx.state === 'suspended' 为判断条件。替身只维护 state 一份
  // 状态（旧版与之重复的 resumed/suspended 布尔位已删，审查 #649
  // 复核）。模型简化如实标注：真实 resume() 的 state 迁移是异步
  // 的，此处同步迁移；生产代码 resume 后不读 state，不产生假绿
  //（审查 #646 复核标注为模型简化/实机未验证）。
  resume(): void {
    this.state = 'running';
  }
  suspend(): void {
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

  it('stop 后淡出 pause() 中断挂起 play()，.catch() 守卫接住 AbortError，不启动兜底合成器', async () => {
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
      // 阶段一：play() 已按规范同步置 paused=false（promise 仍挂起）。
      expect(audio.paused).toBe(false);

      // 真实因果链（审查 #649 复核要求）：正因 paused=false，
      // stop() 才进淡出分支、建起 1 个淡出 interval —— 不再靠手动
      // reject() 伪造 AbortError，也不以「剩 0 个定时器」这类建立
      // 在替身特有语义上的计数收尾。
      synth.stop();
      expect(vi.getTimerCount()).toBe(1);

      // 淡出跑完 → 生产代码调 audio.pause() → 替身按规范以
      // AbortError 中断挂起的 play() → 拒绝经 .catch() 守卫接住。
      await vi.advanceTimersByTimeAsync(12 * 35 + 100);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();

      // 阶段二：.catch() 守卫（isPlaying 为 false 即返回）生效：
      // 兜底合成器全程未建 —— 未调用入口、无 AudioContext、无
      // 残留定时器；淡出已把元素 pause。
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

  it('stop 后 play() promise 才 resolve 时 .then() 守卫拦下，不再淡入', async () => {
    const synth = new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    synth.start();
    // play() 已同步置 paused=false，stop() 走淡出分支（1 个 interval）。
    synth.stop();
    expect(vi.getTimerCount()).toBe(1);

    // play() promise 在 stop 之后才结算：.then() 守卫（isPlaying 为
    // false 即返回）拦下，不调 fadeInAudio。此前删掉该守卫套件全绿
    //（审查 M9，与 .catch() 守卫对称的既有缺口）：守卫失效时淡入
    // interval 会顶掉淡出 interval、audio 永远不被 pause，下面两条
    // 断言即红。
    audio.playDeferreds[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    await vi.advanceTimersByTimeAsync(12 * 35 + 100);
    expect(audio.paused).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stop→start 往返后 play() 再 reject，兜底合成器仍能正常启动', async () => {
    const synth = new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    // 第一轮：play() 被自动播放策略直接拒 → 兜底合成器真实启动。
    audio.rejectWith = new Error('NotAllowedError');
    synth.start();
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
    expect(ctx.state).toBe('suspended');

    // 第二轮：重新 start()，play() 再被直接拒 → 兜底合成器重新
    // 启动，不是被上一轮的 stop 锁死：新起 2 个 drone、新排下音符
    // 定时器。start() 入口先把 suspended 的 ctx resume 回 running
    //（源码 start() 的 resume 分支，此前从未被任何用例走进，
    // 审查 N1）——只断言 state 本身，不再另设布尔位重复记录。
    audio.rejectWith = new Error('NotAllowedError');
    synth.start();
    expect(ctx.state).toBe('running');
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

    // 守卫是纯返回、不是锁死状态：随后正常 start() + play() 被
    // 直接拒，兜底合成器仍能启动。
    const audio = FakeAudio.instances[0];
    audio.rejectWith = new Error('NotAllowedError');
    synth.start();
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

    audio.rejectWith = new Error('NotAllowedError');
    synth.start();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(FakeAudioContext.instances).toHaveLength(1);
    const ctx = FakeAudioContext.instances[0];
    expect(ctx.state).toBe('running');
    expect(ctx.oscillators).toHaveLength(2);
    expect(ctx.oscillators.every((osc) => osc.started)).toBe(true);
    expect(vi.getTimerCount()).toBe(1); // scheduleNextNote 的下音符定时器
  });

  it('mp3 触发 error 事件时走兜底合成器，stop 后 error 被守卫拦下', async () => {
    // initAudioElement() 的 error 监听与 .catch() 同属守卫调用图；
    // 此前 FakeAudio.addEventListener 是空实现、无从派发，这条接线
    // 完全无测（审查 N2）。
    // 覆盖边界如实标注：振荡器/定时器断言只能钉住「stop 后不再
    // 启动兜底」这一行为结果，分不清监听内守卫与 startFallbackSynth
    // 入口守卫（删前者会被后者兜住，审查 M7）；故另加原型 spy——
    // 监听内守卫失效时入口会被多调一次，调用次数才钉得住它本身。
    const fallbackSpy = vi.spyOn(
      AncientBgmSynth.prototype as unknown as { startFallbackSynth: () => void },
      'startFallbackSynth',
    );
    try {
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
      expect(fallbackSpy).toHaveBeenCalledTimes(1);

      // stop 后再来 error：监听内的 isPlaying 守卫拦下，不再启动，
      // 入口调用次数仍为 1。
      synth.stop();
      await vi.advanceTimersByTimeAsync(600);
      audio.emitError();
      expect(ctx.oscillators).toHaveLength(2);
      expect(vi.getTimerCount()).toBe(0);
      expect(fallbackSpy).toHaveBeenCalledTimes(1);
    } finally {
      fallbackSpy.mockRestore();
    }
  });

  it('替身语义自检：play() 同步置 paused=false，pause() 以 AbortError 中断挂起的 play()', async () => {
    // 替身语义自检（审查 #649 复核）：三项子命题按 WHATWG 规范与
    // Chromium 实测钉死——play() 同步置 paused=false；pause() 以
    // AbortError 中断挂起的 play()；中断后 paused 为 true。
    new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    const playPromise = audio.play();
    const settled = playPromise.then(
      () => 'resolved',
      (err: Error) => `rejected:${err.message}`,
    );
    // internal play steps 在 promise 结算前同步改 paused。
    expect(audio.paused).toBe(false);

    audio.pause();
    await expect(settled).resolves.toBe('rejected:AbortError');
    expect(audio.paused).toBe(true);
  });

  it('替身语义自检：自动播放被拒建模为直接 reject，paused 不变', async () => {
    new AncientBgmSynth();
    const audio = FakeAudio.instances[0];

    audio.rejectWith = new Error('NotAllowedError');
    await expect(audio.play()).rejects.toThrow('NotAllowedError');
    // 直接拒绝不经挂起 promise：paused 保持 true、无挂起项残留。
    expect(audio.paused).toBe(true);
    expect(audio.playDeferreds).toHaveLength(0);
  });
});
