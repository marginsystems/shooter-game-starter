import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  clampPixelRatio,
  DESKTOP_RENDER_TIER,
  isCoarsePointer,
  MOBILE_RENDER_TIER,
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
