import * as THREE from 'three';

export interface PointerDeviceEnv {
  matchMedia?: (query: string) => { matches: boolean } | null | undefined;
  maxTouchPoints?: number;
  innerWidth?: number;
  innerHeight?: number;
  userAgent?: string;
}

export interface RenderTier {
  readonly mobile: boolean;
  readonly antialias: boolean;
  readonly maxPixelRatio: number;
  readonly shadowMapType: THREE.ShadowMapType;
  readonly shadowMapSize: number;
}

export const DESKTOP_RENDER_TIER: RenderTier = Object.freeze({
  mobile: false,
  antialias: true,
  maxPixelRatio: 2,
  shadowMapType: THREE.PCFSoftShadowMap,
  shadowMapSize: 2048,
});

export const MOBILE_RENDER_TIER: RenderTier = Object.freeze({
  mobile: true,
  antialias: false,
  maxPixelRatio: 1.5,
  shadowMapType: THREE.PCFShadowMap,
  shadowMapSize: 1024,
});

const MOBILE_PHONE_UA_RE = /Android.*Mobile|iPhone|iPod|Mobile Safari|Windows Phone|IEMobile|Opera Mini/i;
const PHONE_MAX_VIEWPORT_PX = 960;

function readBrowserPointerEnv(): PointerDeviceEnv {
  const win = typeof window !== 'undefined' ? window : undefined;
  const nav = typeof navigator !== 'undefined' ? navigator : undefined;
  return {
    matchMedia: typeof win?.matchMedia === 'function' ? (query: string) => win.matchMedia(query) : undefined,
    maxTouchPoints: typeof nav?.maxTouchPoints === 'number' ? nav.maxTouchPoints : undefined,
    innerWidth: typeof win?.innerWidth === 'number' ? win.innerWidth : undefined,
    innerHeight: typeof win?.innerHeight === 'number' ? win.innerHeight : undefined,
    userAgent: typeof nav?.userAgent === 'string' ? nav.userAgent : undefined,
  };
}

function queryMatches(matchMedia: PointerDeviceEnv['matchMedia'], query: string): boolean {
  if (typeof matchMedia !== 'function') return false;
  try {
    return Boolean(matchMedia(query)?.matches);
  } catch {
    return false;
  }
}

export function isCoarsePointer(env?: PointerDeviceEnv): boolean {
  const source = env ?? readBrowserPointerEnv();

  if (typeof source.matchMedia === 'function') {
    if (queryMatches(source.matchMedia, '(pointer: coarse)')) {
      return true;
    }
    if (queryMatches(source.matchMedia, '(hover: none) and (any-pointer: coarse)')) {
      return true;
    }
    if (queryMatches(source.matchMedia, '(pointer: fine)')) {
      return false;
    }
  }

  if (typeof source.userAgent === 'string' && MOBILE_PHONE_UA_RE.test(source.userAgent)) {
    return true;
  }

  if (typeof source.maxTouchPoints === 'number' && source.maxTouchPoints > 0) {
    const hasWidth = typeof source.innerWidth === 'number' && Number.isFinite(source.innerWidth) && source.innerWidth > 0;
    const hasHeight =
      typeof source.innerHeight === 'number' && Number.isFinite(source.innerHeight) && source.innerHeight > 0;
    if (hasWidth && hasHeight) {
      return Math.max(source.innerWidth!, source.innerHeight!) <= PHONE_MAX_VIEWPORT_PX;
    }
    if (hasWidth) {
      return source.innerWidth! <= PHONE_MAX_VIEWPORT_PX;
    }
  }

  return false;
}

export function resolveRenderTier(target?: boolean | PointerDeviceEnv): RenderTier {
  const mobile = typeof target === 'boolean' ? target : isCoarsePointer(target);
  return mobile ? MOBILE_RENDER_TIER : DESKTOP_RENDER_TIER;
}

export const BASE_CAMERA_FOV = 43;
export const MAX_PORTRAIT_CAMERA_FOV = 66;

export function resolveCameraFov(
  baseFov: number,
  aspect: number,
  maxFov: number = MAX_PORTRAIT_CAMERA_FOV
): number {
  if (!Number.isFinite(baseFov) || baseFov <= 0 || baseFov >= 180) {
    return baseFov;
  }
  if (!Number.isFinite(aspect) || aspect <= 0 || aspect >= 1) {
    return baseFov;
  }
  const cap = Number.isFinite(maxFov)
    ? Math.max(baseFov, maxFov)
    : Math.max(baseFov, MAX_PORTRAIT_CAMERA_FOV);
  const halfBaseRad = (baseFov * Math.PI) / 360;
  const widenedDeg = (2 * Math.atan(Math.tan(halfBaseRad) / aspect) * 180) / Math.PI;
  return Math.min(cap, Math.max(baseFov, widenedDeg));
}

export function clampPixelRatio(
  devicePixelRatio: number | undefined,
  tier: Pick<RenderTier, 'maxPixelRatio'>
): number {
  const dpr =
    typeof devicePixelRatio === 'number' && Number.isFinite(devicePixelRatio) && devicePixelRatio > 0
      ? devicePixelRatio
      : 1;
  return Math.min(dpr, tier.maxPixelRatio);
}
