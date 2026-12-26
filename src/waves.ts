import { ARENA } from './config.ts';

export type EnemyKind = 'chaser' | 'strafer' | 'splitter';

export interface EnemySpec {
  kind: EnemyKind;
  hp: number;
  speed: number;
  radius: number;
  score: number;
  fireCooldown: number;
  projectileSpeed: number;
  preferredRange: number;
  isElite: boolean;
}

export interface SpawnOrder {
  kind: EnemyKind;
  portalIndex: number;
  delay: number;
}

export const ENEMY_SPECS: Record<EnemyKind, EnemySpec> = {
  chaser: {
    kind: 'chaser',
    hp: 2,
    speed: 6.5,
    radius: 0.68,
    score: 100,
    fireCooldown: 0,
    projectileSpeed: 0,
    preferredRange: 0,
    isElite: false,
  },
  strafer: {
    kind: 'strafer',
    hp: 4,
    speed: 4.6,
    radius: 0.84,
    score: 180,
    fireCooldown: 2.1,
    projectileSpeed: 12.2,
    preferredRange: 8.4,
    isElite: false,
  },
  splitter: {
    kind: 'splitter',
    hp: 9,
    speed: 3.25,
    radius: 1.22,
    score: 340,
    fireCooldown: 2.8,
    projectileSpeed: 10.2,
    preferredRange: 7.4,
    isElite: true,
  },
};

export function buildWavePlan(wave: number, enemyScale: number): SpawnOrder[] {
  const safeWave = Math.max(1, Math.floor(wave));
  const scale = Math.max(0.5, Math.min(2.5, enemyScale));
  const portalCount = ARENA.portals.length;

  let chasers = 0;
  let strafers = 0;
  let splitters = 0;

  if (safeWave === 1) {
    chasers = Math.max(3, Math.round(5 * scale));
    strafers = Math.max(1, Math.round(1 * scale));
    splitters = 0;
  } else if (safeWave === 2) {
    chasers = Math.max(3, Math.round(5 * scale));
    strafers = Math.max(2, Math.round(3 * scale));
    splitters = Math.max(1, Math.round(1 * scale));
  } else {
    chasers = Math.max(4, Math.round((4 + safeWave * 1.4) * scale));
    strafers = Math.max(2, Math.round((1.5 + safeWave * 0.9) * scale));
    splitters = Math.max(1, Math.round((0.4 + safeWave * 0.55) * scale));
  }

  const kinds: EnemyKind[] = [];
  const maxGroups = Math.max(chasers, strafers, splitters);
  for (let i = 0; i < maxGroups; i += 1) {
    if (i < chasers) kinds.push('chaser');
    if (i < strafers) kinds.push('strafer');
    if (i < splitters && (i > 0 || safeWave >= 2)) kinds.push('splitter');
  }

  const orders: SpawnOrder[] = [];
  const baseCadence = Math.max(0.38, 0.95 - (safeWave - 1) * 0.08);
  let cursorTime = safeWave === 1 ? 0.1 : 0.3;

  for (let i = 0; i < kinds.length; i += 1) {
    const portalIndex = (i * 3 + safeWave * 2) % portalCount;
    orders.push({
      kind: kinds[i],
      portalIndex,
      delay: Number(cursorTime.toFixed(3)),
    });
    const burstStep = i < 2 ? 0.28 : baseCadence;
    cursorTime += burstStep;
  }

  return orders;
}
