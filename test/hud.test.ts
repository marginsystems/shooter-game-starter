import assert from 'node:assert/strict';
import test from 'node:test';
import { COMBAT, DEFAULT_CONFIG } from '../src/config.ts';
import { HudController } from '../src/hud.ts';
import { createSimState, startGame } from '../src/sim.ts';

type Listener = (event: any) => void;

class MockClassList {
  private readonly tokens = new Set<string>();
  mutationCount = 0;

  constructor(initial: string[] = []) {
    for (const token of initial) {
      if (token) this.tokens.add(token);
    }
  }

  add(...names: string[]): void {
    for (const name of names) {
      this.mutationCount += 1;
      this.tokens.add(name);
    }
  }

  remove(...names: string[]): void {
    for (const name of names) {
      this.mutationCount += 1;
      this.tokens.delete(name);
    }
  }

  toggle(name: string, force?: boolean): boolean {
    this.mutationCount += 1;
    const next = force === undefined ? !this.tokens.has(name) : Boolean(force);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    return next;
  }

  contains(name: string): boolean {
    return this.tokens.has(name);
  }
}

class MockStyle {
  private _width = '';
  private _transform = '';
  private _opacity = '';
  widthWrites = 0;
  readonly properties = new Map<string, string>();

  get width(): string {
    return this._width;
  }

  set width(value: string) {
    this.widthWrites += 1;
    this._width = value;
  }

  get transform(): string {
    return this._transform;
  }

  set transform(value: string) {
    this._transform = value;
  }

  get opacity(): string {
    return this._opacity;
  }

  set opacity(value: string) {
    this._opacity = value;
  }

  setProperty(name: string, value: string): void {
    this.properties.set(name, value);
  }
}

class MockElement {
  readonly tagName: string;
  readonly style = new MockStyle();
  readonly classList: MockClassList;
  readonly dataset: Record<string, string> = {};
  readonly children: MockElement[] = [];
  readonly listeners = new Map<string, Set<Listener>>();

  private _textContent = '';
  textWrites = 0;
  private _innerHTML = '';
  private readonly roles = new Map<string, MockElement>();
  private readonly classMatches = new Map<string, MockElement[]>();

  constructor(tagName = 'div', classes: string[] = []) {
    this.tagName = tagName.toUpperCase();
    this.classList = new MockClassList(classes);
  }

  get className(): string {
    return '';
  }

  set className(value: string) {
    for (const cls of value.split(/\s+/).filter(Boolean)) {
      this.classList.add(cls);
    }
  }

  get textContent(): string {
    return this._textContent;
  }

  set textContent(value: string) {
    this.textWrites += 1;
    this._textContent = value;
  }

  get innerHTML(): string {
    return this._innerHTML;
  }

  set innerHTML(markup: string) {
    this._innerHTML = markup;
    this.roles.clear();
    this.classMatches.clear();

    const registerClass = (cls: string, el: MockElement) => {
      let arr = this.classMatches.get(cls);
      if (!arr) {
        arr = [];
        this.classMatches.set(cls, arr);
      }
      arr.push(el);
    };

    // Parse opening tags to materialize queried classes and data-role nodes
    const tagRe = /<([a-zA-Z0-9-]+)([^>]*)>/g;
    let match: RegExpExecArray | null;
    while ((match = tagRe.exec(markup)) !== null) {
      const tag = match[1];
      const attrs = match[2];
      const classMatch = attrs.match(/class="([^"]+)"/);
      const roleMatch = attrs.match(/data-role="([^"]+)"/);
      if (!classMatch && !roleMatch) continue;
      const classes = classMatch ? classMatch[1].split(/\s+/).filter(Boolean) : [];
      const el = new MockElement(tag, classes);
      for (const cls of classes) {
        registerClass(cls, el);
      }
      if (roleMatch) {
        el.dataset.role = roleMatch[1];
        this.roles.set(roleMatch[1], el);
      }
    }
  }

  appendChild(child: MockElement): MockElement {
    this.children.push(child);
    return child;
  }

  querySelector(selector: string): MockElement | null {
    const roleMatch = selector.match(/^\[data-role="([^"]+)"\]$/);
    if (roleMatch) {
      return this.roles.get(roleMatch[1]) ?? null;
    }
    if (selector.startsWith('.')) {
      return this.classMatches.get(selector.slice(1))?.[0] ?? null;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    if (selector.startsWith('.')) {
      return [...(this.classMatches.get(selector.slice(1)) ?? [])];
    }
    return [];
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    const ev = {
      preventDefault() {},
      stopPropagation() {},
      ...event,
    };
    for (const listener of Array.from(set)) {
      listener(ev);
    }
  }

  setPointerCapture(): void {}

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 124, height: 124 };
  }
}

function installMockDom() {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;

  const windowListeners = new Map<string, Set<Listener>>();
  const mockWindow = {
    addEventListener(type: string, listener: Listener) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: Listener) {
      windowListeners.get(type)?.delete(listener);
    },
    listenerCount(type: string): number {
      return windowListeners.get(type)?.size ?? 0;
    },
  };

  const mockDocument = {
    documentElement: new MockElement('html'),
    createElement(tag: string) {
      return new MockElement(tag);
    },
  };

  (globalThis as Record<string, unknown>).window = mockWindow;
  (globalThis as Record<string, unknown>).document = mockDocument;

  const container = new MockElement('div');
  const restore = () => {
    if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
    else (globalThis as Record<string, unknown>).window = prevWindow;

    if (prevDocument === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = prevDocument;
  };

  return { container, mockWindow, restore };
}

test('HudController dirty-checks DOM writes and skips toLocaleString on unchanged frames', () => {
  const { container, mockWindow, restore } = installMockDom();
  const origToLocaleString = Number.prototype.toLocaleString;
  let toLocaleStringCalls = 0;

  Number.prototype.toLocaleString = function patchedToLocaleString(
    this: number,
    ...args: Parameters<number['toLocaleString']>
  ): string {
    toLocaleStringCalls += 1;
    return origToLocaleString.apply(this, args);
  };

  try {
    const hud = new HudController(container as unknown as HTMLElement, DEFAULT_CONFIG, {
      onStart: () => {},
      onRestart: () => {},
      onTogglePause: () => {},
      onToggleMute: () => {},
    });

    const layer = container.children[0];
    const gameoverOverlay = container.children[3];

    const hudTop = layer.querySelector('.hud-top')!;
    const hpSegs = layer.querySelectorAll('.hp-seg');
    const dashFill = layer.querySelector('[data-role="dash-fill"]')!;
    const dashTag = layer.querySelector('[data-role="dash-tag"]')!;
    const overdriveFill = layer.querySelector('[data-role="overdrive-fill"]')!;
    const wavePill = layer.querySelector('[data-role="wave-pill"]')!;
    const scoreValue = layer.querySelector('[data-role="score-val"]')!;
    const comboBadge = layer.querySelector('[data-role="combo-badge"]')!;

    const goScore = gameoverOverlay.querySelector('[data-role="go-score"]')!;
    const goBest = gameoverOverlay.querySelector('[data-role="go-best"]')!;
    const goWave = gameoverOverlay.querySelector('[data-role="go-wave"]')!;
    const goKills = gameoverOverlay.querySelector('[data-role="go-kills"]')!;

    const state = createSimState(DEFAULT_CONFIG, { seed: 42, highScore: 2500 });
    startGame(state);
    state.events = [];
    state.wave = 3;
    state.score = 1250;
    state.highScore = 2500;
    state.kills = 14;
    state.combo = 4;
    state.player.hp = 4;
    state.player.dashCooldown = 0;
    state.player.overdriveTimer = COMBAT.overdriveDuration * 0.5;

    // First update synchronizes all active HUD elements once
    hud.update(state, 0.016);

    assert.equal(dashFill.style.width, '100%');
    assert.equal(dashFill.style.widthWrites, 1);
    assert.equal(dashTag.textContent, 'RDY');
    assert.equal(dashTag.textWrites, 1);
    assert.equal(overdriveFill.style.width, '50%');
    assert.equal(overdriveFill.style.widthWrites, 1);
    assert.equal(wavePill.textContent, 'WAVE 03');
    assert.equal(wavePill.textWrites, 1);
    assert.equal(scoreValue.textContent, '1,250');
    assert.equal(scoreValue.textWrites, 1);
    assert.equal(comboBadge.textContent, 'x4 COMBO');
    assert.equal(comboBadge.textWrites, 1);
    assert.equal(toLocaleStringCalls, 1);

    const hudTopMutationsAfterFirst = hudTop.classList.mutationCount;
    const hpSeg0MutationsAfterFirst = hpSegs[0].classList.mutationCount;

    // Repeat 10 unchanged frames -> zero additional DOM writes or locale formatting calls
    for (let i = 0; i < 10; i += 1) {
      hud.update(state, 0.016);
    }

    assert.equal(dashFill.style.widthWrites, 1);
    assert.equal(dashTag.textWrites, 1);
    assert.equal(overdriveFill.style.widthWrites, 1);
    assert.equal(wavePill.textWrites, 1);
    assert.equal(scoreValue.textWrites, 1);
    assert.equal(comboBadge.textWrites, 1);
    assert.equal(toLocaleStringCalls, 1);
    assert.equal(hudTop.classList.mutationCount, hudTopMutationsAfterFirst);
    assert.equal(hpSegs[0].classList.mutationCount, hpSeg0MutationsAfterFirst);

    // Changing only score & wave updates only those fields (other gauges stay untouched)
    state.score = 1500;
    state.wave = 4;
    hud.update(state, 0.016);
    hud.update(state, 0.016);

    assert.equal(scoreValue.textContent, '1,500');
    assert.equal(scoreValue.textWrites, 2);
    assert.equal(wavePill.textContent, 'WAVE 04');
    assert.equal(wavePill.textWrites, 2);
    assert.equal(toLocaleStringCalls, 2);
    assert.equal(dashFill.style.widthWrites, 1);
    assert.equal(dashTag.textWrites, 1);
    assert.equal(overdriveFill.style.widthWrites, 1);
    assert.equal(comboBadge.textWrites, 1);

    // Sub-threshold cooldown jitter that rounds to the same 0.1s label skips dashTag writes
    state.player.dashCooldown = 0.84;
    hud.update(state, 0.016);
    assert.equal(dashTag.textContent, '0.8s');
    assert.equal(dashTag.textWrites, 2);

    state.player.dashCooldown = 0.81;
    hud.update(state, 0.016);
    assert.equal(dashTag.textContent, '0.8s');
    assert.equal(dashTag.textWrites, 2, 'Same formatted dashTag string must not rewrite textContent');

    // Transition to gameover writes gameover stat texts once across repeated frames
    state.mode = 'gameover';
    hud.update(state, 0.016);
    const localeCallsOnGameover = toLocaleStringCalls;
    for (let i = 0; i < 8; i += 1) {
      hud.update(state, 0.016);
    }

    assert.equal(goScore.textContent, '1,500');
    assert.equal(goScore.textWrites, 1);
    assert.equal(goBest.textContent, '2,500');
    assert.equal(goBest.textWrites, 1);
    assert.equal(goWave.textContent, '4');
    assert.equal(goWave.textWrites, 1);
    assert.equal(goKills.textContent, '14');
    assert.equal(goKills.textWrites, 1);
    assert.equal(
      toLocaleStringCalls,
      localeCallsOnGameover,
      'Repeated gameover frames must not invoke toLocaleString'
    );

    // Touch controls held during play are cleanly released on pause and re-shown on resume
    state.mode = 'playing';
    hud.update(state, 0.016);
    const touchControls = layer.querySelector('[data-role="touch-controls"]')!;
    const touchFire = layer.querySelector('[data-role="touch-fire"]')!;
    touchFire.dispatch('pointerdown');
    assert.equal(hud.touchState.fire, true);
    assert.equal(touchControls.classList.contains('active'), true);

    state.mode = 'paused';
    hud.update(state, 0.016);
    assert.equal(hud.touchState.fire, false);
    assert.equal(touchControls.classList.contains('active'), false);

    state.mode = 'playing';
    hud.update(state, 0.016);
    assert.equal(touchControls.classList.contains('active'), true);

    hud.dispose();
    assert.equal(mockWindow.listenerCount('touchstart'), 0);
  } finally {
    Number.prototype.toLocaleString = origToLocaleString;
    restore();
  }
});
