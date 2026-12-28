import { COMBAT, type GameConfig } from './config.ts';
import type { SimEvent, SimState } from './sim.ts';

export interface HudCallbacks {
  onStart: () => void;
  onRestart: () => void;
  onTogglePause: () => void;
  onToggleMute: () => void;
}

export interface TouchInputState {
  moveX: number;
  moveZ: number;
  fire: boolean;
  dashTriggered: boolean;
  active: boolean;
}

function hexToRgbTriplet(hex: string): string {
  const clean = hex.replace('#', '');
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  if ([r, g, b].some((n) => Number.isNaN(n))) return '34, 211, 238';
  return `${r}, ${g}, ${b}`;
}

export class HudController {
  readonly touchState: TouchInputState = {
    moveX: 0,
    moveZ: 0,
    fire: false,
    dashTriggered: false,
    active: false,
  };

  private readonly hudTop: HTMLElement;
  private readonly hpSegs: HTMLElement[];
  private readonly dashFill: HTMLElement;
  private readonly dashTag: HTMLElement;
  private readonly overdriveRow: HTMLElement;
  private readonly overdriveFill: HTMLElement;
  private readonly wavePill: HTMLElement;
  private readonly scoreValue: HTMLElement;
  private readonly comboBadge: HTMLElement;
  private readonly pauseBtn: HTMLButtonElement;
  private readonly muteBtn: HTMLButtonElement;
  private readonly toastEl: HTMLElement;

  private readonly titleOverlay: HTMLElement;
  private readonly pauseOverlay: HTMLElement;
  private readonly gameoverOverlay: HTMLElement;
  private readonly goScore: HTMLElement;
  private readonly goBest: HTMLElement;
  private readonly goWave: HTMLElement;
  private readonly goKills: HTMLElement;

  private readonly touchControls: HTMLElement;
  private readonly touchPad: HTMLElement;
  private readonly touchNub: HTMLElement;

  private toastTimer = 0;
  private stickPointerId: number | null = null;
  private touchControlsShowing = false;
  private releaseTouchControls: () => void = () => {};
  private disposeTouchWindowListener: () => void = () => {};

  // Dirty-check caches to eliminate redundant per-frame DOM writes & locale formatting
  private lastMode: SimState['mode'] | null = null;
  private lastHp: number | null = null;
  private lastDashPct: number | null = null;
  private lastDashTag: string | null = null;
  private lastHasOverdrive: boolean | null = null;
  private lastOverdrivePct: number | null = null;
  private lastWave: number | null = null;
  private lastScore: number | null = null;
  private lastScoreText = '';
  private lastShowCombo: boolean | null = null;
  private lastCombo: number | null = null;
  private lastGoScore: number | null = null;
  private lastGoBest: number | null = null;
  private lastGoWave: number | null = null;
  private lastGoKills: number | null = null;

  constructor(container: HTMLElement, config: GameConfig, callbacks: HudCallbacks) {
    document.documentElement.style.setProperty('--accent', config.accentColor);
    document.documentElement.style.setProperty('--accent-rgb', hexToRgbTriplet(config.accentColor));

    const layer = document.createElement('div');
    layer.className = 'hud-layer';

    const hpMarkup = Array.from({ length: COMBAT.playerMaxHp }, () => '<div class="hp-seg filled"></div>').join('');

    layer.innerHTML = `
      <div class="hud-top hidden">
        <div class="hud-cluster">
          <div class="hud-card">
            <div class="hp-row">
              <span class="hud-label">Shield</span>
              <div class="hp-segments">${hpMarkup}</div>
            </div>
            <div class="gauge-row">
              <span class="hud-label">Dash</span>
              <div class="gauge-track"><div class="gauge-fill" data-role="dash-fill"></div></div>
              <span class="gauge-tag" data-role="dash-tag">RDY</span>
            </div>
            <div class="overdrive-row" data-role="overdrive-row">
              <span class="hud-label">Hyper</span>
              <div class="gauge-track"><div class="gauge-fill overdrive" data-role="overdrive-fill"></div></div>
            </div>
          </div>
        </div>

        <div class="wave-pill" data-role="wave-pill">WAVE 01</div>

        <div class="hud-cluster hud-cluster-right">
          <div class="score-bar">
            <div class="hud-card score-block">
              <div class="hud-label">Score</div>
              <div class="score-value" data-role="score-val">0</div>
              <div class="combo-badge" data-role="combo-badge">x2 COMBO</div>
            </div>
            <div class="hud-actions">
              <button type="button" class="icon-btn" data-role="pause-btn" aria-label="Pause (P)" title="Pause (P)">
                <svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor">
                  <rect x="3" y="2.5" width="3.6" height="11" rx="1"></rect>
                  <rect x="9.4" y="2.5" width="3.6" height="11" rx="1"></rect>
                </svg>
              </button>
              <button type="button" class="icon-btn" data-role="mute-btn" aria-label="Mute (M)" title="Mute (M)">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                  <path data-role="sound-wave" d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"></path>
                </svg>
              </button>
            </div>
          </div>
        </div>
      </div>

      <div class="banner-toast" data-role="toast">WAVE 01</div>

      <div class="touch-controls" data-role="touch-controls">
        <div class="touch-pad" data-role="touch-pad">
          <div class="touch-nub" data-role="touch-nub"></div>
        </div>
        <div class="touch-buttons">
          <button type="button" class="touch-btn touch-btn-dash" data-role="touch-dash">Dash</button>
          <button type="button" class="touch-btn touch-btn-fire" data-role="touch-fire">Fire</button>
        </div>
      </div>
    `;

    // Title Overlay
    const titleOverlay = document.createElement('div');
    titleOverlay.className = 'overlay';
    titleOverlay.dataset.role = 'title-overlay';
    titleOverlay.innerHTML = `
      <div class="overlay-card">
        <div class="overlay-kicker">Arena Combat Protocol</div>
        <h1 class="overlay-title">${this.escapeHtml(config.name)}</h1>
        <p class="overlay-subtitle">${this.escapeHtml(config.tagline)}</p>
        <div class="cta-row">
          <button type="button" class="btn-primary" data-role="start-btn">Launch Wave 1</button>
        </div>
        <div class="controls-grid">
          <span><span class="keycap">WASD</span>Move</span>
          <span><span class="keycap">Mouse</span>/ <span class="keycap">Space</span>Fire</span>
          <span><span class="keycap">Shift</span>Dash</span>
          <span><span class="keycap">P</span>Pause</span>
          <span><span class="keycap">R</span>Restart</span>
          <span><span class="keycap">M</span>Mute</span>
        </div>
      </div>
    `;

    // Pause Overlay
    const pauseOverlay = document.createElement('div');
    pauseOverlay.className = 'overlay hidden';
    pauseOverlay.dataset.role = 'pause-overlay';
    pauseOverlay.innerHTML = `
      <div class="overlay-card">
        <div class="overlay-kicker">Simulation Suspended</div>
        <h2 class="overlay-title">Paused</h2>
        <div class="cta-row">
          <button type="button" class="btn-primary" data-role="resume-btn">Resume</button>
          <button type="button" class="btn-secondary" data-role="pause-restart-btn">Restart</button>
        </div>
        <div class="controls-grid">
          <span><span class="keycap">WASD / Arrows</span>Move</span>
          <span><span class="keycap">Click / Space</span>Fire</span>
          <span><span class="keycap">Shift / Right-Click</span>Dash</span>
        </div>
      </div>
    `;

    // Game Over Overlay
    const gameoverOverlay = document.createElement('div');
    gameoverOverlay.className = 'overlay hidden';
    gameoverOverlay.dataset.role = 'gameover-overlay';
    gameoverOverlay.innerHTML = `
      <div class="overlay-card">
        <div class="overlay-kicker">Hull Compromised</div>
        <h2 class="overlay-title">Signal Lost</h2>
        <div class="stats-grid">
          <div class="stat-tile">
            <div class="hud-label">Score</div>
            <div class="stat-val" data-role="go-score">0</div>
          </div>
          <div class="stat-tile">
            <div class="hud-label">Best</div>
            <div class="stat-val" data-role="go-best">0</div>
          </div>
          <div class="stat-tile">
            <div class="hud-label">Wave</div>
            <div class="stat-val" data-role="go-wave">1</div>
          </div>
          <div class="stat-tile">
            <div class="hud-label">Eliminations</div>
            <div class="stat-val" data-role="go-kills">0</div>
          </div>
        </div>
        <div class="cta-row">
          <button type="button" class="btn-primary" data-role="restart-btn">Play Again</button>
        </div>
      </div>
    `;

    container.appendChild(layer);
    container.appendChild(titleOverlay);
    container.appendChild(pauseOverlay);
    container.appendChild(gameoverOverlay);

    this.hudTop = layer.querySelector('.hud-top')!;
    this.hpSegs = Array.from(layer.querySelectorAll('.hp-seg'));
    this.dashFill = layer.querySelector('[data-role="dash-fill"]')!;
    this.dashTag = layer.querySelector('[data-role="dash-tag"]')!;
    this.overdriveRow = layer.querySelector('[data-role="overdrive-row"]')!;
    this.overdriveFill = layer.querySelector('[data-role="overdrive-fill"]')!;
    this.wavePill = layer.querySelector('[data-role="wave-pill"]')!;
    this.scoreValue = layer.querySelector('[data-role="score-val"]')!;
    this.comboBadge = layer.querySelector('[data-role="combo-badge"]')!;
    this.pauseBtn = layer.querySelector('[data-role="pause-btn"]')!;
    this.muteBtn = layer.querySelector('[data-role="mute-btn"]')!;
    this.toastEl = layer.querySelector('[data-role="toast"]')!;

    this.titleOverlay = titleOverlay;
    this.pauseOverlay = pauseOverlay;
    this.gameoverOverlay = gameoverOverlay;
    this.goScore = gameoverOverlay.querySelector('[data-role="go-score"]')!;
    this.goBest = gameoverOverlay.querySelector('[data-role="go-best"]')!;
    this.goWave = gameoverOverlay.querySelector('[data-role="go-wave"]')!;
    this.goKills = gameoverOverlay.querySelector('[data-role="go-kills"]')!;

    this.touchControls = layer.querySelector('[data-role="touch-controls"]')!;
    this.touchPad = layer.querySelector('[data-role="touch-pad"]')!;
    this.touchNub = layer.querySelector('[data-role="touch-nub"]')!;

    // Clicking anywhere on the title overlay or the start button launches Wave 1 immediately
    titleOverlay.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      callbacks.onStart();
    });
    titleOverlay.addEventListener('click', (e) => {
      e.preventDefault();
      callbacks.onStart();
    });

    pauseOverlay.querySelector('[data-role="resume-btn"]')!.addEventListener('click', () => {
      callbacks.onTogglePause();
    });
    pauseOverlay.querySelector('[data-role="pause-restart-btn"]')!.addEventListener('click', () => {
      callbacks.onRestart();
    });

    gameoverOverlay.querySelector('[data-role="restart-btn"]')!.addEventListener('click', () => {
      callbacks.onRestart();
    });

    this.pauseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onTogglePause();
    });
    this.muteBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      callbacks.onToggleMute();
    });

    this.bindTouchControls(layer);
  }

  private escapeHtml(str: string): string {
    return str
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  }

  private bindTouchControls(layer: HTMLElement): void {
    const fireBtn = layer.querySelector('[data-role="touch-fire"]') as HTMLButtonElement;
    const dashBtn = layer.querySelector('[data-role="touch-dash"]') as HTMLButtonElement;

    const activateTouch = (): void => {
      this.touchState.active = true;
      if (!this.touchControlsShowing) {
        this.touchControls.classList.add('active');
        this.touchControlsShowing = true;
      }
    };

    window.addEventListener('touchstart', activateTouch, { passive: true, once: true });
    this.disposeTouchWindowListener = () => {
      window.removeEventListener('touchstart', activateTouch);
    };

    const updateStick = (clientX: number, clientY: number): void => {
      const rect = this.touchPad.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxR = rect.width * 0.38;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR && dist > 0) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      this.touchNub.style.transform = `translate(${dx}px, ${dy}px)`;
      this.touchState.moveX = dx / maxR;
      this.touchState.moveZ = dy / maxR;
    };

    const resetStick = (): void => {
      this.stickPointerId = null;
      this.touchState.moveX = 0;
      this.touchState.moveZ = 0;
      this.touchNub.style.transform = 'translate(0px, 0px)';
    };

    this.touchPad.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateTouch();
      this.stickPointerId = e.pointerId;
      this.touchPad.setPointerCapture(e.pointerId);
      updateStick(e.clientX, e.clientY);
    });

    this.touchPad.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.stickPointerId) return;
      e.preventDefault();
      updateStick(e.clientX, e.clientY);
    });

    this.touchPad.addEventListener('pointerup', (e) => {
      if (e.pointerId === this.stickPointerId) resetStick();
    });
    this.touchPad.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.stickPointerId) resetStick();
    });

    fireBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateTouch();
      this.touchState.fire = true;
      fireBtn.classList.add('pressed');
    });
    const endFire = (): void => {
      this.touchState.fire = false;
      fireBtn.classList.remove('pressed');
    };
    fireBtn.addEventListener('pointerup', endFire);
    fireBtn.addEventListener('pointercancel', endFire);
    fireBtn.addEventListener('pointerleave', endFire);

    let dashPressed = false;
    dashBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      activateTouch();
      this.touchState.dashTriggered = true;
      dashPressed = true;
      dashBtn.classList.add('pressed');
    });
    const endDash = (): void => {
      if (!dashPressed) return;
      dashPressed = false;
      dashBtn.classList.remove('pressed');
    };
    dashBtn.addEventListener('pointerup', endDash);
    dashBtn.addEventListener('pointercancel', endDash);

    this.releaseTouchControls = () => {
      if (this.stickPointerId !== null) resetStick();
      if (this.touchState.fire) endFire();
      endDash();
    };
  }

  setMutedState(muted: boolean): void {
    this.muteBtn.classList.toggle('muted', muted);
    const wave = this.muteBtn.querySelector('[data-role="sound-wave"]') as SVGPathElement | null;
    if (wave) {
      wave.style.opacity = muted ? '0.2' : '1';
    }
  }

  private showToast(text: string, duration = 1.6): void {
    this.toastEl.textContent = text;
    this.toastEl.classList.add('visible');
    this.toastTimer = duration;
  }

  handleEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      if (ev.type === 'waveStart') {
        this.showToast(`WAVE ${String(ev.wave).padStart(2, '0')} ENGAGED`, 1.5);
      } else if (ev.type === 'waveClear') {
        this.showToast(`WAVE ${String(ev.wave).padStart(2, '0')} CLEAR +${ev.bonus}`, 1.4);
      } else if (ev.type === 'pickup') {
        this.showToast(ev.kind === 'health' ? 'SHIELD REPAIRED' : 'HYPER OVERDRIVE!', 1.15);
      }
    }
  }

  update(state: SimState, dt: number): void {
    this.handleEvents(state.events);

    if (this.toastTimer > 0) {
      this.toastTimer = Math.max(0, this.toastTimer - dt);
      if (this.toastTimer === 0) {
        this.toastEl.classList.remove('visible');
      }
    }

    if (state.mode !== this.lastMode) {
      this.lastMode = state.mode;
      const showHud = state.mode === 'playing' || state.mode === 'paused';
      this.hudTop.classList.toggle('hidden', !showHud);
      this.touchControls.classList.toggle('playable', state.mode === 'playing');
      this.titleOverlay.classList.toggle('hidden', state.mode !== 'title');
      this.pauseOverlay.classList.toggle('hidden', state.mode !== 'paused');
      this.gameoverOverlay.classList.toggle('hidden', state.mode !== 'gameover');
    }
    if (state.mode !== 'playing') {
      // Hidden buttons may never get their pointerup, so let go of them here
      this.releaseTouchControls();
      if (this.touchControlsShowing) {
        this.touchControls.classList.remove('active');
        this.touchControlsShowing = false;
      }
    } else if (this.touchState.active && !this.touchControlsShowing) {
      this.touchControls.classList.add('active');
      this.touchControlsShowing = true;
    }

    const p = state.player;
    if (p.hp !== this.lastHp) {
      this.lastHp = p.hp;
      const lowHp = p.hp <= 2;
      for (let i = 0; i < this.hpSegs.length; i += 1) {
        const seg = this.hpSegs[i];
        seg.classList.toggle('filled', i < p.hp);
        seg.classList.toggle('low', lowHp);
      }
    }

    const dashPct =
      p.dashCooldown <= 0 ? 100 : Math.round((1 - p.dashCooldown / COMBAT.dashCooldown) * 100);
    if (dashPct !== this.lastDashPct) {
      this.lastDashPct = dashPct;
      this.dashFill.style.width = `${dashPct}%`;
    }
    const dashTagText = p.dashCooldown <= 0 ? 'RDY' : `${p.dashCooldown.toFixed(1)}s`;
    if (dashTagText !== this.lastDashTag) {
      this.lastDashTag = dashTagText;
      this.dashTag.textContent = dashTagText;
    }

    const hasOverdrive = p.overdriveTimer > 0;
    if (hasOverdrive !== this.lastHasOverdrive) {
      this.lastHasOverdrive = hasOverdrive;
      this.overdriveRow.classList.toggle('active', hasOverdrive);
    }
    if (hasOverdrive) {
      const odPct = Math.round((p.overdriveTimer / COMBAT.overdriveDuration) * 100);
      if (odPct !== this.lastOverdrivePct) {
        this.lastOverdrivePct = odPct;
        this.overdriveFill.style.width = `${odPct}%`;
      }
    }

    if (state.wave !== this.lastWave) {
      this.lastWave = state.wave;
      this.wavePill.textContent = `WAVE ${String(state.wave).padStart(2, '0')}`;
    }
    if (state.score !== this.lastScore) {
      this.lastScore = state.score;
      this.lastScoreText = state.score.toLocaleString('en-US');
      this.scoreValue.textContent = this.lastScoreText;
    }

    const showCombo = state.combo >= 2;
    if (showCombo !== this.lastShowCombo) {
      this.lastShowCombo = showCombo;
      this.comboBadge.classList.toggle('active', showCombo);
    }
    if (showCombo && state.combo !== this.lastCombo) {
      this.lastCombo = state.combo;
      this.comboBadge.textContent = `x${state.combo} COMBO`;
    }

    if (state.mode === 'gameover') {
      if (state.score !== this.lastGoScore) {
        this.lastGoScore = state.score;
        this.goScore.textContent = this.lastScoreText;
      }
      if (state.highScore !== this.lastGoBest) {
        this.lastGoBest = state.highScore;
        this.goBest.textContent =
          state.highScore === state.score
            ? this.lastScoreText
            : state.highScore.toLocaleString('en-US');
      }
      if (state.wave !== this.lastGoWave) {
        this.lastGoWave = state.wave;
        this.goWave.textContent = String(state.wave);
      }
      if (state.kills !== this.lastGoKills) {
        this.lastGoKills = state.kills;
        this.goKills.textContent = String(state.kills);
      }
    }
  }

  releaseTouchInputs(): void {
    this.releaseTouchControls();
  }

  dispose(): void {
    this.releaseTouchControls();
    this.disposeTouchWindowListener();
    this.disposeTouchWindowListener = () => {};
  }
}
