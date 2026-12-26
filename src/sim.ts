import { ARENA, COMBAT, type GameConfig, normalizeConfig } from './config.ts';
import { buildWavePlan, ENEMY_SPECS, type EnemyKind, type SpawnOrder } from './waves.ts';

export type SimMode = 'title' | 'playing' | 'paused' | 'gameover';
export type PickupKind = 'health' | 'overdrive';

export interface PlayerState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  aimAngle: number;
  aimX: number;
  aimZ: number;
  hp: number;
  maxHp: number;
  fireCooldown: number;
  barrelSide: 1 | -1;
  dashTimer: number;
  dashCooldown: number;
  dashDirX: number;
  dashDirZ: number;
  invulnTimer: number;
  overdriveTimer: number;
  hitFlash: number;
  recoil: number;
  thrustPhase: number;
}

export interface EnemyEntity {
  id: number;
  kind: EnemyKind;
  x: number;
  z: number;
  vx: number;
  vz: number;
  angle: number;
  hp: number;
  maxHp: number;
  radius: number;
  speed: number;
  score: number;
  fireCooldown: number;
  chargeRatio: number;
  strafeDir: 1 | -1;
  hitFlash: number;
  spawnProgress: number;
  isSplitChild: boolean;
  isElite: boolean;
}

export interface ProjectileEntity {
  id: number;
  owner: 'player' | 'enemy';
  x: number;
  z: number;
  vx: number;
  vz: number;
  angle: number;
  radius: number;
  damage: number;
  life: number;
  overdrive: boolean;
}

export interface PickupEntity {
  id: number;
  kind: PickupKind;
  x: number;
  z: number;
  life: number;
  bobPhase: number;
}

export interface PendingWarp {
  kind: EnemyKind;
  portalIndex: number;
  remaining: number;
}

export interface PortalState {
  index: number;
  telegraph: number;
  pulse: number;
}

export type SimEvent =
  | { type: 'shot'; x: number; z: number; angle: number; overdrive: boolean }
  | { type: 'enemyShot'; x: number; z: number; angle: number; kind: EnemyKind }
  | { type: 'hit'; x: number; z: number; color: string; isEnemy: boolean }
  | {
      type: 'kill';
      x: number;
      z: number;
      kind: EnemyKind;
      scoreGain: number;
      combo: number;
      isSplitChild: boolean;
    }
  | { type: 'split'; x: number; z: number }
  | { type: 'dash'; x: number; z: number; dirX: number; dirZ: number }
  | { type: 'playerHit'; x: number; z: number; remainingHp: number }
  | { type: 'pickup'; x: number; z: number; kind: PickupKind; bonusPoints: number }
  | { type: 'wallImpact'; x: number; z: number; isPlayerBolt: boolean }
  | { type: 'waveStart'; wave: number }
  | { type: 'waveClear'; wave: number; bonus: number; score: number }
  | { type: 'gameOver'; score: number; wave: number };

export interface SimInput {
  moveX: number;
  moveZ: number;
  fire: boolean;
  dash: boolean;
  aimWorldX: number;
  aimWorldZ: number;
  hasPointerAim: boolean;
  autoAimFallback: boolean;
}

export interface SimState {
  config: GameConfig;
  mode: SimMode;
  elapsed: number;
  wave: number;
  waveElapsed: number;
  waveBannerTimer: number;
  waveClearTimer: number;
  score: number;
  highScore: number;
  kills: number;
  combo: number;
  comboTimer: number;
  maxCombo: number;
  shotsFired: number;
  hitsLanded: number;
  dashesUsed: number;
  nextEntityId: number;
  rngState: number;
  player: PlayerState;
  enemies: EnemyEntity[];
  projectiles: ProjectileEntity[];
  pickups: PickupEntity[];
  spawnQueue: SpawnOrder[];
  pendingWarps: PendingWarp[];
  portals: PortalState[];
  events: SimEvent[];
}

export function createNeutralInput(): SimInput {
  return {
    moveX: 0,
    moveZ: 0,
    fire: false,
    dash: false,
    aimWorldX: 0,
    aimWorldZ: -6,
    hasPointerAim: false,
    autoAimFallback: true,
  };
}

function nextRandom(state: SimState): number {
  state.rngState = (Math.imul(state.rngState, 1664525) + 1013904223) >>> 0;
  return state.rngState / 4294967296;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function resolveArenaCollision(x: number, z: number, radius: number): { x: number; z: number; hit: boolean } {
  let nx = x;
  let nz = z;
  let hit = false;

  const minX = -ARENA.halfWidth + radius;
  const maxX = ARENA.halfWidth - radius;
  const minZ = -ARENA.halfDepth + radius;
  const maxZ = ARENA.halfDepth - radius;

  if (nx < minX) {
    nx = minX;
    hit = true;
  } else if (nx > maxX) {
    nx = maxX;
    hit = true;
  }

  if (nz < minZ) {
    nz = minZ;
    hit = true;
  } else if (nz > maxZ) {
    nz = maxZ;
    hit = true;
  }

  for (const pillar of ARENA.pillars) {
    const closestX = clamp(nx, pillar.x - pillar.halfW, pillar.x + pillar.halfW);
    const closestZ = clamp(nz, pillar.z - pillar.halfD, pillar.z + pillar.halfD);
    const dx = nx - closestX;
    const dz = nz - closestZ;
    const distSq = dx * dx + dz * dz;

    if (distSq < radius * radius) {
      hit = true;
      if (distSq > 1e-8) {
        const dist = Math.sqrt(distSq);
        const push = radius - dist;
        nx += (dx / dist) * push;
        nz += (dz / dist) * push;
      } else {
        const overlapX = pillar.halfW - Math.abs(nx - pillar.x);
        const overlapZ = pillar.halfD - Math.abs(nz - pillar.z);
        if (overlapX < overlapZ) {
          nx = nx < pillar.x ? pillar.x - pillar.halfW - radius : pillar.x + pillar.halfW + radius;
        } else {
          nz = nz < pillar.z ? pillar.z - pillar.halfD - radius : pillar.z + pillar.halfD + radius;
        }
      }
    }
  }

  nx = clamp(nx, minX, maxX);
  nz = clamp(nz, minZ, maxZ);
  return { x: nx, z: nz, hit };
}

export function pointHitsObstacle(x: number, z: number, radius: number): boolean {
  if (
    x - radius < -ARENA.halfWidth ||
    x + radius > ARENA.halfWidth ||
    z - radius < -ARENA.halfDepth ||
    z + radius > ARENA.halfDepth
  ) {
    return true;
  }
  for (const pillar of ARENA.pillars) {
    const closestX = clamp(x, pillar.x - pillar.halfW, pillar.x + pillar.halfW);
    const closestZ = clamp(z, pillar.z - pillar.halfD, pillar.z + pillar.halfD);
    const dx = x - closestX;
    const dz = z - closestZ;
    if (dx * dx + dz * dz < radius * radius) {
      return true;
    }
  }
  return false;
}

function createFreshPlayer(): PlayerState {
  return {
    x: 0,
    z: 1.2,
    vx: 0,
    vz: 0,
    aimAngle: -Math.PI / 2,
    aimX: 0,
    aimZ: -5.5,
    hp: COMBAT.playerMaxHp,
    maxHp: COMBAT.playerMaxHp,
    fireCooldown: 0,
    barrelSide: 1,
    dashTimer: 0,
    dashCooldown: 0,
    dashDirX: 0,
    dashDirZ: -1,
    invulnTimer: 0,
    overdriveTimer: 0,
    hitFlash: 0,
    recoil: 0,
    thrustPhase: 0,
  };
}

function createPortals(): PortalState[] {
  return ARENA.portals.map((p) => ({ index: p.index, telegraph: 0, pulse: p.index * 0.7 }));
}

function populateTitleShowcase(state: SimState): void {
  state.enemies = [];
  state.projectiles = [];
  state.pickups = [];

  const showcaseDefs: Array<{ kind: EnemyKind; x: number; z: number; angle: number }> = [
    { kind: 'chaser', x: -10.8, z: -7.2, angle: 0.7 },
    { kind: 'chaser', x: 11.2, z: -6.8, angle: 2.3 },
    { kind: 'strafer', x: -12.0, z: 6.4, angle: -0.4 },
    { kind: 'splitter', x: 11.4, z: 6.2, angle: -2.5 },
  ];

  for (const def of showcaseDefs) {
    const spec = ENEMY_SPECS[def.kind];
    state.enemies.push({
      id: state.nextEntityId++,
      kind: def.kind,
      x: def.x,
      z: def.z,
      vx: 0,
      vz: 0,
      angle: def.angle,
      hp: spec.hp,
      maxHp: spec.hp,
      radius: spec.radius,
      speed: spec.speed,
      score: spec.score,
      fireCooldown: spec.fireCooldown,
      chargeRatio: 0,
      strafeDir: 1,
      hitFlash: 0,
      spawnProgress: 1,
      isSplitChild: false,
      isElite: spec.isElite,
    });
  }

  state.pickups.push(
    { id: state.nextEntityId++, kind: 'overdrive', x: 0, z: -6.8, life: 99, bobPhase: 0 },
    { id: state.nextEntityId++, kind: 'health', x: -3.2, z: 6.6, life: 99, bobPhase: 2.1 }
  );
}

export function createSimState(
  config?: Partial<GameConfig>,
  options?: { seed?: number; highScore?: number }
): SimState {
  const normalized = normalizeConfig(config);
  const state: SimState = {
    config: normalized,
    mode: 'title',
    elapsed: 0,
    wave: 1,
    waveElapsed: 0,
    waveBannerTimer: 0,
    waveClearTimer: 0,
    score: 0,
    highScore: options?.highScore ?? 0,
    kills: 0,
    combo: 0,
    comboTimer: 0,
    maxCombo: 0,
    shotsFired: 0,
    hitsLanded: 0,
    dashesUsed: 0,
    nextEntityId: 1,
    rngState: (options?.seed ?? 0x5f3759df) >>> 0,
    player: createFreshPlayer(),
    enemies: [],
    projectiles: [],
    pickups: [],
    spawnQueue: [],
    pendingWarps: [],
    portals: createPortals(),
    events: [],
  };

  populateTitleShowcase(state);
  return state;
}

export function startGame(state: SimState): void {
  state.mode = 'playing';
  state.elapsed = 0;
  state.wave = 1;
  state.waveElapsed = 0;
  state.waveBannerTimer = 2.0;
  state.waveClearTimer = 0;
  state.score = 0;
  state.kills = 0;
  state.combo = 0;
  state.comboTimer = 0;
  state.maxCombo = 0;
  state.shotsFired = 0;
  state.hitsLanded = 0;
  state.dashesUsed = 0;
  state.player = createFreshPlayer();
  state.enemies = [];
  state.projectiles = [];
  state.pickups = [];
  state.pendingWarps = [];
  state.portals = createPortals();
  state.events = [];
  beginWave(state, 1);
}

export function togglePause(state: SimState): void {
  if (state.mode === 'playing') {
    state.mode = 'paused';
  } else if (state.mode === 'paused') {
    state.mode = 'playing';
  }
}

export function beginWave(state: SimState, waveNumber: number): void {
  state.wave = waveNumber;
  state.waveElapsed = 0;
  state.waveBannerTimer = 2.0;
  state.waveClearTimer = 0;
  state.spawnQueue = buildWavePlan(waveNumber, state.config.enemyScale);
  state.pendingWarps = [];
  state.events.push({ type: 'waveStart', wave: waveNumber });
}

export function spawnEnemy(
  state: SimState,
  kind: EnemyKind,
  x: number,
  z: number,
  options?: { isSplitChild?: boolean }
): EnemyEntity {
  const spec = ENEMY_SPECS[kind];
  const isSplitChild = options?.isSplitChild ?? false;
  const speedBoost = 1 + Math.min(0.45, (state.wave - 1) * 0.05) + (state.config.enemyScale - 1) * 0.14;
  const radius = isSplitChild ? spec.radius * 0.78 : spec.radius;
  const resolved = resolveArenaCollision(x, z, radius);
  const hp = isSplitChild ? 1 : spec.hp;

  const entity: EnemyEntity = {
    id: state.nextEntityId++,
    kind,
    x: resolved.x,
    z: resolved.z,
    vx: 0,
    vz: 0,
    angle: Math.atan2(state.player.z - resolved.z, state.player.x - resolved.x),
    hp,
    maxHp: hp,
    radius,
    speed: (isSplitChild ? spec.speed * 1.15 : spec.speed) * Math.max(0.75, speedBoost),
    score: isSplitChild ? Math.round(spec.score * 0.65) : spec.score,
    fireCooldown: spec.fireCooldown > 0 ? spec.fireCooldown * (0.55 + nextRandom(state) * 0.5) : 0,
    chargeRatio: 0,
    strafeDir: nextRandom(state) > 0.5 ? 1 : -1,
    hitFlash: 0,
    spawnProgress: isSplitChild ? 0.55 : 0.05,
    isSplitChild,
    isElite: spec.isElite && !isSplitChild,
  };

  state.enemies.push(entity);
  return entity;
}

function findNearestEnemy(state: SimState, fromX: number, fromZ: number): EnemyEntity | null {
  let nearest: EnemyEntity | null = null;
  let bestDistSq = Infinity;
  for (const enemy of state.enemies) {
    const dx = enemy.x - fromX;
    const dz = enemy.z - fromZ;
    const dSq = dx * dx + dz * dz;
    if (dSq < bestDistSq) {
      bestDistSq = dSq;
      nearest = enemy;
    }
  }
  return nearest;
}

function firePlayerWeapon(state: SimState): void {
  const p = state.player;
  const isOverdrive = p.overdriveTimer > 0;
  const effectiveRate = state.config.fireRate * (isOverdrive ? COMBAT.overdriveFireMultiplier : 1);
  p.fireCooldown = 1 / effectiveRate;
  p.recoil = 1;
  p.barrelSide = p.barrelSide === 1 ? -1 : 1;

  const spreadAngles = isOverdrive ? [-0.125, 0, 0.125] : [0];
  const cosA = Math.cos(p.aimAngle);
  const sinA = Math.sin(p.aimAngle);
  const perpX = -sinA * p.barrelSide * (isOverdrive ? 0 : 0.24);
  const perpZ = cosA * p.barrelSide * (isOverdrive ? 0 : 0.24);

  const muzzleX = p.x + cosA * 0.92 + perpX;
  const muzzleZ = p.z + sinA * 0.92 + perpZ;

  for (const offset of spreadAngles) {
    const angle = p.aimAngle + offset;
    state.projectiles.push({
      id: state.nextEntityId++,
      owner: 'player',
      x: muzzleX,
      z: muzzleZ,
      vx: Math.cos(angle) * COMBAT.playerBoltSpeed,
      vz: Math.sin(angle) * COMBAT.playerBoltSpeed,
      angle,
      radius: COMBAT.playerBoltRadius,
      damage: COMBAT.playerBoltDamage,
      life: COMBAT.playerBoltLifetime,
      overdrive: isOverdrive,
    });
  }

  state.shotsFired += 1;
  state.events.push({
    type: 'shot',
    x: muzzleX,
    z: muzzleZ,
    angle: p.aimAngle,
    overdrive: isOverdrive,
  });
}

function triggerDash(state: SimState, input: SimInput): void {
  const p = state.player;
  let dx = input.moveX;
  let dz = input.moveZ;
  const len = Math.hypot(dx, dz);
  if (len > 0.05) {
    dx /= len;
    dz /= len;
  } else {
    dx = Math.cos(p.aimAngle);
    dz = Math.sin(p.aimAngle);
  }

  p.dashDirX = dx;
  p.dashDirZ = dz;
  p.dashTimer = COMBAT.dashDuration;
  p.dashCooldown = COMBAT.dashCooldown;
  state.dashesUsed += 1;

  state.events.push({
    type: 'dash',
    x: p.x,
    z: p.z,
    dirX: dx,
    dirZ: dz,
  });
}

function damagePlayer(state: SimState, amount: number): void {
  const p = state.player;
  if (p.dashTimer > 0 || p.invulnTimer > 0 || state.mode !== 'playing') {
    return;
  }

  p.hp = Math.max(0, p.hp - amount);
  p.invulnTimer = COMBAT.hitInvulnDuration;
  p.hitFlash = 1;
  state.combo = 0;
  state.comboTimer = 0;

  state.events.push({
    type: 'playerHit',
    x: p.x,
    z: p.z,
    remainingHp: p.hp,
  });

  if (p.hp <= 0) {
    state.mode = 'gameover';
    if (state.score > state.highScore) {
      state.highScore = state.score;
    }
    state.events.push({
      type: 'gameOver',
      score: state.score,
      wave: state.wave,
    });
  }
}

function maybeDropPickup(state: SimState, enemy: EnemyEntity): void {
  if (state.pickups.length >= 4) return;
  let shouldDrop = false;

  if (enemy.isElite) {
    shouldDrop = true;
  } else if (enemy.kind === 'strafer' && nextRandom(state) < 0.34) {
    shouldDrop = true;
  } else if (state.kills > 0 && state.kills % 6 === 0) {
    shouldDrop = true;
  }

  if (!shouldDrop) return;

  const preferHealth = state.player.hp < state.player.maxHp && (state.player.hp <= 3 || nextRandom(state) < 0.55);
  const kind: PickupKind = preferHealth ? 'health' : 'overdrive';
  const clamped = resolveArenaCollision(enemy.x, enemy.z, COMBAT.pickupRadius);

  state.pickups.push({
    id: state.nextEntityId++,
    kind,
    x: clamped.x,
    z: clamped.z,
    life: COMBAT.pickupLifetime,
    bobPhase: nextRandom(state) * Math.PI * 2,
  });
}

function handleEnemyKilled(state: SimState, enemy: EnemyEntity): void {
  state.kills += 1;
  state.combo = Math.min(COMBAT.maxCombo, state.combo + 1);
  state.comboTimer = COMBAT.comboWindow;
  if (state.combo > state.maxCombo) {
    state.maxCombo = state.combo;
  }

  const multiplier = 1 + (state.combo - 1) * 0.25;
  const scoreGain = Math.round(enemy.score * multiplier);
  state.score += scoreGain;
  if (state.score > state.highScore) {
    state.highScore = state.score;
  }

  state.events.push({
    type: 'kill',
    x: enemy.x,
    z: enemy.z,
    kind: enemy.kind,
    scoreGain,
    combo: state.combo,
    isSplitChild: enemy.isSplitChild,
  });

  if (enemy.kind === 'splitter' && !enemy.isSplitChild) {
    const perpAngle = enemy.angle + Math.PI / 2;
    const offX = Math.cos(perpAngle) * 1.15;
    const offZ = Math.sin(perpAngle) * 1.15;
    spawnEnemy(state, 'chaser', enemy.x + offX, enemy.z + offZ, { isSplitChild: true });
    spawnEnemy(state, 'chaser', enemy.x - offX, enemy.z - offZ, { isSplitChild: true });
    state.events.push({ type: 'split', x: enemy.x, z: enemy.z });
  }

  maybeDropPickup(state, enemy);
}

function stepTitlePreview(state: SimState, dt: number): void {
  state.elapsed += dt;
  const p = state.player;
  p.thrustPhase += dt * 7;
  p.x = Math.sin(state.elapsed * 0.65) * 2.2;
  p.z = 1.2 + Math.cos(state.elapsed * 0.85) * 1.2;
  p.vx = Math.cos(state.elapsed * 0.65) * 1.4;
  p.vz = -Math.sin(state.elapsed * 0.85) * 1.0;
  p.aimAngle = state.elapsed * 0.55 - Math.PI / 2;
  p.aimX = p.x + Math.cos(p.aimAngle) * 5.8;
  p.aimZ = p.z + Math.sin(p.aimAngle) * 5.8;

  for (let i = 0; i < state.enemies.length; i += 1) {
    const e = state.enemies[i];
    const orbitAngle = state.elapsed * (0.34 + i * 0.06) + i * (Math.PI / 2);
    const rx = i % 2 === 0 ? 11.4 : 12.6;
    const rz = i % 2 === 0 ? 7.2 : 7.8;
    const tx = Math.cos(orbitAngle) * rx;
    const tz = Math.sin(orbitAngle) * rz;
    e.vx = (tx - e.x) * 2;
    e.vz = (tz - e.z) * 2;
    e.x = tx;
    e.z = tz;
    e.angle = Math.atan2(p.z - e.z, p.x - e.x);
  }

  for (const portal of state.portals) {
    portal.pulse += dt * 2.4;
    portal.telegraph = 0.25 + 0.2 * Math.sin(portal.pulse);
  }

  for (const pickup of state.pickups) {
    pickup.bobPhase += dt * 3.2;
  }
}

const MAX_BOLT_STEP = 1 / 60;

function stepProjectiles(state: SimState, dt: number): void {
  const p = state.player;
  for (let i = state.projectiles.length - 1; i >= 0; i -= 1) {
    const proj = state.projectiles[i];
    proj.life -= dt;
    proj.x += proj.vx * dt;
    proj.z += proj.vz * dt;

    if (proj.life <= 0) {
      state.projectiles.splice(i, 1);
      continue;
    }

    if (pointHitsObstacle(proj.x, proj.z, proj.radius)) {
      state.events.push({
        type: 'wallImpact',
        x: proj.x,
        z: proj.z,
        isPlayerBolt: proj.owner === 'player',
      });
      state.projectiles.splice(i, 1);
      continue;
    }

    if (proj.owner === 'player') {
      let consumed = false;
      for (let j = state.enemies.length - 1; j >= 0; j -= 1) {
        const enemy = state.enemies[j];
        const hitR = enemy.radius + proj.radius;
        const edx = proj.x - enemy.x;
        const edz = proj.z - enemy.z;
        if (edx * edx + edz * edz <= hitR * hitR) {
          enemy.hp -= proj.damage;
          enemy.hitFlash = 1;
          state.hitsLanded += 1;
          state.events.push({
            type: 'hit',
            x: proj.x,
            z: proj.z,
            color: proj.overdrive ? '#facc15' : state.config.accentColor,
            isEnemy: true,
          });
          if (enemy.hp <= 0) {
            state.enemies.splice(j, 1);
            handleEnemyKilled(state, enemy);
          }
          consumed = true;
          break;
        }
      }
      if (consumed) {
        state.projectiles.splice(i, 1);
      }
    } else {
      const hitR = COMBAT.playerRadius * 0.86 + proj.radius;
      const pdx = proj.x - p.x;
      const pdz = proj.z - p.z;
      if (pdx * pdx + pdz * pdz <= hitR * hitR) {
        if (p.dashTimer <= 0) {
          damagePlayer(state, proj.damage);
          state.projectiles.splice(i, 1);
          if (state.mode !== 'playing') return;
        }
      }
    }
  }
}

export function stepSim(state: SimState, input: SimInput, rawDt: number): void {
  const dt = clamp(rawDt, 0, 0.05);
  state.events = [];

  if (state.mode === 'paused' || state.mode === 'gameover') {
    return;
  }

  if (state.mode === 'title') {
    stepTitlePreview(state, dt);
    return;
  }

  state.elapsed += dt;
  state.waveElapsed += dt;
  if (state.waveBannerTimer > 0) state.waveBannerTimer = Math.max(0, state.waveBannerTimer - dt);

  if (state.comboTimer > 0) {
    state.comboTimer = Math.max(0, state.comboTimer - dt);
    if (state.comboTimer === 0) {
      state.combo = 0;
    }
  }

  // Update portals & spawn queue
  for (const portal of state.portals) {
    portal.pulse += dt * 3.1;
    portal.telegraph = Math.max(0, portal.telegraph - dt * 1.8);
  }

  while (state.spawnQueue.length > 0 && state.spawnQueue[0].delay <= state.waveElapsed) {
    const order = state.spawnQueue.shift()!;
    state.pendingWarps.push({
      kind: order.kind,
      portalIndex: order.portalIndex,
      remaining: COMBAT.portalTelegraphDuration,
    });
    const portal = state.portals[order.portalIndex];
    if (portal) portal.telegraph = 1;
  }

  for (let i = state.pendingWarps.length - 1; i >= 0; i -= 1) {
    const warp = state.pendingWarps[i];
    warp.remaining -= dt;
    const portal = state.portals[warp.portalIndex];
    if (portal) portal.telegraph = Math.max(portal.telegraph, 0.75);
    if (warp.remaining <= 0) {
      const def = ARENA.portals[warp.portalIndex];
      spawnEnemy(state, warp.kind, def.x + def.normalX * 0.9, def.z + def.normalZ * 0.9);
      state.pendingWarps.splice(i, 1);
    }
  }

  // Player timers
  const p = state.player;
  p.fireCooldown = Math.max(0, p.fireCooldown - dt);
  p.dashCooldown = Math.max(0, p.dashCooldown - dt);
  p.invulnTimer = Math.max(0, p.invulnTimer - dt);
  p.overdriveTimer = Math.max(0, p.overdriveTimer - dt);
  p.hitFlash = Math.max(0, p.hitFlash - dt * 4.5);
  p.recoil = Math.max(0, p.recoil - dt * 10);
  p.thrustPhase += dt * 12;

  // Dash trigger
  if (input.dash && p.dashCooldown <= 0 && p.dashTimer <= 0) {
    triggerDash(state, input);
  }

  // Movement
  if (p.dashTimer > 0) {
    p.dashTimer = Math.max(0, p.dashTimer - dt);
    p.vx = p.dashDirX * COMBAT.dashSpeed;
    p.vz = p.dashDirZ * COMBAT.dashSpeed;
  } else {
    let mx = input.moveX;
    let mz = input.moveZ;
    const mLen = Math.hypot(mx, mz);
    if (mLen > 1) {
      mx /= mLen;
      mz /= mLen;
    }
    const targetVx = mx * state.config.playerSpeed;
    const targetVz = mz * state.config.playerSpeed;
    const blend = Math.min(1, dt * 18);
    p.vx += (targetVx - p.vx) * blend;
    p.vz += (targetVz - p.vz) * blend;
  }

  const movedPlayer = resolveArenaCollision(p.x + p.vx * dt, p.z + p.vz * dt, COMBAT.playerRadius);
  p.x = movedPlayer.x;
  p.z = movedPlayer.z;

  // Aim resolution (Pointer aim OR automatic nearest-enemy lock for keyboard/touch)
  if (input.hasPointerAim) {
    p.aimX = clamp(input.aimWorldX, -ARENA.halfWidth, ARENA.halfWidth);
    p.aimZ = clamp(input.aimWorldZ, -ARENA.halfDepth, ARENA.halfDepth);
    const adx = p.aimX - p.x;
    const adz = p.aimZ - p.z;
    if (adx * adx + adz * adz > 0.0025) {
      p.aimAngle = Math.atan2(adz, adx);
    }
  } else {
    const nearest = input.autoAimFallback ? findNearestEnemy(state, p.x, p.z) : null;
    if (nearest) {
      p.aimX = nearest.x;
      p.aimZ = nearest.z;
      p.aimAngle = Math.atan2(nearest.z - p.z, nearest.x - p.x);
    } else {
      const mLen = Math.hypot(input.moveX, input.moveZ);
      if (mLen > 0.1) {
        p.aimAngle = Math.atan2(input.moveZ, input.moveX);
      }
      p.aimX = clamp(p.x + Math.cos(p.aimAngle) * 5.2, -ARENA.halfWidth, ARENA.halfWidth);
      p.aimZ = clamp(p.z + Math.sin(p.aimAngle) * 5.2, -ARENA.halfDepth, ARENA.halfDepth);
    }
  }

  // Firing
  if (input.fire && p.fireCooldown <= 0) {
    firePlayerWeapon(state);
  }

  // Update enemies
  for (let i = 0; i < state.enemies.length; i += 1) {
    const enemy = state.enemies[i];
    enemy.hitFlash = Math.max(0, enemy.hitFlash - dt * 5.5);
    enemy.spawnProgress = Math.min(1, enemy.spawnProgress + dt * 4.2);

    const dx = p.x - enemy.x;
    const dz = p.z - enemy.z;
    const dist = Math.hypot(dx, dz) || 0.001;
    const dirX = dx / dist;
    const dirZ = dz / dist;
    enemy.angle = Math.atan2(dz, dx);

    const spec = ENEMY_SPECS[enemy.kind];
    let desiredVx = 0;
    let desiredVz = 0;

    if (enemy.kind === 'chaser') {
      const weave = Math.sin(state.elapsed * 4.4 + enemy.id * 1.7) * 0.34;
      const perpX = -dirZ;
      const perpZ = dirX;
      desiredVx = (dirX + perpX * weave) * enemy.speed;
      desiredVz = (dirZ + perpZ * weave) * enemy.speed;
    } else if (enemy.kind === 'strafer') {
      const tangentX = -dirZ * enemy.strafeDir;
      const tangentZ = dirX * enemy.strafeDir;
      let radialWeight = 0;
      if (dist > spec.preferredRange + 1.1) radialWeight = 0.85;
      else if (dist < spec.preferredRange - 1.6) radialWeight = -0.75;
      const vx = dirX * radialWeight + tangentX * 0.92;
      const vz = dirZ * radialWeight + tangentZ * 0.92;
      const vLen = Math.hypot(vx, vz) || 1;
      desiredVx = (vx / vLen) * enemy.speed;
      desiredVz = (vz / vLen) * enemy.speed;
    } else {
      const tangentX = -dirZ * enemy.strafeDir;
      const tangentZ = dirX * enemy.strafeDir;
      const radialWeight = dist > spec.preferredRange ? 0.9 : 0.25;
      const vx = dirX * radialWeight + tangentX * 0.45;
      const vz = dirZ * radialWeight + tangentZ * 0.45;
      const vLen = Math.hypot(vx, vz) || 1;
      desiredVx = (vx / vLen) * enemy.speed;
      desiredVz = (vz / vLen) * enemy.speed;
    }

    // Soft separation between enemies
    let sepX = 0;
    let sepZ = 0;
    for (let j = 0; j < state.enemies.length; j += 1) {
      if (i === j) continue;
      const other = state.enemies[j];
      const ox = enemy.x - other.x;
      const oz = enemy.z - other.z;
      const minGap = enemy.radius + other.radius + 0.45;
      const oDistSq = ox * ox + oz * oz;
      if (oDistSq > 1e-6 && oDistSq < minGap * minGap) {
        const oDist = Math.sqrt(oDistSq);
        const push = (minGap - oDist) / minGap;
        sepX += (ox / oDist) * push * 5.2;
        sepZ += (oz / oDist) * push * 5.2;
      }
    }

    enemy.vx += (desiredVx + sepX - enemy.vx) * Math.min(1, dt * 8);
    enemy.vz += (desiredVz + sepZ - enemy.vz) * Math.min(1, dt * 8);

    const movedEnemy = resolveArenaCollision(enemy.x + enemy.vx * dt, enemy.z + enemy.vz * dt, enemy.radius);
    enemy.x = movedEnemy.x;
    enemy.z = movedEnemy.z;

    // Ranged firing for Strafers & Splitters
    if (spec.fireCooldown > 0 && enemy.spawnProgress >= 0.9) {
      enemy.fireCooldown -= dt;
      enemy.chargeRatio = enemy.fireCooldown < 0.45 ? clamp(1 - enemy.fireCooldown / 0.45, 0, 1) : 0;
      if (enemy.fireCooldown <= 0) {
        enemy.fireCooldown = spec.fireCooldown * (0.88 + nextRandom(state) * 0.24);
        enemy.chargeRatio = 0;
        const offsets = enemy.kind === 'splitter' ? [-0.32, 0, 0.32] : [0];
        for (const offset of offsets) {
          const shotAngle = enemy.angle + offset;
          state.projectiles.push({
            id: state.nextEntityId++,
            owner: 'enemy',
            x: enemy.x + Math.cos(shotAngle) * (enemy.radius + 0.35),
            z: enemy.z + Math.sin(shotAngle) * (enemy.radius + 0.35),
            vx: Math.cos(shotAngle) * spec.projectileSpeed,
            vz: Math.sin(shotAngle) * spec.projectileSpeed,
            angle: shotAngle,
            radius: enemy.kind === 'splitter' ? 0.38 : 0.34,
            damage: 1,
            life: 2.6,
            overdrive: false,
          });
        }
        state.events.push({
          type: 'enemyShot',
          x: enemy.x,
          z: enemy.z,
          angle: enemy.angle,
          kind: enemy.kind,
        });
      }
    }

    // Enemy contact with player
    const hitDist = enemy.radius + COMBAT.playerRadius * 0.92;
    const pDx = p.x - enemy.x;
    const pDz = p.z - enemy.z;
    if (pDx * pDx + pDz * pDz < hitDist * hitDist && enemy.spawnProgress >= 0.85) {
      damagePlayer(state, 1);
    }
  }

  // The run ends on the killing hit: nothing later in this frame may add score
  if (state.mode !== 'playing') return;

  // Move bolts in short steps, so a slow frame cannot carry one past what it should hit
  const boltSteps = Math.ceil(dt / MAX_BOLT_STEP);
  for (let i = 0; i < boltSteps; i += 1) {
    stepProjectiles(state, dt / boltSteps);
    if (state.mode !== 'playing') return;
  }

  // Update pickups
  for (let i = state.pickups.length - 1; i >= 0; i -= 1) {
    const pickup = state.pickups[i];
    pickup.life -= dt;
    pickup.bobPhase += dt * 3.8;
    if (pickup.life <= 0) {
      state.pickups.splice(i, 1);
      continue;
    }

    const dx = p.x - pickup.x;
    const dz = p.z - pickup.z;
    const dist = Math.hypot(dx, dz);

    if (dist < COMBAT.pickupMagnetRange && dist > 0.001) {
      const pull = (1 - dist / COMBAT.pickupMagnetRange) * 14 * dt;
      pickup.x += (dx / dist) * pull;
      pickup.z += (dz / dist) * pull;
    }

    if (dist <= COMBAT.playerRadius + COMBAT.pickupRadius) {
      let bonusPoints = 100;
      if (pickup.kind === 'health') {
        if (p.hp < p.maxHp) {
          p.hp += 1;
          bonusPoints = 50;
        } else {
          bonusPoints = 150;
        }
      } else {
        p.overdriveTimer = Math.max(p.overdriveTimer, COMBAT.overdriveDuration);
        bonusPoints = 100;
      }

      state.score += bonusPoints;
      if (state.score > state.highScore) {
        state.highScore = state.score;
      }
      state.events.push({
        type: 'pickup',
        x: pickup.x,
        z: pickup.z,
        kind: pickup.kind,
        bonusPoints,
      });
      state.pickups.splice(i, 1);
    }
  }

  // Wave progression
  if (
    state.mode === 'playing' &&
    state.spawnQueue.length === 0 &&
    state.pendingWarps.length === 0 &&
    state.enemies.length === 0
  ) {
    if (state.waveClearTimer <= 0) {
      const bonus = state.wave * 250;
      state.score += bonus;
      if (state.score > state.highScore) {
        state.highScore = state.score;
      }
      state.waveClearTimer = COMBAT.waveClearDelay;
      state.events.push({
        type: 'waveClear',
        wave: state.wave,
        bonus,
        score: state.score,
      });
    } else {
      state.waveClearTimer -= dt;
      if (state.waveClearTimer <= 0) {
        beginWave(state, state.wave + 1);
      }
    }
  }
}
