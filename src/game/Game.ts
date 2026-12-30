import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { Loop } from '../core/Loop';
import { createRenderer, resizeRenderer } from '../core/Renderer';
import { BoardView, type GridIntersection } from '../entities/BoardView';
import { Hud } from '../systems/Hud';
import { SettingsDialog } from '../systems/SettingsDialog';
import { AncientBgmSynth } from '../systems/BgmSynth';
import {
  createBoard,
  checkWin,
  isBoardFull,
  formatBoardWithCoordinates,
  cellKey,
  formatMovesText,
  getCandidates,
  type Board,
  type Cell,
} from './GomokuCore';
import { chooseAiMove } from './JevClient';
import { loadAiConfig } from './AiConfig';
import { disposeObject3D } from '../utils/dispose';
import { getRandom, setSeed } from '../utils/random';

type GameResult = 'win' | 'lose' | 'draw';

function isGameResult(value: unknown): value is GameResult {
  return value === 'win' || value === 'lose' || value === 'draw';
}

/** localStorage 是外部数据：非法条目在边界丢弃，内部只见 GameResult */
function parseResults(raw: string | null): GameResult[] {
  if (!raw) return [];
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isGameResult);
}

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(46, 1, 0.1, 100);
  private readonly hud = new Hud();
  private readonly settingsDialog = new SettingsDialog();
  private readonly boardView = new BoardView();
  private readonly loop = new Loop(
    (delta, elapsed) => this.update(delta, elapsed),
    () => this.render(),
  );

  private readonly raycaster = new THREE.Raycaster();
  private readonly boardPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly planeIntersectPoint = new THREE.Vector3();

  private readonly controls: OrbitControls;
  private readonly shakeVec = new THREE.Vector3();
  private shakeRemaining = 0;
  private shakeDuration = 0.5;
  private shakeAmplitude = 0;
  private readonly pointer = new THREE.Vector2();
  private readonly pointerDownPos = new THREE.Vector2();
  private pointerDownTime = 0;
  // 触控状态：pressedPointers 记录当前所有按下的触点；tapPointerId 是用于点击判定的那根手指；
  // 手势期间一旦出现多指（tapCancelled=true），本次手势禁止落子，直到所有触点释放
  private readonly pressedPointers = new Set<number>();
  private tapPointerId: number | null = null;
  private tapCancelled = false;

  private board: Board = createBoard();
  private turn: 'human' | 'ai' | 'over' = 'human';
  private winner: null | 'human' | 'ai' | 'draw' = null;
  private moves = 0;
  private frame = 0;
  private elapsed = 0;
  private complete = false;
  private reducedMotion = false;
  private pausedForScreenshot = false;
  private aiThinkingStartTime: number | null = null;
  // AI 请求代际计数器：重开新局时递增，使在途的旧请求返回后被识别为过期而丢弃
  private aiGeneration = 0;

  /** 落子历史（悔棋与棋谱共用），按落子顺序记录 */
  private moveHistory: { row: number; col: number; color: 1 | 2 }[] = [];
  /** 触控两段式落子的已选格；桌面端单击直落，不使用 */
  private pendingSelection: GridIntersection | null = null;
  /** 无效操作提示的节流时刻，避免连点刷屏 */
  private lastHintAt = 0;
  /** 本次会话累计成功落子数（操作提示在前几手后自动收起） */
  private hintPlacements = 0;
  /** 键盘落子的焦点格，方向键移动、Enter 落子 */
  private keyboardCell: GridIntersection = { row: 7, col: 7 };

  // 按需渲染：静止局面跳过 WebGL render，省电省热
  private renderDirty = true;
  private controlsMoved = false;
  private lastDiagnosticsAt = 0;

  private tableMesh: THREE.Mesh | null = null;
  private hemisphereLight: THREE.HemisphereLight | null = null;
  private sunLight: THREE.DirectionalLight | null = null;
  private rimLight: THREE.DirectionalLight | null = null;
  private currentTheme: 'dark' | 'light' = 'dark';
  private readonly bgmSynth = new AncientBgmSynth();

  private readonly reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private readonly canvas: HTMLCanvasElement) {
    const savedTheme = localStorage.getItem('gomoku_theme');
    if (savedTheme === 'light' || savedTheme === 'dark') {
      this.currentTheme = savedTheme;
    }
    document.body.setAttribute('data-theme', this.currentTheme);

    this.renderer = createRenderer(canvas);
    this.camera.position.set(0, 16.5, 12.8);

    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.target.set(0, 0, 0);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.enablePan = false;
    this.controls.minDistance = 7;
    this.controls.maxDistance = 55;
    this.controls.minPolarAngle = 0.1;
    this.controls.maxPolarAngle = 1.5;
    this.controls.rotateSpeed = 0.85;
    this.controls.zoomSpeed = 0.9;
    this.controls.zoomToCursor = true;
    this.controls.update();
    this.fitCameraToViewport();
    // 用户转动过相机后就不再自动调整；手机转屏时若未操作过则重新适配
    this.controls.addEventListener('start', () => { this.userMovedCamera = true; });
    window.addEventListener('resize', this.onWindowResize);

    // reducedMotion 优先级：localStorage 用户手动覆盖 > 系统 prefers-reduced-motion
    const userReducedPref = localStorage.getItem('gomoku_reduced_motion');
    this.reducedMotion = userReducedPref !== null
      ? userReducedPref === 'true'
      : this.reducedMotionQuery.matches;
    this.reducedMotionQuery.addEventListener('change', this.onReducedMotionChange);

    this.createScene();
    this.setupEvents();
    this.hud.onRestart(() => this.restartGame());
    this.hud.onUndo(() => this.undoLastRound());
    this.hud.setRestartGuard(() => this.moves > 0 && this.turn !== 'over');
    this.hud.setFocusReturn(this.canvas);
    this.hud.setCameraHintText(
      window.matchMedia('(pointer: coarse)').matches
        ? '拖动旋转 · 双指缩放 · 连点两下同一交叉点下子'
        : '拖动旋转 360° · 滚轮/双指缩放 · 点击交叉点下子',
    );
    this.hud.setUndoEnabled(false);
    this.hud.setHumanTurn();

    const themeBtn = document.getElementById('theme-btn');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        this.toggleTheme();
        themeBtn.textContent = this.currentTheme === 'light' ? '☀️ 明亮' : '🌙 暗色';
      });
      themeBtn.textContent = this.currentTheme === 'light' ? '☀️ 明亮' : '🌙 暗色';
    }

    const bgmBtn = document.getElementById('bgm-btn');
    if (bgmBtn) {
      bgmBtn.addEventListener('click', () => {
        const active = this.bgmSynth.toggle();
        bgmBtn.textContent = active ? '🎵 高山流水: 开' : '🎵 高山流水: 关';
      });
      bgmBtn.textContent = this.bgmSynth.active ? '🎵 高山流水: 开' : '🎵 高山流水: 关';
    }

    const initialConfig = loadAiConfig();
    this.hud.setAiPlayerLabel(`${initialConfig.shortName || 'Jev AI'} · 白`, initialConfig.shortName);
    this.settingsDialog.onConfigSaved((cfg) => {
      this.hud.setAiPlayerLabel(`${cfg.shortName || 'Jev AI'} · 白`, cfg.shortName);
    });

    resizeRenderer(this.renderer, this.camera, 2);
    this.installTestHooks();
    this.publishDiagnostics(true);
  }

  private readonly onReducedMotionChange = (event: MediaQueryListEvent): void => {
    // 存在 localStorage 手动覆盖时，系统偏好变化不生效
    const userReducedPref = localStorage.getItem('gomoku_reduced_motion');
    this.reducedMotion = userReducedPref !== null ? userReducedPref === 'true' : event.matches;
  };

  start(): void {
    this.loop.start();
  }

  dispose(): void {
    this.loop.stop();
    this.detachEvents();
    this.reducedMotionQuery.removeEventListener('change', this.onReducedMotionChange);
    this.controls.dispose();
    window.removeEventListener('resize', this.onWindowResize);
    this.hud.dispose();
    this.settingsDialog.dispose();
    this.bgmSynth.dispose();
    this.boardView.dispose();
    // 释放 createScene() 中直接挂在 scene 上的 table/灯光（boardView 已自行释放，重复 dispose 安全）
    disposeObject3D(this.scene);
    this.renderer.dispose();
    window.__THREE_GAME_DIAGNOSTICS__ = undefined;
    window.__THREE_GAME_TEST_HOOKS__ = undefined;
  }

  private update(delta: number, elapsed: number): void {
    this.frame += 1;
    if (this.pausedForScreenshot) {
      this.publishDiagnostics();
      return;
    }
    if (!this.complete) {
      this.elapsed += delta;
    }

    if (resizeRenderer(this.renderer, this.camera, 2)) {
      this.renderDirty = true;
    }

    if (this.turn === 'ai' && this.aiThinkingStartTime !== null) {
      const seconds = Math.floor((performance.now() - this.aiThinkingStartTime) / 1000);
      this.hud.setAiThinking(seconds);
    }

    if (this.controls.update()) {
      this.controlsMoved = true;
    }
    if (this.shakeRemaining > 0) {
      this.shakeRemaining = Math.max(0, this.shakeRemaining - delta);
    }

    this.boardView.update(delta, elapsed);
    this.publishDiagnostics();
  }

  private render(): void {
    // 静止局面（无相机运动、无动画、无震屏、无待渲染变更）跳过整帧渲染
    if (
      !this.renderDirty &&
      !this.controlsMoved &&
      this.shakeRemaining <= 0 &&
      !this.boardView.hasActiveAnimations()
    ) {
      return;
    }
    this.renderDirty = false;
    this.controlsMoved = false;
    const shake = this.getShakeOffset();
    this.camera.position.add(shake);
    this.renderer.render(this.scene, this.camera);
    this.camera.position.sub(shake);
  }

  private triggerShake(kind: 'win' | 'lose'): void {
    if (this.reducedMotion) return;
    this.shakeDuration = 0.5;
    this.shakeAmplitude = kind === 'win' ? 0.22 : 0.4;
    this.shakeRemaining = this.shakeDuration;
  }

  private getShakeOffset(): THREE.Vector3 {
    if (this.reducedMotion || this.shakeRemaining <= 0) {
      return this.shakeVec.set(0, 0, 0);
    }
    const intensity = (this.shakeRemaining / this.shakeDuration) * this.shakeAmplitude;
    return this.shakeVec
      .set(getRandom() * 2 - 1, getRandom() * 2 - 1, getRandom() * 2 - 1)
      .multiplyScalar(intensity);
  }

  private userMovedCamera = false;

  private readonly onWindowResize = (): void => {
    if (!this.userMovedCamera) {
      this.fitCameraToViewport();
    }
  };

  /** 按视口宽高比调整初始相机距离：窄竖屏拉远，保证棋盘横向完整入画 */
  private fitCameraToViewport(): void {
    const aspect = this.canvas.clientWidth / Math.max(1, this.canvas.clientHeight);
    // 棋盘对角线约 23；竖屏(aspect<0.7)拉到远景，横屏保持中景
    const distance = aspect < 0.7 ? 42 : aspect < 1.1 ? 30 : 21;
    // 竖屏时注视点向近端偏移，让棋盘落在画面中上部，减少下方大片空黑
    this.controls.target.set(0, 0, aspect < 0.7 ? 2.2 : 0);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.camera.position.copy(this.controls.target).addScaledVector(dir, distance);
    this.controls.update();
    this.renderDirty = true;
  }

  private createScene(): void {
    const isLight = this.currentTheme === 'light';
    this.scene.background = new THREE.Color(isLight ? '#ece7dc' : '#111312');

    this.hemisphereLight = new THREE.HemisphereLight(
      isLight ? '#ffffff' : '#f5efe6',
      isLight ? '#a89f91' : '#1d2024',
      isLight ? 2.0 : 1.6
    );
    this.scene.add(this.hemisphereLight);

    this.sunLight = new THREE.DirectionalLight(isLight ? '#fff8ea' : '#fff2d8', isLight ? 2.6 : 2.4);
    this.sunLight.position.set(-7, 16, 9);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 0.5;
    this.sunLight.shadow.camera.far = 36;
    this.sunLight.shadow.camera.left = -15;
    this.sunLight.shadow.camera.right = 15;
    this.sunLight.shadow.camera.top = 15;
    this.sunLight.shadow.camera.bottom = -15;
    this.scene.add(this.sunLight);

    this.rimLight = new THREE.DirectionalLight(isLight ? '#9fc2d6' : '#7fa4ba', isLight ? 0.6 : 0.45);
    this.rimLight.position.set(8, 8, -8);
    this.scene.add(this.rimLight);

    // 桌面承接棋盘与棋罐投影
    this.tableMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(80, 80),
      new THREE.MeshStandardMaterial({
        color: isLight ? '#dcd5c7' : '#1a1512',
        roughness: 0.92,
        metalness: 0.02
      }),
    );
    this.tableMesh.rotation.x = -Math.PI / 2;
    this.tableMesh.position.y = -0.7;
    this.tableMesh.receiveShadow = true;
    this.scene.add(this.tableMesh);

    this.scene.add(this.boardView.group);
  }

  public toggleTheme(): void {
    this.setTheme(this.currentTheme === 'dark' ? 'light' : 'dark');
  }

  public setTheme(theme: 'dark' | 'light'): void {
    this.currentTheme = theme;
    localStorage.setItem('gomoku_theme', theme);
    document.body.setAttribute('data-theme', theme);

    const isLight = theme === 'light';
    this.scene.background = new THREE.Color(isLight ? '#ece7dc' : '#111312');
    if (this.hemisphereLight) {
      this.hemisphereLight.color.set(isLight ? '#ffffff' : '#f5efe6');
      this.hemisphereLight.groundColor.set(isLight ? '#a89f91' : '#1d2024');
      this.hemisphereLight.intensity = isLight ? 2.0 : 1.6;
    }
    if (this.sunLight) {
      this.sunLight.color.set(isLight ? '#fff8ea' : '#fff2d8');
      this.sunLight.intensity = isLight ? 2.6 : 2.4;
    }
    if (this.rimLight) {
      this.rimLight.color.set(isLight ? '#9fc2d6' : '#7fa4ba');
      this.rimLight.intensity = isLight ? 0.6 : 0.45;
    }
    if (this.tableMesh) {
      const mat = this.tableMesh.material as THREE.MeshStandardMaterial;
      mat.color.set(isLight ? '#dcd5c7' : '#1a1512');
    }
    this.renderDirty = true;
  }

  private setupEvents(): void {
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('keydown', this.onKeyDown);
  }

  private detachEvents(): void {
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerCancel);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('keydown', this.onKeyDown);
  }

  private readonly onPointerMove = (event: PointerEvent): void => {
    // 触控拖动是旋转视角手势，ghost 不跟随手指（落子走两段式点选）
    if (event.pointerType !== 'mouse') {
      return;
    }
    this.renderDirty = true;

    if (this.turn !== 'human') {
      this.boardView.hideGhost();
      return;
    }

    if (this.pendingSelection) {
      this.boardView.showGhostSelected(this.pendingSelection.row, this.pendingSelection.col);
      return;
    }

    const cell = this.pickCell(event.clientX, event.clientY);
    if (cell && this.board[cell.row][cell.col] === 0) {
      this.boardView.showGhost(cell.row, cell.col);
      return;
    }

    this.boardView.hideGhost();
  };

  /** 屏幕坐标 → 棋盘交叉点（吸附范围外返回 null） */
  private pickCell(clientX: number, clientY: number): GridIntersection | null {
    const rect = this.canvas.getBoundingClientRect();
    this.pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    this.pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1;

    this.raycaster.setFromCamera(this.pointer, this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.boardPlane, this.planeIntersectPoint);
    if (!hit) {
      return null;
    }
    return this.boardView.getIntersectionAt(
      this.planeIntersectPoint.x,
      this.planeIntersectPoint.z,
    );
  }

  /** 无效操作反馈：副状态短提示，1.5 秒节流避免连点刷屏 */
  private showHintThrottled(text: string): void {
    const now = performance.now();
    if (now - this.lastHintAt < 1500) {
      return;
    }
    this.lastHintAt = now;
    this.hud.setHint(text);
  }

  private setPendingSelection(cell: GridIntersection): void {
    this.pendingSelection = cell;
    this.boardView.showGhostSelected(cell.row, cell.col);
    this.renderDirty = true;
    this.hud.setHint(`已选 ${cellKey(cell.row, cell.col)} · 再点一次下子`);
  }

  private clearPendingSelection(): void {
    if (!this.pendingSelection) {
      return;
    }
    this.pendingSelection = null;
    this.boardView.hideGhost();
    this.renderDirty = true;
  }

  private readonly onPointerDown = (event: PointerEvent): void => {
    if (this.pressedPointers.size > 0) {
      // 已有手指在屏幕上：多指手势出现，取消本次点击的落子资格
      this.tapCancelled = true;
      this.pressedPointers.add(event.pointerId);
      return;
    }
    this.pressedPointers.add(event.pointerId);
    this.tapPointerId = event.pointerId;
    this.tapCancelled = false;
    this.pointerDownPos.set(event.clientX, event.clientY);
    this.pointerDownTime = performance.now();
  };

  private readonly onPointerUp = (event: PointerEvent): void => {
    this.pressedPointers.delete(event.pointerId);
    // 只处理点击判定的那根手指，其他手指的抬起直接忽略
    if (event.pointerId !== this.tapPointerId) {
      return;
    }
    this.tapPointerId = null;
    if (this.tapCancelled) {
      // 手势期间出现过多指：禁止落子，直到所有触点释放后下一次手势才恢复
      this.tapCancelled = false;
      return;
    }
    const dx = event.clientX - this.pointerDownPos.x;
    const dy = event.clientY - this.pointerDownPos.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    const duration = performance.now() - this.pointerDownTime;

    if (distance > 10 || duration > 700) {
      return;
    }

    if (this.turn === 'ai') {
      this.showHintThrottled('等 AI 下子后轮到你');
      return;
    }
    if (this.turn !== 'human') {
      return;
    }

    const cell = this.pickCell(event.clientX, event.clientY);
    if (!cell) {
      // 点偏（吸附范围外）：触控没有 hover 预览，必须给明确反馈
      if (event.pointerType === 'touch') {
        this.showHintThrottled('没点中交叉点，再试一次');
      }
      return;
    }
    if (this.board[cell.row][cell.col] !== 0) {
      this.showHintThrottled('该位置已有棋子');
      return;
    }

    if (event.pointerType === 'touch') {
      // 触控两段式：先点选预览，再点同一格确认落子；点别格改选
      if (
        this.pendingSelection &&
        this.pendingSelection.row === cell.row &&
        this.pendingSelection.col === cell.col
      ) {
        this.clearPendingSelection();
        this.handleHumanMove(cell.row, cell.col);
      } else {
        this.setPendingSelection(cell);
      }
      return;
    }

    this.clearPendingSelection();
    this.handleHumanMove(cell.row, cell.col);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    const { row, col } = this.keyboardCell;
    let next: GridIntersection | null = null;
    switch (event.key) {
      case 'ArrowUp':
        next = { row: Math.max(0, row - 1), col };
        break;
      case 'ArrowDown':
        next = { row: Math.min(14, row + 1), col };
        break;
      case 'ArrowLeft':
        next = { row, col: Math.max(0, col - 1) };
        break;
      case 'ArrowRight':
        next = { row, col: Math.min(14, col + 1) };
        break;
      case 'Enter':
      case ' ':
        event.preventDefault();
        if (this.turn === 'ai') {
          this.showHintThrottled('等 AI 下子后轮到你');
          return;
        }
        if (this.turn !== 'human') {
          return;
        }
        if (this.board[row][col] !== 0) {
          this.showHintThrottled('该位置已有棋子');
          return;
        }
        this.clearPendingSelection();
        this.handleHumanMove(row, col);
        return;
      default:
        return;
    }
    event.preventDefault();
    this.keyboardCell = next;
    this.renderDirty = true;
    if (this.turn === 'human') {
      if (this.pendingSelection) {
        this.boardView.showGhostSelected(this.pendingSelection.row, this.pendingSelection.col);
      } else {
        this.boardView.showGhost(next.row, next.col);
      }
    }
  };

  private readonly onPointerLeave = (): void => {
    this.boardView.hideGhost();
  };

  private readonly onPointerCancel = (event: PointerEvent): void => {
    // 手势被系统取消（如来电、多指冲突）时释放该触点占用，避免 pressedPointers 永久残留
    this.pressedPointers.delete(event.pointerId);
    if (event.pointerId === this.tapPointerId) {
      this.tapPointerId = null;
      this.tapCancelled = false;
    }
    this.boardView.hideGhost();
  };

  private handleHumanMove(row: number, col: number): void {
    this.board[row][col] = 1;
    this.moves += 1;
    this.moveHistory.push({ row, col, color: 1 });
    this.boardView.placePiece(row, col, 1, this.reducedMotion);
    this.boardView.hideGhost();
    this.renderDirty = true;
    this.hintPlacements += 1;
    if (this.hintPlacements === 3) {
      this.hud.dismissCameraHint();
    }

    if (checkWin(this.board, row, col)) {
      this.winner = 'human';
      this.turn = 'over';
      this.complete = true;
      const line = this.findWinningLine(row, col, 1);
      this.boardView.highlightWinningPieces(line);
      this.boardView.celebrate(line, this.reducedMotion);
      this.triggerShake('win');
      this.recordResult('human');
      this.hud.showGameOver('human', this.moves, {
        recordText: this.recordText(),
        movesText: this.buildMovesText(),
      });
      this.refreshUndoEnabled();
      this.publishDiagnostics(true);
      return;
    }

    if (isBoardFull(this.board)) {
      this.winner = 'draw';
      this.turn = 'over';
      this.complete = true;
      this.recordResult('draw');
      this.hud.showGameOver('draw', this.moves, {
        recordText: this.recordText(),
        movesText: this.buildMovesText(),
      });
      this.refreshUndoEnabled();
      this.publishDiagnostics(true);
      return;
    }

    this.turn = 'ai';
    this.aiThinkingStartTime = performance.now();
    this.hud.setAiThinking(0);
    this.refreshUndoEnabled();
    this.publishDiagnostics(true);

    void this.executeAiTurn(this.aiGeneration);
  }

  private async executeAiTurn(generation: number): Promise<void> {
    try {
      const candidates = getCandidates(this.board, 2);
      if (candidates.length === 0) {
        return;
      }

      // 混合决策保护架构：
      // 当最高评分候选点具备绝对战术杀招或阻截（评分 >= 1,000,000，如自身连五、封堵对方活四/连五），
      // 直接执行本地最优解，消除大语言模型幻觉导致失误的风险。
      if (candidates[0].score >= 1_000_000) {
        if (this.turn !== 'ai' || generation !== this.aiGeneration) {
          return;
        }
        const best = candidates[0];
        this.applyAiMove(best.row, best.col, best.key, 1.0, 'rule');
        return;
      }

      const boardString = formatBoardWithCoordinates(this.board);
      const choice = await chooseAiMove(boardString, candidates, this.moveHistory);

      // 双重过期校验：回合已变，或请求代际已过期（重开新局），都直接丢弃
      if (this.turn !== 'ai' || generation !== this.aiGeneration) {
        return;
      }

      const { row, col, key, confidence, source } = choice;
      this.applyAiMove(row, col, key, confidence, source);
    } catch (error) {
      console.error('AI 走棋处理发生异常:', error);
      // 异常兜底：把回合交还给玩家，避免永久卡死在"思考中"
      if (this.turn === 'ai') {
        this.turn = 'human';
        this.aiThinkingStartTime = null;
        this.hud.setHumanTurn('AI 出错，已交还回合');
        this.refreshUndoEnabled();
        this.publishDiagnostics(true);
      }
    }
  }

  private applyAiMove(
    row: number,
    col: number,
    key: string,
    confidence: number,
    source: 'jev' | 'fallback' | 'rule'
  ): void {
    const size = this.board.length;
    if (
      !Number.isInteger(row) ||
      !Number.isInteger(col) ||
      row < 0 ||
      row >= size ||
      col < 0 ||
      col >= size
    ) {
      throw new Error(`AI 返回非法坐标: (${row}, ${col})`);
    }
    this.board[row][col] = 2;
    this.moves += 1;
    this.moveHistory.push({ row, col, color: 2 });
    this.boardView.placePiece(row, col, 2, this.reducedMotion);
    this.renderDirty = true;

    if (checkWin(this.board, row, col)) {
      this.winner = 'ai';
      this.turn = 'over';
      this.complete = true;
      const line = this.findWinningLine(row, col, 2);
      this.boardView.highlightWinningPieces(line);
      this.boardView.celebrate(line, this.reducedMotion);
      this.triggerShake('lose');
      this.recordResult('ai');
      this.hud.showGameOver('ai', this.moves, {
        recordText: this.recordText(),
        movesText: this.buildMovesText(),
      });
      this.refreshUndoEnabled();
      this.publishDiagnostics(true);
      return;
    }

    if (isBoardFull(this.board)) {
      this.winner = 'draw';
      this.turn = 'over';
      this.complete = true;
      this.recordResult('draw');
      this.hud.showGameOver('draw', this.moves, {
        recordText: this.recordText(),
        movesText: this.buildMovesText(),
      });
      this.refreshUndoEnabled();
      this.publishDiagnostics(true);
      return;
    }

    this.turn = 'human';
    this.aiThinkingStartTime = null;
    if (source === 'rule') {
      this.hud.setHumanTurn(`战术必应着法 · ${key}`);
    } else if (source === 'fallback') {
      this.hud.setHumanTurn('Jev 暂时不可用 · 本地兜底着法');
    } else if (typeof confidence === 'number' && confidence > 0) {
      this.hud.setHumanTurn(`Jev: ${key} (${confidence.toFixed(2)})`);
    } else {
      this.hud.setHumanTurn(`Jev: ${key}`);
    }
    this.refreshUndoEnabled();
    this.publishDiagnostics(true);
  }

  private findWinningLine(row: number, col: number, color: Cell): GridIntersection[] {
    const directions = [
      [0, 1],
      [1, 0],
      [1, 1],
      [1, -1],
    ];

    for (const [dr, dc] of directions) {
      const line: GridIntersection[] = [{ row, col }];

      let r = row + dr;
      let c = col + dc;
      while (r >= 0 && r < 15 && c >= 0 && c < 15 && this.board[r][c] === color) {
        line.push({ row: r, col: c });
        r += dr;
        c += dc;
      }

      r = row - dr;
      c = col - dc;
      while (r >= 0 && r < 15 && c >= 0 && c < 15 && this.board[r][c] === color) {
        line.unshift({ row: r, col: c });
        r -= dr;
        c -= dc;
      }

      if (line.length >= 5) {
        return line;
      }
    }

    return [{ row, col }];
  }

  private restartGame(): void {
    this.board = createBoard();
    this.turn = 'human';
    this.winner = null;
    this.moves = 0;
    this.moveHistory = [];
    this.pendingSelection = null;
    this.keyboardCell = { row: 7, col: 7 };
    this.elapsed = 0;
    this.complete = false;
    this.aiThinkingStartTime = null;
    // 新局递增代际，使重开前在途的旧 AI 请求返回后被识别为过期而丢弃
    this.aiGeneration++;

    this.boardView.reset();
    this.shakeRemaining = 0;
    this.renderDirty = true;
    this.hud.hideGameOver();
    this.hud.setHumanTurn();
    this.refreshUndoEnabled();
    this.publishDiagnostics(true);
  }

  private canUndo(): boolean {
    return this.turn === 'human' && this.moveHistory.some((m) => m.color === 1);
  }

  private refreshUndoEnabled(): void {
    this.hud.setUndoEnabled(this.canUndo());
  }

  /** 悔棋：撤最近一轮（Jev 的上一手 + 玩家的上一手）；仅在玩家回合可用，避免与在途 AI 请求竞态 */
  private undoLastRound(): void {
    if (!this.canUndo()) {
      return;
    }
    this.clearPendingSelection();
    let removedHuman = false;
    while (this.moveHistory.length > 0 && !removedHuman) {
      const entry = this.moveHistory.pop()!;
      this.board[entry.row][entry.col] = 0;
      this.boardView.removePiece(entry.row, entry.col, entry.color);
      this.moves -= 1;
      if (entry.color === 1) {
        removedHuman = true;
      }
    }
    const last = this.moveHistory[this.moveHistory.length - 1];
    this.boardView.syncLastMoveMarker(last ? { row: last.row, col: last.col } : null, last?.color ?? 1);
    this.renderDirty = true;
    this.hud.setHumanTurn('已悔棋 · 轮到你下子');
    this.refreshUndoEnabled();
    this.publishDiagnostics(true);
  }

  /** 跨局战绩：localStorage 存最近 30 局结果，终局时追加一次 */
  private recordResult(winner: 'human' | 'ai' | 'draw'): void {
    try {
      const key = 'gomoku-jev-results';
      const raw = window.localStorage.getItem(key);
      const results = parseResults(raw);
      results.push(winner === 'human' ? 'win' : winner === 'ai' ? 'lose' : 'draw');
      window.localStorage.setItem(key, JSON.stringify(results.slice(-30)));
    } catch {
      // 隐私模式等场景下 localStorage 不可用：战绩只是展示层，静默跳过
    }
  }

  private recordText(): string {
    try {
      const raw = window.localStorage.getItem('gomoku-jev-results');
      const results = parseResults(raw);
      if (results.length === 0) {
        return '';
      }
      const recent = results.slice(-10);
      const wins = recent.filter((r) => r === 'win').length;
      const losses = recent.filter((r) => r === 'lose').length;
      const draws = recent.length - wins - losses;
      return `近 ${recent.length} 局 ${wins} 胜 ${losses} 负 ${draws} 和`;
    } catch {
      return '';
    }
  }

  private buildMovesText(): string {
    return formatMovesText(this.moveHistory);
  }

  private simulateCompleteForTest(): void {
    this.restartGame();

    const winLine: GridIntersection[] = [];
    for (let c = 3; c <= 7; c++) {
      this.board[7][c] = 1;
      this.boardView.placePiece(7, c, 1, true);
      winLine.push({ row: 7, col: c });
      this.moveHistory.push({ row: 7, col: c, color: 1 });
      if (c <= 6) {
        this.board[8][c] = 2;
        this.boardView.placePiece(8, c, 2, true);
        this.moveHistory.push({ row: 8, col: c, color: 2 });
      }
    }

    this.moves = 9;
    this.complete = true;
    this.winner = 'human';
    this.turn = 'over';

    this.boardView.highlightWinningPieces(winLine);
    this.boardView.celebrate(winLine, this.reducedMotion);
    this.triggerShake('win');
    this.hud.showGameOver('human', this.moves);
    this.publishDiagnostics();
  }

  private installTestHooks(): void {
    // 测试钩子只存在于开发构建；生产页面不暴露可改写对局状态的入口。
    if (!import.meta.env.DEV) return;
    window.__THREE_GAME_TEST_HOOKS__ = {
      seed: (value: number) => {
        setSeed(value);
      },
      setState: (name: string) => {
        if (name === 'active-play') {
          this.restartGame();
          this.renderDirty = true;
          this.render();
          this.publishDiagnostics(true);
          return { state: name };
        }
        if (name === 'complete') {
          this.simulateCompleteForTest();
          this.renderDirty = true;
          this.render();
          this.publishDiagnostics(true);
          return { state: name };
        }
        throw new Error(`未知测试状态: ${name}`);
      },
      setPausedForScreenshot: (paused: boolean) => {
        this.pausedForScreenshot = paused;
      },
      setReducedMotion: (enabled: boolean) => {
        this.reducedMotion = enabled;
        this.renderDirty = true;
        this.render();
        this.publishDiagnostics(true);
      },
      hideDebugUi: (_hidden: boolean) => {},
    };
  }

  private publishDiagnostics(force = false): void {
    // 诊断只在开发构建发布；生产环境跳过，避免保留逐帧观测入口。
    if (!import.meta.env.DEV) return;
    // 逐帧调用时降频到 200ms 一次，避免每帧构造诊断对象并写 window 全局；
    // 状态变更点以 force=true 立即发布
    const now = performance.now();
    if (!force && now - this.lastDiagnosticsAt < 200) {
      return;
    }
    this.lastDiagnosticsAt = now;
    const info = this.renderer.info;
    window.__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.elapsed,
      score: 0,
      targetScore: 0,
      complete: this.complete,
      player: {
        position: { x: 0, y: 0, z: 0 },
        speed: 0,
      },
      renderer: {
        calls: info.render.calls,
        triangles: info.render.triangles,
        geometries: info.memory.geometries,
        textures: info.memory.textures,
      },
      canvas: {
        clientWidth: this.canvas.clientWidth,
        clientHeight: this.canvas.clientHeight,
        width: this.canvas.width,
        height: this.canvas.height,
        dpr: Math.min(window.devicePixelRatio || 1, 2),
      },
      moves: this.moves,
      turn: this.turn,
      winner: this.winner,
      camera: {
        position: {
          x: this.camera.position.x,
          y: this.camera.position.y,
          z: this.camera.position.z,
        },
        distance: this.camera.position.distanceTo(this.controls.target),
      },
      pieces: this.boardView.getDebugCounts(),
    };
  }
}
