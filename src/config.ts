import rawConfig from '../game.json';

export interface GameConfig {
  name: string;
  tagline: string;
  accentColor: string;
  playerSpeed: number;
  fireRate: number;
  enemyScale: number;
}

export interface ArenaPillar {
  id: string;
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  height: number;
}

export interface SpawnPortal {
  index: number;
  x: number;
  z: number;
  normalX: number;
  normalZ: number;
}

export const DEFAULT_CONFIG: GameConfig = {
  name: 'Vector Pulse',
  tagline: 'Cyber-synth 3D arena shooter starter',
  accentColor: '#22d3ee',
  playerSpeed: 11.5,
  fireRate: 7.5,
  enemyScale: 1.0,
};

function clampNumber(value: unknown, fallback: number, min: number, max: number): number {
  const isNumeric = typeof value === 'number' || (typeof value === 'string' && value.trim() !== '');
  const n = isNumeric ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeHex(value: unknown, fallback: string): string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : fallback;
}

export function normalizeConfig(partial?: Partial<GameConfig>): GameConfig {
  const src = partial ?? {};
  return {
    name: typeof src.name === 'string' && src.name.trim() ? src.name.trim() : DEFAULT_CONFIG.name,
    tagline:
      typeof src.tagline === 'string' && src.tagline.trim() ? src.tagline.trim() : DEFAULT_CONFIG.tagline,
    accentColor: sanitizeHex(src.accentColor, DEFAULT_CONFIG.accentColor),
    playerSpeed: clampNumber(src.playerSpeed, DEFAULT_CONFIG.playerSpeed, 4, 24),
    fireRate: clampNumber(src.fireRate, DEFAULT_CONFIG.fireRate, 1.5, 20),
    enemyScale: clampNumber(src.enemyScale, DEFAULT_CONFIG.enemyScale, 0.5, 2.5),
  };
}

export const GAME_CONFIG: GameConfig = normalizeConfig(rawConfig as Partial<GameConfig>);

export const ARENA = {
  halfWidth: 18,
  halfDepth: 12.5,
  wallHeight: 2.1,
  wallThickness: 1.0,
  pillars: [
    { id: 'nw', x: -7.4, z: -4.8, halfW: 1.35, halfD: 1.35, height: 2.8 },
    { id: 'ne', x: 7.4, z: -4.8, halfW: 1.35, halfD: 1.35, height: 2.8 },
    { id: 'sw', x: -7.4, z: 4.8, halfW: 1.35, halfD: 1.35, height: 2.8 },
    { id: 'se', x: 7.4, z: 4.8, halfW: 1.35, halfD: 1.35, height: 2.8 },
  ] as readonly ArenaPillar[],
  portals: [
    { index: 0, x: -8.6, z: -12.1, normalX: 0, normalZ: 1 },
    { index: 1, x: 8.6, z: -12.1, normalX: 0, normalZ: 1 },
    { index: 2, x: -8.6, z: 12.1, normalX: 0, normalZ: -1 },
    { index: 3, x: 8.6, z: 12.1, normalX: 0, normalZ: -1 },
    { index: 4, x: -17.6, z: -4.6, normalX: 1, normalZ: 0 },
    { index: 5, x: -17.6, z: 4.6, normalX: 1, normalZ: 0 },
    { index: 6, x: 17.6, z: -4.6, normalX: -1, normalZ: 0 },
    { index: 7, x: 17.6, z: 4.6, normalX: -1, normalZ: 0 },
  ] as readonly SpawnPortal[],
} as const;

export const COMBAT = {
  playerRadius: 0.74,
  playerMaxHp: 5,
  playerBoltSpeed: 32,
  playerBoltRadius: 0.28,
  playerBoltDamage: 1,
  playerBoltLifetime: 1.35,
  dashSpeed: 30,
  dashDuration: 0.17,
  dashCooldown: 1.25,
  hitInvulnDuration: 0.85,
  overdriveDuration: 6.5,
  overdriveFireMultiplier: 1.75,
  comboWindow: 3.8,
  maxCombo: 8,
  pickupLifetime: 11.5,
  pickupRadius: 0.72,
  pickupMagnetRange: 3.8,
  portalTelegraphDuration: 0.55,
  waveClearDelay: 1.35,
} as const;
