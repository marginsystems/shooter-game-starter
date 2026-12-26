# Vector Pulse - Three.js 3D Arena Shooter Starter

A self-contained, cyber-synth Three.js 3D arena shooter starter template built for OpenWeb Arcade and Breeze. Pure TypeScript combat simulation is cleanly separated from procedural Three.js rendering, procedural Web Audio SFX, and a minimal responsive HUD with zero external assets or CDN dependencies.

## Commands

Needs Node 22 or newer.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install locked dependencies |
| `npm run dev` | Start Vite dev server with hot reload |
| `npm run typecheck` | Run strict TypeScript checking (`tsc --noEmit`) |
| `npm test` | Run pure combat & wave unit tests (`node --test`) |
| `npm run build` | Build relative-path static bundle to `dist/` |
| `node test/browser-smoke.mjs` | Play the built game in Chrome, muted (`CHROME_PATH` picks the browser, `REQUIRE_NVIDIA=1` insists on an NVIDIA card) |
| `npm start` | Serve `dist/` with zero-dependency `serve.mjs` (`HOST`/`PORT`) |
| `npm run settings` | Inspect or edit `game.json` (`--set key=value`, `--reset`) |

## Controls

- **Move**: `WASD` or Arrow keys (touch thumbstick on mobile)
- **Aim & Fire**: Mouse aim + Left Click, or hold `Space` / touch `FIRE` for automatic nearest-enemy targeting
- **Dash** (invulnerable burst): `Shift`, Right Click, or touch `DASH`
- **Pause / Restart / Mute**: `P` or `Esc` / `R` / `M` (also respects `?mute=1` and `localStorage['rainline.audio']`)

## Architecture Map

- `game.json` - Tunable template identity and combat parameters (`name`, `tagline`, `accentColor`, `playerSpeed`, `fireRate`, `enemyScale`).
- `src/config.ts` - Loads and clamps `game.json` plus arena dimensions, cover pillars, spawn portals, and combat constants.
- `src/waves.ts` - Enemy archetype stats (`chaser`, `strafer`, `splitter`) and deterministic escalating wave generator.
- `src/sim.ts` - Pure deterministic arena simulation (movement, wall/pillar collision, dual-mode aiming, dash invulnerability, projectiles, combo, pickups, wave state).
- `src/textures.ts` - Procedural Canvas2D PBR textures for obsidian floor tiles, armor plating, emissive grids, and glow sprites.
- `src/scene.ts` - Three.js WebGL renderer with directional shadows, dynamic point lights, procedural drone/enemy hulls, instanced shard particles, shockwaves, and camera shake.
- `src/audio.ts` - Procedural Web Audio synthesizer for shots, explosions, dash whooshes, pickups, and wave chords.
- `src/hud.ts` - Minimal corner HUD, start/pause/game-over overlays, and responsive mobile touch controls.
- `src/main.ts` - Entry point wiring input, `requestAnimationFrame` loop, `window.OWA?.score`, and `window.__GAME_DEBUG__`.
- `settings.mjs` / `serve.mjs` - Zero-dependency CLI config editor and static `dist/` HTTP server.
- `test/sim.test.ts` / `test/browser-smoke.mjs` - Pure unit test suite and real-browser GPU playability smoke test.

## Extension Recipes

### Add a New Weapon Mode
1. Add a weapon variant flag or field to `PlayerState` in `src/sim.ts` (next to `overdriveTimer`).
2. Branch inside `firePlayerWeapon()` in `src/sim.ts` to change projectile spread, speed, damage, or bolt radius.
3. Tint the bolt core and halo sprite in `createProjectileVisual()` inside `src/scene.ts`, and add a synth patch in `src/audio.ts`.

### Add a New Enemy Type
1. Extend `EnemyKind` and `ENEMY_SPECS` in `src/waves.ts`, then include the new kind in `buildWavePlan()`.
2. Add its steering and attack behavior inside the enemy update loop in `src/sim.ts`.
3. Add a distinct procedural mesh assembly in `createEnemyVisual()` inside `src/scene.ts`.

### Customize Arena Layout & Cover
1. Edit `ARENA.halfWidth`, `ARENA.halfDepth`, `ARENA.pillars`, and `ARENA.portals` in `src/config.ts`.
2. Both physics (`resolveArenaCollision` / `pointHitsObstacle` in `src/sim.ts`) and 3D geometry (`buildArena` in `src/scene.ts`) read `ARENA` automatically.

### Add a New Pickup
1. Extend `PickupKind` in `src/sim.ts`, update `maybeDropPickup()`, and apply its effect inside the pickup collection loop.
2. Add its procedural floating crystal/icon mesh in `createPickupVisual()` in `src/scene.ts` and toast label in `src/hud.ts`.
