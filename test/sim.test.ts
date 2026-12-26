import assert from 'node:assert/strict';
import test from 'node:test';
import { ARENA, COMBAT, DEFAULT_CONFIG, normalizeConfig } from '../src/config.ts';
import {
  createNeutralInput,
  createSimState,
  resolveArenaCollision,
  spawnEnemy,
  startGame,
  stepSim,
} from '../src/sim.ts';
import { buildWavePlan } from '../src/waves.ts';

function advance(
  state: ReturnType<typeof createSimState>,
  input: ReturnType<typeof createNeutralInput>,
  seconds: number,
  step = 1 / 60
) {
  const steps = Math.ceil(seconds / step);
  const allEvents = [];
  for (let i = 0; i < steps; i += 1) {
    stepSim(state, input, step);
    allEvents.push(...state.events);
  }
  return allEvents;
}

test('movement stays inside arena walls and collides smoothly with cover pillars', () => {
  const state = createSimState(undefined, { seed: 42 });
  startGame(state);
  state.spawnQueue = [];
  state.enemies = [];

  const input = createNeutralInput();
  input.moveX = 1;
  advance(state, input, 3.0);

  const maxAllowedX = ARENA.halfWidth - COMBAT.playerRadius;
  assert.ok(state.player.x <= maxAllowedX + 1e-4, `Expected player X <= ${maxAllowedX}, got ${state.player.x}`);
  assert.ok(state.player.x > maxAllowedX - 0.5, 'Expected player to reach east wall');

  // Direct collision push-out from inside NW pillar
  const pillar = ARENA.pillars[0];
  const resolved = resolveArenaCollision(pillar.x + 0.1, pillar.z - 0.1, COMBAT.playerRadius);
  const dx = Math.max(0, Math.abs(resolved.x - pillar.x) - pillar.halfW);
  const dz = Math.max(0, Math.abs(resolved.z - pillar.z) - pillar.halfD);
  const distToBox = Math.hypot(dx, dz);
  assert.equal(resolved.hit, true);
  assert.ok(distToBox >= COMBAT.playerRadius - 1e-4, `Expected push outside pillar, dist=${distToBox}`);
});

test('firing obeys fireRate cooldown and overdrive fires triple spread bolts faster', () => {
  const state = createSimState({ fireRate: 5 }, { seed: 101 });
  startGame(state);
  state.spawnQueue = [];
  state.enemies = [];

  const input = createNeutralInput();
  input.fire = true;
  input.hasPointerAim = true;
  input.aimWorldX = 10;
  input.aimWorldZ = state.player.z;

  stepSim(state, input, 0.016);
  assert.equal(state.shotsFired, 1);
  assert.equal(state.projectiles.length, 1);

  // Immediately next frame should be blocked by cooldown (0.2s)
  stepSim(state, input, 0.05);
  assert.equal(state.shotsFired, 1);

  // After cooldown elapses, second shot fires
  advance(state, input, 0.18, 0.02);
  assert.equal(state.shotsFired, 2);

  // Enable Overdrive -> fires 3 spread bolts per shot
  state.projectiles = [];
  state.player.fireCooldown = 0;
  state.player.overdriveTimer = 5.0;
  stepSim(state, input, 0.016);
  assert.equal(state.projectiles.length, 3);
  assert.ok(state.projectiles.every((p) => p.overdrive));
});

test('projectiles hit and eliminate enemies, build combo multiplier, and split Heavy Splitters', () => {
  const state = createSimState({ fireRate: 12 }, { seed: 7 });
  startGame(state);
  state.spawnQueue = [];
  state.enemies = [];
  state.player.x = 0;
  state.player.z = 0;

  // Spawn two chasers to verify kills + combo scaling
  const e1 = spawnEnemy(state, 'chaser', 4.0, 0);
  const e2 = spawnEnemy(state, 'chaser', 6.5, 0);
  e1.spawnProgress = 1;
  e2.spawnProgress = 1;

  const input = createNeutralInput();
  input.fire = true;
  input.hasPointerAim = false;
  input.autoAimFallback = true;

  const events = advance(state, input, 1.4, 1 / 60);
  const killEvents = events.filter((e) => e.type === 'kill');
  assert.equal(killEvents.length, 2, 'Expected both chasers to be eliminated via auto-aim');
  assert.equal(state.kills, 2);
  assert.equal(state.combo, 2);
  // First kill = 100 * 1.0 = 100, second kill = 100 * 1.25 = 125
  assert.ok(state.score >= 225, `Expected combo-scaled score >= 225, got ${state.score}`);

  // Verify Splitter splits into 2 mini-chasers when destroyed
  state.enemies = [];
  state.projectiles = [];
  const splitter = spawnEnemy(state, 'splitter', 5.0, 0);
  splitter.spawnProgress = 1;
  splitter.hp = 1;

  state.player.fireCooldown = 0;
  const splitEvents = advance(state, input, 0.4, 1 / 60);
  assert.ok(splitEvents.some((e) => e.type === 'split'), 'Expected Splitter death to emit split event');
  assert.ok(
    state.enemies.some((e) => e.isSplitChild) || splitEvents.filter((e) => e.type === 'kill').length > 1,
    'Expected Splitter to spawn mini-chaser children'
  );
});

test('dash bursts speed and grants invulnerability against enemy contact and plasma orbs', () => {
  const state = createSimState(undefined, { seed: 99 });
  startGame(state);
  state.spawnQueue = [];
  state.enemies = [];
  state.player.x = 0;
  state.player.z = 0;

  // Place an enemy and enemy projectile directly overlapping player while dashing
  const chaser = spawnEnemy(state, 'chaser', 0.4, 0);
  chaser.spawnProgress = 1;
  state.projectiles.push({
    id: state.nextEntityId++,
    owner: 'enemy',
    x: 0.2,
    z: 0,
    vx: -10,
    vz: 0,
    angle: Math.PI,
    radius: 0.35,
    damage: 1,
    life: 2,
    overdrive: false,
  });

  const input = createNeutralInput();
  input.moveX = 1;
  input.dash = true;
  stepSim(state, input, 0.016);

  assert.equal(state.dashesUsed, 1);
  assert.ok(state.player.dashTimer > 0, 'Dash should be active');
  assert.equal(state.player.hp, COMBAT.playerMaxHp, 'Player must take zero damage while dashing');
  assert.ok(state.player.x > 0.3, 'Player should burst forward rapidly during dash');

  // After dash & cooldown check, standing on enemy without dash deals damage
  state.player.dashTimer = 0;
  state.player.invulnTimer = 0;
  chaser.x = state.player.x;
  chaser.z = state.player.z;
  input.dash = false;
  input.moveX = 0;
  stepSim(state, input, 0.016);
  assert.equal(state.player.hp, COMBAT.playerMaxHp - 1, 'Player should take damage when not dashing');
});

test('health and overdrive pickups apply effects cleanly', () => {
  const state = createSimState(undefined, { seed: 55 });
  startGame(state);
  state.spawnQueue = [];
  state.enemies = [];
  // Keep one distant enemy alive so Wave 1 does not simultaneously award wave clear bonus
  spawnEnemy(state, 'strafer', 14, 9);
  state.player.x = 0;
  state.player.z = 0;
  state.player.hp = 3;

  state.pickups.push(
    { id: 500, kind: 'health', x: 0.3, z: 0, life: 10, bobPhase: 0 },
    { id: 501, kind: 'overdrive', x: -0.3, z: 0, life: 10, bobPhase: 0 }
  );

  stepSim(state, createNeutralInput(), 0.016);
  assert.equal(state.player.hp, 4, 'Health pickup should restore +1 HP');
  assert.ok(state.player.overdriveTimer > 5, 'Overdrive pickup should activate overdrive');
  assert.equal(state.pickups.length, 0);
  assert.equal(state.score, 150);

  // Collecting a health pickup at full HP awards +150 bonus points instead of overflowing HP
  state.player.hp = state.player.maxHp;
  state.pickups.push({ id: 502, kind: 'health', x: 0.2, z: 0, life: 10, bobPhase: 0 });
  stepSim(state, createNeutralInput(), 0.016);
  assert.equal(state.player.hp, state.player.maxHp);
  assert.equal(state.score, 300);
});

test('wave progression clears Wave 1 with bonus and launches Wave 2 including Splitters', () => {
  const state = createSimState(undefined, { seed: 123 });
  startGame(state);

  assert.equal(state.wave, 1);
  assert.ok(state.spawnQueue.length >= 4, 'Wave 1 should queue enemies');

  // Clear all enemies and spawn queue to trigger wave clear
  state.spawnQueue = [];
  state.pendingWarps = [];
  state.enemies = [];

  const clearEvents = advance(state, createNeutralInput(), COMBAT.waveClearDelay + 0.15, 0.05);
  assert.ok(clearEvents.some((e) => e.type === 'waveClear'), 'Expected waveClear event');
  assert.ok(clearEvents.some((e) => e.type === 'waveStart' && e.wave === 2), 'Expected Wave 2 start');
  assert.equal(state.wave, 2);
  assert.ok(state.score >= 250, 'Wave 1 clear bonus should be awarded');

  const wave2Plan = buildWavePlan(2, 1.0);
  assert.ok(wave2Plan.some((o) => o.kind === 'splitter'), 'Wave 2 should include a Heavy Splitter');
});

test('the score stops at the killing hit, even with a kill and a pickup in the same frame', () => {
  for (const cause of ['contact', 'bolt'] as const) {
    const state = createSimState(undefined, { seed: 7 });
    startGame(state);
    state.spawnQueue = [];
    state.enemies = [];
    state.score = 500;
    state.player.x = 0;
    state.player.z = 0;
    state.player.hp = 1;
    state.player.invulnTimer = 0;

    spawnEnemy(state, 'chaser', 5, 0);
    state.enemies[0].hp = 1;
    const bolt = { x: 5, z: 0, vx: 0, vz: 0, angle: 0, radius: 0.3, damage: 1, life: 2, overdrive: false };
    state.projectiles.push({ ...bolt, id: 900, owner: 'player' });
    if (cause === 'contact') {
      spawnEnemy(state, 'chaser', 0.2, 0);
      state.enemies[1].spawnProgress = 1;
    } else {
      state.projectiles.push({ ...bolt, id: 901, owner: 'enemy', x: 0 });
    }
    state.pickups.push({ id: 902, kind: 'overdrive', x: 0, z: 0, life: 10, bobPhase: 0 });

    stepSim(state, createNeutralInput(), 1 / 60);

    assert.equal(state.mode, 'gameover', `${cause}: the hit must end the run`);
    const over = state.events.find((e) => e.type === 'gameOver');
    assert.ok(over && over.type === 'gameOver');
    assert.equal(over.score, 500, cause);
    assert.equal(state.score, over.score, `${cause}: score must match the reported final score`);
    assert.equal(state.highScore, over.score, `${cause}: best must match the reported final score`);
  }
});

test('empty or missing numbers in game.json fall back to the defaults', () => {
  const broken = { playerSpeed: null, fireRate: '', enemyScale: 'fast' } as unknown as Parameters<typeof normalizeConfig>[0];
  const config = normalizeConfig(broken);
  assert.equal(config.playerSpeed, DEFAULT_CONFIG.playerSpeed);
  assert.equal(config.fireRate, DEFAULT_CONFIG.fireRate);
  assert.equal(config.enemyScale, DEFAULT_CONFIG.enemyScale);
  assert.equal(normalizeConfig({ fireRate: 99 }).fireRate, 20);
});

test('a bolt that crosses an enemy hits it at any frame rate', () => {
  for (const step of [1 / 144, 1 / 60, 1 / 30, 0.05]) {
    for (let phase = 0; phase < 1.6; phase += 0.1) {
      const state = createSimState(undefined, { seed: 11 });
      startGame(state);
      state.spawnQueue = [];
      state.enemies = [];
      state.player.x = -14;
      state.player.z = 0;
      spawnEnemy(state, 'chaser', 0, 0);
      const enemy = state.enemies[0];
      enemy.speed = 0;
      enemy.hp = 5;
      state.projectiles.push({
        id: 900,
        owner: 'player',
        x: -4 + phase,
        z: enemy.radius,
        vx: COMBAT.playerBoltSpeed,
        vz: 0,
        angle: 0,
        radius: COMBAT.playerBoltRadius,
        damage: 1,
        life: 2,
        overdrive: false,
      });
      advance(state, createNeutralInput(), 0.25, step);
      assert.equal(state.hitsLanded, 1, `step ${step.toFixed(4)}, phase ${phase.toFixed(1)}`);
    }
  }
});
