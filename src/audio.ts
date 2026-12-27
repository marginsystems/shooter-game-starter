import type { SimEvent } from './sim.ts';

const STORAGE_KEY = 'rainline.audio';

interface StoredAudioPrefs {
  volume: number;
  muted: boolean;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private muted: boolean;
  private volume: number;
  private disposed = false;

  constructor() {
    const prefs = this.readStoredPrefs();
    const queryMuted = this.readQueryMuted();
    this.volume = prefs.volume;
    this.muted = queryMuted || prefs.muted;
  }

  private readQueryMuted(): boolean {
    if (typeof window === 'undefined') return false;
    try {
      const params = new URLSearchParams(window.location.search);
      const val = params.get('mute');
      return val === '1' || val === 'true';
    } catch {
      return false;
    }
  }

  private readStoredPrefs(): StoredAudioPrefs {
    if (typeof window === 'undefined') return { volume: 0.75, muted: false };
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return { volume: 0.75, muted: false };
      const parsed = JSON.parse(raw) as Partial<StoredAudioPrefs>;
      const volume =
        typeof parsed.volume === 'number' && Number.isFinite(parsed.volume)
          ? Math.max(0, Math.min(1, parsed.volume))
          : 0.75;
      return { volume, muted: Boolean(parsed.muted) };
    } catch {
      return { volume: 0.75, muted: false };
    }
  }

  private persistPrefs(): void {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ volume: this.volume, muted: this.muted })
      );
    } catch {
      // Ignore storage quota or sandbox restrictions
    }
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.persistPrefs();
  }

  toggleMute(): boolean {
    this.setMuted(!this.muted);
    return this.muted;
  }

  unlock(): void {
    if (this.disposed || this.muted || typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return;
      this.ctx = new AudioCtor();
      this.noiseBuffer = this.buildNoiseBuffer(this.ctx);
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
  }

  private buildNoiseBuffer(ctx: AudioContext): AudioBuffer {
    const length = Math.floor(ctx.sampleRate * 0.45);
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i += 1) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  private readyCtx(): AudioContext | null {
    if (this.muted || !this.ctx || this.ctx.state !== 'running') return null;
    return this.ctx;
  }

  private playTone(
    type: OscillatorType,
    startFreq: number,
    endFreq: number,
    duration: number,
    gainPeak: number,
    delay = 0
  ): void {
    const ctx = this.readyCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(24, endFreq), now + duration);

    const amp = gainPeak * this.volume;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(amp, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.015);
  }

  private playNoise(duration: number, filterFreq: number, gainPeak: number): void {
    const ctx = this.readyCtx();
    if (!ctx || !this.noiseBuffer) return;
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuffer;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(filterFreq, now);
    filter.Q.value = 1.4;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(gainPeak * this.volume, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  handleEvents(events: readonly SimEvent[]): void {
    if (this.disposed || this.muted || events.length === 0) return;
    for (const ev of events) {
      switch (ev.type) {
        case 'shot': {
          const jitter = 0.94 + Math.random() * 0.12;
          if (ev.overdrive) {
            this.playTone('sawtooth', 980 * jitter, 260, 0.085, 0.11);
            this.playTone('triangle', 1420 * jitter, 420, 0.07, 0.08);
          } else {
            this.playTone('sawtooth', 780 * jitter, 210, 0.075, 0.09);
            this.playTone('triangle', 1120 * jitter, 340, 0.06, 0.06);
          }
          break;
        }
        case 'enemyShot':
          this.playTone('square', ev.kind === 'splitter' ? 280 : 420, 145, 0.12, 0.07);
          break;
        case 'hit':
          this.playTone('triangle', 1200, 620, 0.045, 0.065);
          break;
        case 'kill': {
          const isHeavy = ev.kind === 'splitter';
          this.playTone('sawtooth', isHeavy ? 180 : 260, 42, isHeavy ? 0.28 : 0.18, isHeavy ? 0.22 : 0.15);
          this.playNoise(isHeavy ? 0.28 : 0.16, isHeavy ? 520 : 980, isHeavy ? 0.18 : 0.12);
          break;
        }
        case 'dash':
          this.playTone('sine', 240, 740, 0.14, 0.13);
          this.playNoise(0.11, 1800, 0.09);
          break;
        case 'playerHit':
          this.playTone('sawtooth', 220, 68, 0.24, 0.22);
          this.playNoise(0.2, 420, 0.16);
          break;
        case 'pickup':
          if (ev.kind === 'health') {
            this.playTone('triangle', 523, 659, 0.1, 0.14, 0);
            this.playTone('triangle', 659, 880, 0.14, 0.14, 0.08);
          } else {
            this.playTone('sawtooth', 440, 880, 0.1, 0.12, 0);
            this.playTone('triangle', 660, 1320, 0.16, 0.14, 0.07);
          }
          break;
        case 'waveClear':
          this.playTone('triangle', 392, 523, 0.16, 0.13, 0);
          this.playTone('triangle', 523, 659, 0.18, 0.13, 0.1);
          this.playTone('triangle', 659, 784, 0.24, 0.14, 0.2);
          break;
        case 'gameOver':
          this.playTone('sawtooth', 320, 80, 0.45, 0.18, 0);
          this.playTone('triangle', 220, 52, 0.55, 0.16, 0.12);
          break;
        default:
          break;
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const ctx = this.ctx;
    this.ctx = null;
    this.noiseBuffer = null;
    if (ctx && ctx.state !== 'closed') {
      try {
        void ctx.close().catch(() => {});
      } catch {
        // Ignore AudioContext close errors during teardown
      }
    }
  }
}
