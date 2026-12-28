import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  BASE_CAMERA_FOV,
  clampPixelRatio,
  DESKTOP_RENDER_TIER,
  isCoarsePointer,
  MAX_PORTRAIT_CAMERA_FOV,
  MOBILE_RENDER_TIER,
  resolveCameraFov,
  resolveRenderTier,
} from '../src/mobile-tier.ts';

function mockMatchMedia(matchingQueries: ReadonlySet<string>) {
  return (query: string) => ({ matches: matchingQueries.has(query) });
}

test('isCoarsePointer detects coarse-pointer phones while keeping desktops untouched', () => {
  // Primary coarse pointer (iOS Safari, Android Chrome, Chrome mobile emulation)
  assert.equal(
    isCoarsePointer({
      matchMedia: mockMatchMedia(new Set(['(pointer: coarse)'])),
      maxTouchPoints: 5,
      innerWidth: 390,
      innerHeight: 844,
    }),
    true
  );

  // No-hover + any-pointer coarse fallback
  assert.equal(
    isCoarsePointer({
      matchMedia: mockMatchMedia(new Set(['(hover: none) and (any-pointer: coarse)'])),
    }),
    true
  );

  // Desktop mouse/trackpad
  assert.equal(
    isCoarsePointer({
      matchMedia: mockMatchMedia(new Set(['(pointer: fine)'])),
      maxTouchPoints: 0,
      innerWidth: 1280,
      innerHeight: 720,
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 Chrome/130.0.0.0',
    }),
    false
  );

  // Touchscreen laptop with fine primary pointer must remain desktop
  assert.equal(
    isCoarsePointer({
      matchMedia: mockMatchMedia(new Set(['(pointer: fine)'])),
      maxTouchPoints: 10,
      innerWidth: 1280,
      innerHeight: 720,
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0',
    }),
    false
  );

  // Narrow desktop browser window (non-touch) must remain desktop
  assert.equal(
    isCoarsePointer({
      matchMedia: mockMatchMedia(new Set(['(pointer: fine)'])),
      maxTouchPoints: 0,
      innerWidth: 390,
      innerHeight: 844,
    }),
    false
  );
});

test('isCoarsePointer falls back cleanly when matchMedia is absent, stubbed, or throws', () => {
  // No matchMedia, mobile UA
  assert.equal(
    isCoarsePointer({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Mobile/15E148 Safari/604.1',
    }),
    true
  );

  // Stubbed matchMedia returning false for all queries + touch phone viewport
  assert.equal(
    isCoarsePointer({
      matchMedia: () => ({ matches: false }),
      maxTouchPoints: 5,
      innerWidth: 412,
      innerHeight: 915,
    }),
    true
  );

  // Stubbed matchMedia + touchscreen desktop viewport stays desktop
  assert.equal(
    isCoarsePointer({
      matchMedia: () => ({ matches: false }),
      maxTouchPoints: 10,
      innerWidth: 1440,
      innerHeight: 900,
    }),
    false
  );

  // Throwing matchMedia does not crash
  assert.equal(
    isCoarsePointer({
      matchMedia: () => {
        throw new Error('matchMedia unavailable');
      },
      maxTouchPoints: 0,
      innerWidth: 1280,
      innerHeight: 720,
    }),
    false
  );

  // Node environment without window defaults to desktop
  assert.equal(isCoarsePointer(), false);
});

test('resolveRenderTier returns exact mobile and desktop rendering profiles', () => {
  const mobileTier = resolveRenderTier({
    matchMedia: mockMatchMedia(new Set(['(pointer: coarse)'])),
  });
  assert.deepEqual(mobileTier, {
    mobile: true,
    antialias: false,
    maxPixelRatio: 1.5,
    shadowMapType: THREE.PCFShadowMap,
    shadowMapSize: 1024,
  });
  assert.equal(mobileTier, MOBILE_RENDER_TIER);
  assert.equal(resolveRenderTier(true), MOBILE_RENDER_TIER);

  const desktopTier = resolveRenderTier({
    matchMedia: mockMatchMedia(new Set(['(pointer: fine)'])),
  });
  assert.deepEqual(desktopTier, {
    mobile: false,
    antialias: true,
    maxPixelRatio: 2,
    shadowMapType: THREE.PCFSoftShadowMap,
    shadowMapSize: 2048,
  });
  assert.equal(desktopTier, DESKTOP_RENDER_TIER);
  assert.equal(resolveRenderTier(false), DESKTOP_RENDER_TIER);
});

test('clampPixelRatio caps device pixel ratio per render tier and handles invalid values', () => {
  assert.equal(clampPixelRatio(3, MOBILE_RENDER_TIER), 1.5);
  assert.equal(clampPixelRatio(2, MOBILE_RENDER_TIER), 1.5);
  assert.equal(clampPixelRatio(1.25, MOBILE_RENDER_TIER), 1.25);
  assert.equal(clampPixelRatio(1, MOBILE_RENDER_TIER), 1);
  assert.equal(clampPixelRatio(0, MOBILE_RENDER_TIER), 1);
  assert.equal(clampPixelRatio(undefined, MOBILE_RENDER_TIER), 1);
  assert.equal(clampPixelRatio(Number.NaN, MOBILE_RENDER_TIER), 1);

  assert.equal(clampPixelRatio(3, DESKTOP_RENDER_TIER), 2);
  assert.equal(clampPixelRatio(2, DESKTOP_RENDER_TIER), 2);
  assert.equal(clampPixelRatio(1.5, DESKTOP_RENDER_TIER), 1.5);
  assert.equal(clampPixelRatio(1, DESKTOP_RENDER_TIER), 1);
  assert.equal(clampPixelRatio(-2, DESKTOP_RENDER_TIER), 1);
  assert.equal(clampPixelRatio(undefined, DESKTOP_RENDER_TIER), 1);
});

test('resolveCameraFov keeps desktop and invalid aspects at exact baseFov and smoothly widens portrait up to 66 deg', () => {
  // Desktop / landscape / square aspects stay strictly identical at 43 deg
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, 16 / 9), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, 1280 / 720), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, 4 / 3), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, 1), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, 2.39), 43);

  // Invalid / non-positive aspects safely return baseFov unchanged
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, 0), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, -0.5), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, Number.NaN), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, Number.POSITIVE_INFINITY), 43);
  assert.equal(resolveCameraFov(BASE_CAMERA_FOV, Number.NEGATIVE_INFINITY), 43);

  // Portrait aspects smoothly widen above 43 deg and stay clamped <= 66 deg
  const fovNearSquare = resolveCameraFov(BASE_CAMERA_FOV, 0.9);
  const fovTabletPortrait = resolveCameraFov(BASE_CAMERA_FOV, 0.75);
  const fovPhone916 = resolveCameraFov(BASE_CAMERA_FOV, 9 / 16);
  const fovPhoneTall = resolveCameraFov(BASE_CAMERA_FOV, 390 / 844);
  const fovUltraNarrow = resolveCameraFov(BASE_CAMERA_FOV, 0.2);

  assert.ok(fovNearSquare > 43 && fovNearSquare < 50, `Expected smooth widening at 0.9, got ${fovNearSquare}`);
  assert.ok(fovTabletPortrait > fovNearSquare && fovTabletPortrait < MAX_PORTRAIT_CAMERA_FOV);
  assert.ok(fovPhone916 > fovTabletPortrait && fovPhone916 <= MAX_PORTRAIT_CAMERA_FOV);
  assert.equal(fovPhone916, MAX_PORTRAIT_CAMERA_FOV);
  assert.equal(fovPhoneTall, MAX_PORTRAIT_CAMERA_FOV);
  assert.equal(fovUltraNarrow, MAX_PORTRAIT_CAMERA_FOV);

  // Horizontal FOV preservation before hitting cap: tan(vFov/2) * aspect == tan(baseFov/2)
  const expectedTanHalfH = Math.tan((BASE_CAMERA_FOV * Math.PI) / 360);
  const actualTanHalfH = Math.tan((fovTabletPortrait * Math.PI) / 360) * 0.75;
  assert.ok(Math.abs(actualTanHalfH - expectedTanHalfH) < 1e-12);

  // Custom maxFov override is respected and never narrows below baseFov
  assert.equal(resolveCameraFov(43, 0.5, 58), 58);
  assert.equal(resolveCameraFov(43, 0.5, 30), 43);
});

test('freezing a static parent group matrix still propagates world transforms to dynamic children', () => {
  const scene = new THREE.Scene();
  const portalGroup = new THREE.Group();
  portalGroup.position.set(10, 0, -5);
  portalGroup.rotation.y = Math.PI / 2;

  const staticPost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  staticPost.position.set(0, 1, 0);
  staticPost.updateMatrix();
  staticPost.matrixAutoUpdate = false;
  portalGroup.add(staticPost);

  const dynamicBeam = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  dynamicBeam.position.set(0, 3, 1);
  portalGroup.add(dynamicBeam);

  portalGroup.updateMatrix();
  portalGroup.matrixAutoUpdate = false;
  scene.add(portalGroup);

  // Frame 1 computes static world matrices once
  scene.updateMatrixWorld();
  const staticWorldPos = new THREE.Vector3().setFromMatrixPosition(staticPost.matrixWorld);
  assert.ok(Math.abs(staticWorldPos.x - 10) < 1e-6);
  assert.ok(Math.abs(staticWorldPos.y - 1) < 1e-6);
  assert.ok(Math.abs(staticWorldPos.z - -5) < 1e-6);

  // Frame 2 mutates dynamic child scale while parent stays frozen
  dynamicBeam.scale.set(1.2, 1.3, 1.2);
  scene.updateMatrixWorld();
  const beamWorldScale = new THREE.Vector3();
  dynamicBeam.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), beamWorldScale);
  assert.ok(Math.abs(beamWorldScale.x - 1.2) < 1e-6);
  assert.ok(Math.abs(beamWorldScale.y - 1.3) < 1e-6);
  assert.ok(Math.abs(beamWorldScale.z - 1.2) < 1e-6);
});
