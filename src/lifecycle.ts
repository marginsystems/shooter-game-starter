export interface EventTargetLike {
  addEventListener(type: string, listener: (event: any) => void, options?: AddEventListenerOptions | boolean): void;
  removeEventListener(type: string, listener: (event: any) => void, options?: EventListenerOptions | boolean): void;
}

export interface DocumentLike extends EventTargetLike {
  readonly hidden: boolean;
}

export interface PageTransitionEventLike {
  readonly persisted?: boolean;
}

export interface PreventableEventLike {
  preventDefault(): void;
}

export type LifecyclePauseReason = 'hidden' | 'contextlost';
export type LifecycleResumeReason = 'visible' | 'contextrestored' | 'pageshow';

export interface FrameLifecycleOptions {
  onFrame: (dt: number, now: number) => void;
  onDispose: () => void;
  onPause?: (reason: LifecyclePauseReason) => void;
  onResume?: (reason: LifecycleResumeReason) => void;
  canvas: EventTargetLike;
  document?: DocumentLike;
  window?: EventTargetLike;
  requestAnimationFrame?: (callback: (now: number) => void) => number;
  cancelAnimationFrame?: (id: number) => void;
  maxDt?: number;
}

export interface FrameLifecycle {
  start(): void;
  dispose(): void;
  isDisposed(): boolean;
  isPaused(): boolean;
  isContextLost(): boolean;
  getRafId(): number | null;
}

export function createFrameLifecycle(options: FrameLifecycleOptions): FrameLifecycle {
  const doc: DocumentLike = options.document ?? document;
  const win: EventTargetLike = options.window ?? window;
  const raf = options.requestAnimationFrame ?? ((cb: (now: number) => void) => window.requestAnimationFrame(cb));
  const caf = options.cancelAnimationFrame ?? ((id: number) => window.cancelAnimationFrame(id));
  const maxDt = options.maxDt ?? 0.05;

  let rafId: number | null = null;
  let started = false;
  let contextLost = false;
  let disposed = false;
  let lastTime: number | null = null;

  const canRun = (): boolean => started && !disposed && !contextLost && !doc.hidden;

  const cancelFrame = (): void => {
    if (rafId !== null) {
      caf(rafId);
      rafId = null;
    }
  };

  const scheduleFrame = (): void => {
    if (!canRun() || rafId !== null) return;
    rafId = raf(tick);
  };

  const tick = (now: number): void => {
    rafId = null;
    if (!canRun()) return;
    const rawDt = lastTime === null ? 0 : (now - lastTime) / 1000;
    const dt = Number.isFinite(rawDt) ? Math.min(Math.max(rawDt, 0), maxDt) : 0;
    lastTime = now;
    options.onFrame(dt, now);
    if (canRun()) {
      scheduleFrame();
    }
  };

  const handleVisibilityChange = (): void => {
    if (disposed) return;
    if (doc.hidden) {
      const wasActive = rafId !== null;
      cancelFrame();
      lastTime = null;
      if (wasActive) {
        options.onPause?.('hidden');
      }
    } else if (canRun() && rafId === null) {
      lastTime = null;
      options.onResume?.('visible');
      scheduleFrame();
    }
  };

  const handleContextLost = (event: PreventableEventLike): void => {
    if (disposed) return;
    event.preventDefault();
    const wasContextLost = contextLost;
    contextLost = true;
    cancelFrame();
    lastTime = null;
    if (!wasContextLost) {
      options.onPause?.('contextlost');
    }
  };

  const handleContextRestored = (): void => {
    if (disposed) return;
    contextLost = false;
    lastTime = null;
    if (canRun() && rafId === null) {
      options.onResume?.('contextrestored');
      scheduleFrame();
    }
  };

  const handlePageHide = (event: PageTransitionEventLike): void => {
    if (event.persisted) return;
    dispose();
  };

  const handlePageShow = (event: PageTransitionEventLike): void => {
    if (!event.persisted || disposed) return;
    lastTime = null;
    if (canRun() && rafId === null) {
      options.onResume?.('pageshow');
      scheduleFrame();
    }
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    started = false;
    cancelFrame();
    lastTime = null;

    doc.removeEventListener('visibilitychange', handleVisibilityChange);
    win.removeEventListener('pagehide', handlePageHide);
    win.removeEventListener('pageshow', handlePageShow);
    options.canvas.removeEventListener('webglcontextlost', handleContextLost);
    options.canvas.removeEventListener('webglcontextrestored', handleContextRestored);

    options.onDispose();
  };

  const start = (): void => {
    if (disposed || started) return;
    started = true;
    lastTime = null;
    scheduleFrame();
  };

  doc.addEventListener('visibilitychange', handleVisibilityChange);
  win.addEventListener('pagehide', handlePageHide);
  win.addEventListener('pageshow', handlePageShow);
  options.canvas.addEventListener('webglcontextlost', handleContextLost);
  options.canvas.addEventListener('webglcontextrestored', handleContextRestored);

  return {
    start,
    dispose,
    isDisposed: () => disposed,
    isPaused: () => !canRun(),
    isContextLost: () => contextLost,
    getRafId: () => rafId,
  };
}

export interface DisposableLike {
  dispose(): void;
}

export interface WebGLContextLike {
  getExtension(name: 'WEBGL_lose_context'): { loseContext(): void } | null;
}

export interface RendererLike extends DisposableLike {
  getContext(): WebGLContextLike | null | undefined;
}

export interface SceneLike {
  traverse(callback: (object: unknown) => void): void;
  background?: unknown;
  environment?: unknown;
  clear?: () => void;
}

export interface DisposeThreeResourcesOptions {
  scene?: SceneLike | null;
  extraGeometries?: Iterable<DisposableLike | null | undefined>;
  extraMaterials?: Iterable<DisposableLike | null | undefined>;
  extraTextures?: Iterable<DisposableLike | null | undefined>;
  renderer?: RendererLike | null;
  audio?: DisposableLike | null;
}

function isTextureLike(value: unknown): value is DisposableLike {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { isTexture?: unknown }).isTexture === true &&
    typeof (value as { dispose?: unknown }).dispose === 'function'
  );
}

export function disposeThreeResources(options: DisposeThreeResourcesOptions): void {
  const geometries = new Set<DisposableLike>();
  const materials = new Set<DisposableLike>();
  const textures = new Set<DisposableLike>();
  const instancedMeshes = new Set<DisposableLike>();
  const lightShadows = new Set<DisposableLike>();

  const collectMaterial = (mat: unknown): void => {
    if (typeof mat !== 'object' || mat === null) return;
    if (typeof (mat as { dispose?: unknown }).dispose !== 'function') return;
    const record = mat as DisposableLike & Record<string, unknown>;
    if (materials.has(record)) return;
    materials.add(record);

    for (const value of Object.values(record)) {
      if (isTextureLike(value)) {
        textures.add(value);
      }
    }

    const uniforms = record.uniforms;
    if (typeof uniforms === 'object' && uniforms !== null) {
      for (const uniform of Object.values(uniforms as Record<string, unknown>)) {
        if (typeof uniform === 'object' && uniform !== null && 'value' in uniform) {
          const uniformValue = (uniform as { value: unknown }).value;
          if (isTextureLike(uniformValue)) {
            textures.add(uniformValue);
          } else if (Array.isArray(uniformValue)) {
            for (const item of uniformValue) {
              if (isTextureLike(item)) textures.add(item);
            }
          }
        }
      }
    }
  };

  if (options.scene) {
    if (isTextureLike(options.scene.background)) textures.add(options.scene.background);
    if (isTextureLike(options.scene.environment)) textures.add(options.scene.environment);

    options.scene.traverse((obj: unknown) => {
      if (typeof obj !== 'object' || obj === null) return;
      const record = obj as Record<string, unknown>;

      const geo = record.geometry;
      if (typeof geo === 'object' && geo !== null && typeof (geo as { dispose?: unknown }).dispose === 'function') {
        geometries.add(geo as DisposableLike);
      }

      const mat = record.material;
      if (Array.isArray(mat)) {
        for (const item of mat) collectMaterial(item);
      } else if (mat) {
        collectMaterial(mat);
      }

      if (record.isInstancedMesh === true && typeof record.dispose === 'function') {
        instancedMeshes.add(record as unknown as DisposableLike);
      }

      const shadow = record.shadow;
      if (typeof shadow === 'object' && shadow !== null && typeof (shadow as { dispose?: unknown }).dispose === 'function') {
        lightShadows.add(shadow as DisposableLike);
      }
    });
  }

  if (options.extraGeometries) {
    for (const geo of options.extraGeometries) {
      if (geo && typeof geo.dispose === 'function') geometries.add(geo);
    }
  }

  if (options.extraMaterials) {
    for (const mat of options.extraMaterials) {
      if (mat) collectMaterial(mat);
    }
  }

  if (options.extraTextures) {
    for (const tex of options.extraTextures) {
      if (tex && typeof tex.dispose === 'function') textures.add(tex);
    }
  }

  for (const tex of textures) tex.dispose();
  for (const mat of materials) mat.dispose();
  for (const geo of geometries) geo.dispose();
  for (const instanced of instancedMeshes) instanced.dispose();
  for (const shadow of lightShadows) shadow.dispose();

  options.scene?.clear?.();

  if (options.audio) {
    try {
      options.audio.dispose();
    } catch {
      // Ignore audio teardown errors
    }
  }

  if (options.renderer) {
    options.renderer.dispose();
    try {
      options.renderer.getContext()?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch {
      // Ignore WebGL context-loss errors during teardown
    }
  }
}
