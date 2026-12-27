import './style.css';
import { SoundEngine } from './audio.ts';
import { GAME_CONFIG } from './config.ts';
import { HudController } from './hud.ts';
import { createFrameLifecycle } from './lifecycle.ts';
import { ArenaRenderer } from './scene.ts';
import {
  createNeutralInput,
  createSimState,
  startGame,
  stepSim,
  togglePause,
  type SimInput,
} from './sim.ts';

declare global {
  interface Window {
    OWA?: {
      score?: (value: number, meta?: { unit?: string; board?: string }) => void;
    };
    __GAME_DEBUG__?: Readonly<{
      mode: string;
      score: number;
      highScore: number;
      wave: number;
      hp: number;
      maxHp: number;
      kills: number;
      combo: number;
      playerX: number;
      playerZ: number;
      aimAngle: number;
      dashReady: boolean;
      dashActive: boolean;
      overdriveActive: boolean;
      enemiesAlive: number;
      projectilesActive: number;
      pickupsActive: number;
      shotsFired: number;
      hitsLanded: number;
      dashesUsed: number;
      owaScoresReported: number;
      muted: boolean;
      renderer: string;
    }>;
  }
}

const HIGH_SCORE_STORAGE_KEY = 'vectorpulse.highscore';

function readHighScore(): number {
  try {
    const raw = window.localStorage.getItem(HIGH_SCORE_STORAGE_KEY);
    const n = raw ? Number(raw) : 0;
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

function saveHighScore(score: number): void {
  try {
    window.localStorage.setItem(HIGH_SCORE_STORAGE_KEY, String(Math.floor(score)));
  } catch {
    // Ignore storage errors in sandboxed iframes
  }
}

function bootstrap(): void {
  const root = document.getElementById('app');
  if (!root) throw new Error('#app root container missing');

  document.title = `${GAME_CONFIG.name} - 3D Arena Shooter`;

  const sim = createSimState(GAME_CONFIG, {
    seed: (Date.now() ^ 0x9e3779b9) >>> 0,
    highScore: readHighScore(),
  });
  const renderer = new ArenaRenderer(root, GAME_CONFIG);
  const sound = new SoundEngine();

  let owaScoresReported = 0;
  let lastReportedScore = 0;
  let nextScoreMilestone = 400;

  const reportOwaScore = (score: number): void => {
    if (score <= 0) return;
    if (score > readHighScore()) {
      saveHighScore(score);
    }
    if (score === lastReportedScore) return;
    lastReportedScore = score;
    owaScoresReported += 1;
    try {
      window.OWA?.score?.(score, { unit: 'pts', board: 'high-score' });
    } catch {
      // Optional OpenWeb Arcade bridge
    }
  };

  const launchPlay = (): void => {
    sound.unlock();
    lastReportedScore = 0;
    nextScoreMilestone = 400;
    startGame(sim);
    // The next step clears the events, so show the first wave's message now
    hud.handleEvents(sim.events);
  };

  const hud = new HudController(root, GAME_CONFIG, {
    onStart: () => {
      if (sim.mode === 'title') launchPlay();
    },
    onRestart: launchPlay,
    onTogglePause: () => {
      sound.unlock();
      togglePause(sim);
    },
    onToggleMute: () => {
      const muted = sound.toggleMute();
      hud.setMutedState(muted);
      if (!muted) sound.unlock();
    },
  });
  hud.setMutedState(sound.isMuted());

  // Input tracking
  const keys = new Set<string>();
  let mouseDown = false;
  let pointerAimActive = false;
  let pointerWorldX = 0;
  let pointerWorldZ = -6;
  let queuedDash = false;
  let lastPointerClientX = 0;
  let lastPointerClientY = 0;
  let hasPointerClient = false;

  const BLOCKED_KEYS = new Set([
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Space',
    ' ',
  ]);

  const onKeyDown = (e: KeyboardEvent): void => {
    if (BLOCKED_KEYS.has(e.code) || BLOCKED_KEYS.has(e.key)) {
      e.preventDefault();
    }

    const code = e.code;
    keys.add(code);

    if (e.repeat) return;

    if (code === 'KeyM') {
      const muted = sound.toggleMute();
      hud.setMutedState(muted);
      if (!muted) sound.unlock();
      return;
    }

    if (sim.mode === 'title') {
      if (code === 'Enter' || code === 'Space') {
        launchPlay();
      }
      return;
    }

    if (sim.mode === 'gameover') {
      if (code === 'Enter' || code === 'Space' || code === 'KeyR') {
        launchPlay();
      }
      return;
    }

    if (code === 'KeyP' || code === 'Escape') {
      togglePause(sim);
      return;
    }

    if (code === 'KeyR') {
      launchPlay();
      return;
    }

    if (code === 'ShiftLeft' || code === 'ShiftRight') {
      sound.unlock();
      queuedDash = true;
    }

    if (code === 'Space') {
      sound.unlock();
      if (!mouseDown) {
        // Space fire falls back to automatic nearest-enemy targeting when pointer hasn't aimed
        pointerAimActive = false;
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent): void => {
    keys.delete(e.code);
  };

  const onBlur = (): void => {
    keys.clear();
    mouseDown = false;
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    lastPointerClientX = e.clientX;
    lastPointerClientY = e.clientY;
    hasPointerClient = true;
    pointerAimActive = true;
    const hit = renderer.screenToArenaPlane(e.clientX, e.clientY);
    if (hit) {
      pointerWorldX = hit.x;
      pointerWorldZ = hit.z;
    }
  };

  const onPointerDown = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    sound.unlock();
    if (sim.mode === 'title') {
      launchPlay();
      return;
    }
    if (sim.mode !== 'playing') return;

    if (e.button === 2) {
      queuedDash = true;
      return;
    }

    if (e.button === 0) {
      lastPointerClientX = e.clientX;
      lastPointerClientY = e.clientY;
      hasPointerClient = true;
      pointerAimActive = true;
      const hit = renderer.screenToArenaPlane(e.clientX, e.clientY);
      if (hit) {
        pointerWorldX = hit.x;
        pointerWorldZ = hit.z;
      }
      mouseDown = true;
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (e.button === 0) mouseDown = false;
  };

  const onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  const onResize = (): void => {
    renderer.resize(root.clientWidth || window.innerWidth, root.clientHeight || window.innerHeight);
  };

  window.addEventListener('keydown', onKeyDown);
  window.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);
  renderer.canvas.addEventListener('pointermove', onPointerMove);
  renderer.canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointerup', onPointerUp);
  renderer.canvas.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('resize', onResize);

  // Expose read-only debug snapshot for automated verification
  Object.defineProperty(window, '__GAME_DEBUG__', {
    configurable: true,
    enumerable: true,
    get() {
      return Object.freeze({
        mode: sim.mode,
        score: sim.score,
        highScore: sim.highScore,
        wave: sim.wave,
        hp: sim.player.hp,
        maxHp: sim.player.maxHp,
        kills: sim.kills,
        combo: sim.combo,
        playerX: Number(sim.player.x.toFixed(3)),
        playerZ: Number(sim.player.z.toFixed(3)),
        aimAngle: Number(sim.player.aimAngle.toFixed(3)),
        dashReady: sim.player.dashCooldown <= 0,
        dashActive: sim.player.dashTimer > 0,
        overdriveActive: sim.player.overdriveTimer > 0,
        enemiesAlive: sim.enemies.length,
        projectilesActive: sim.projectiles.length,
        pickupsActive: sim.pickups.length,
        shotsFired: sim.shotsFired,
        hitsLanded: sim.hitsLanded,
        dashesUsed: sim.dashesUsed,
        owaScoresReported,
        muted: sound.isMuted(),
        renderer: renderer.getRendererName(),
      });
    },
  });

  const input: SimInput = createNeutralInput();

  const frame = (dt: number): void => {
    // Keep pointer world coordinates fresh as camera smoothly follows player
    if (pointerAimActive && hasPointerClient && sim.mode === 'playing') {
      const hit = renderer.screenToArenaPlane(lastPointerClientX, lastPointerClientY);
      if (hit) {
        pointerWorldX = hit.x;
        pointerWorldZ = hit.z;
      }
    }

    let moveX = 0;
    let moveZ = 0;
    if (keys.has('KeyA') || keys.has('ArrowLeft')) moveX -= 1;
    if (keys.has('KeyD') || keys.has('ArrowRight')) moveX += 1;
    if (keys.has('KeyW') || keys.has('ArrowUp')) moveZ -= 1;
    if (keys.has('KeyS') || keys.has('ArrowDown')) moveZ += 1;

    if (hud.touchState.active) {
      moveX += hud.touchState.moveX;
      moveZ += hud.touchState.moveZ;
    }

    const keyboardFire = keys.has('Space');
    const touchFire = hud.touchState.fire;

    input.moveX = moveX;
    input.moveZ = moveZ;
    input.fire = mouseDown || keyboardFire || touchFire;
    input.dash = queuedDash || hud.touchState.dashTriggered;
    input.hasPointerAim = pointerAimActive && !touchFire && (mouseDown || !keyboardFire);
    input.aimWorldX = pointerWorldX;
    input.aimWorldZ = pointerWorldZ;
    input.autoAimFallback = true;

    queuedDash = false;
    hud.touchState.dashTriggered = false;

    stepSim(sim, input, dt);

    // Report scores on wave clear, game over, and early milestone so arcade boards register quickly
    for (const ev of sim.events) {
      if (ev.type === 'waveClear' || ev.type === 'gameOver') {
        reportOwaScore(ev.score);
      }
    }
    if (sim.mode === 'playing' && sim.score >= nextScoreMilestone) {
      reportOwaScore(sim.score);
      nextScoreMilestone += 600;
    }

    sound.handleEvents(sim.events);
    renderer.render(sim, dt);
    hud.update(sim, dt);
  };

  const lifecycle = createFrameLifecycle({
    canvas: renderer.canvas,
    onFrame: frame,
    onPause: () => {
      keys.clear();
      mouseDown = false;
      hud.releaseTouchInputs();
    },
    onDispose: () => {
      keys.clear();
      mouseDown = false;
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('resize', onResize);
      renderer.canvas.removeEventListener('pointermove', onPointerMove);
      renderer.canvas.removeEventListener('pointerdown', onPointerDown);
      renderer.canvas.removeEventListener('contextmenu', onContextMenu);
      hud.dispose();
      sound.dispose();
      renderer.dispose();
    },
  });

  // Render first live 3D frame immediately when visible before waiting for rAF
  if (!document.hidden) {
    renderer.render(sim, 0.016);
    hud.update(sim, 0.016);
  }
  lifecycle.start();
}

bootstrap();
