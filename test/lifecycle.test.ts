import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { SoundEngine } from '../src/audio.ts';
import {
  createFrameLifecycle,
  disposeThreeResources,
  type DocumentLike,
  type EventTargetLike,
} from '../src/lifecycle.ts';

type Listener = (event: any) => void;

class FakeEventTarget implements EventTargetLike {
  readonly listeners = new Map<string, Set<Listener>>();

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type);
    if (!set) return;
    set.delete(listener);
    if (set.size === 0) {
      this.listeners.delete(type);
    }
  }

  dispatch(type: string, event: unknown = {}): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const listener of Array.from(set)) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  totalListeners(): number {
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }
}

class FakeDocument extends FakeEventTarget implements DocumentLike {
  hidden = false;
}

function createFakeRaf() {
  let nextId = 1;
  const pending = new Map<number, (now: number) => void>();
  let scheduleCount = 0;
  let cancelCount = 0;
  let maxConcurrent = 0;

  return {
    pending,
    get scheduleCount() {
      return scheduleCount;
    },
    get cancelCount() {
      return cancelCount;
    },
    get maxConcurrent() {
      return maxConcurrent;
    },
    raf(cb: (now: number) => void): number {
      const id = nextId++;
      scheduleCount += 1;
      pending.set(id, cb);
      maxConcurrent = Math.max(maxConcurrent, pending.size);
      return id;
    },
    caf(id: number): void {
      if (pending.delete(id)) {
        cancelCount += 1;
      }
    },
    flushNext(now: number): number {
      const entries = Array.from(pending.entries());
      pending.clear();
      for (const [, cb] of entries) {
        cb(now);
      }
      return entries.length;
    },
  };
}

test('single-RAF lifecycle pauses on hidden visibilitychange, resets clock on resume, and never stacks duplicate RAF chains', () => {
  const doc = new FakeDocument();
  const win = new FakeEventTarget();
  const canvas = new FakeEventTarget();
  const raf = createFakeRaf();

  const dts: number[] = [];
  const pauses: string[] = [];
  const resumes: string[] = [];
  let disposeCount = 0;

  const lifecycle = createFrameLifecycle({
    canvas,
    document: doc,
    window: win,
    requestAnimationFrame: (cb) => raf.raf(cb),
    cancelAnimationFrame: (id) => raf.caf(id),
    onFrame: (dt) => dts.push(dt),
    onPause: (reason) => pauses.push(reason),
    onResume: (reason) => resumes.push(reason),
    onDispose: () => {
      disposeCount += 1;
    },
  });

  // Never attaches beforeunload or unload (preserves bfcache)
  assert.equal(win.listenerCount('beforeunload'), 0);
  assert.equal(win.listenerCount('unload'), 0);
  assert.equal(win.listenerCount('pagehide'), 1);

  lifecycle.start();
  lifecycle.start(); // Idempotent start never stacks a second RAF
  assert.equal(raf.pending.size, 1);
  assert.notEqual(lifecycle.getRafId(), null);

  // Tick two normal frames
  assert.equal(raf.flushNext(1000), 1);
  assert.equal(raf.flushNext(1016), 1);
  assert.equal(dts.length, 2);
  assert.equal(dts[0], 0);
  assert.ok(Math.abs(dts[1] - 0.016) < 1e-6);
  assert.equal(raf.pending.size, 1);

  // Repeated hide/show cycles including duplicate events must never create duplicate chains
  for (let cycle = 0; cycle < 4; cycle += 1) {
    doc.hidden = true;
    doc.dispatch('visibilitychange');
    doc.dispatch('visibilitychange'); // Duplicate hidden event is safe no-op
    assert.equal(raf.pending.size, 0);
    assert.equal(lifecycle.getRafId(), null);
    assert.equal(lifecycle.isPaused(), true);

    doc.hidden = false;
    doc.dispatch('visibilitychange');
    doc.dispatch('visibilitychange'); // Duplicate visible event must not stack RAF
    assert.equal(raf.pending.size, 1);
    assert.notEqual(lifecycle.getRafId(), null);
    assert.equal(lifecycle.isPaused(), false);
  }

  assert.equal(raf.maxConcurrent, 1, 'Must never hold more than one scheduled RAF');
  assert.equal(pauses.length, 4);
  assert.equal(resumes.length, 4);

  // After a 60-second hidden gap, first resumed frame gets dt=0 (clock reset), next frame gets normal 16ms dt
  dts.length = 0;
  assert.equal(raf.flushNext(61016), 1);
  assert.equal(raf.flushNext(61032), 1);
  assert.equal(dts[0], 0, 'Clock must reset on visible resume instead of emitting a large delta');
  assert.ok(Math.abs(dts[1] - 0.016) < 1e-6);
  assert.equal(raf.maxConcurrent, 1);
  assert.equal(disposeCount, 0);

  lifecycle.dispose();
  assert.equal(disposeCount, 1);
  assert.equal(raf.pending.size, 0);
});

test('starting while document.hidden waits until visible before scheduling RAF', () => {
  const doc = new FakeDocument();
  doc.hidden = true;
  const win = new FakeEventTarget();
  const canvas = new FakeEventTarget();
  const raf = createFakeRaf();
  let frames = 0;

  const lifecycle = createFrameLifecycle({
    canvas,
    document: doc,
    window: win,
    requestAnimationFrame: (cb) => raf.raf(cb),
    cancelAnimationFrame: (id) => raf.caf(id),
    onFrame: () => {
      frames += 1;
    },
    onDispose: () => {},
  });

  lifecycle.start();
  assert.equal(raf.pending.size, 0);
  assert.equal(lifecycle.isPaused(), true);

  doc.hidden = false;
  doc.dispatch('visibilitychange');
  assert.equal(raf.pending.size, 1);
  assert.equal(lifecycle.isPaused(), false);

  raf.flushNext(500);
  assert.equal(frames, 1);
  assert.equal(raf.maxConcurrent, 1);

  lifecycle.dispose();
});

test('webglcontextlost calls preventDefault and pauses RAF; webglcontextrestored resumes only when visible and not disposed', () => {
  const doc = new FakeDocument();
  const win = new FakeEventTarget();
  const canvas = new FakeEventTarget();
  const raf = createFakeRaf();
  const dts: number[] = [];

  const lifecycle = createFrameLifecycle({
    canvas,
    document: doc,
    window: win,
    requestAnimationFrame: (cb) => raf.raf(cb),
    cancelAnimationFrame: (id) => raf.caf(id),
    onFrame: (dt) => dts.push(dt),
    onDispose: () => {},
  });

  lifecycle.start();
  raf.flushNext(1000);
  raf.flushNext(1016);
  assert.equal(raf.pending.size, 1);

  // Context lost while visible -> preventDefault() called and RAF cancelled
  let prevented = false;
  canvas.dispatch('webglcontextlost', {
    preventDefault() {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.equal(lifecycle.isContextLost(), true);
  assert.equal(lifecycle.isPaused(), true);
  assert.equal(raf.pending.size, 0);

  // Visibility flip while context is still lost must not resume RAF
  doc.hidden = false;
  doc.dispatch('visibilitychange');
  assert.equal(raf.pending.size, 0);

  // Restore while visible -> resumes cleanly with clock reset
  dts.length = 0;
  canvas.dispatch('webglcontextrestored');
  assert.equal(lifecycle.isContextLost(), false);
  assert.equal(lifecycle.isPaused(), false);
  assert.equal(raf.pending.size, 1);
  raf.flushNext(5000);
  assert.equal(dts[0], 0, 'Clock must reset after context restore');
  assert.equal(raf.maxConcurrent, 1);

  // Context lost + tab hidden -> restore while hidden must wait for visible
  canvas.dispatch('webglcontextlost', { preventDefault() {} });
  assert.equal(raf.pending.size, 0);
  doc.hidden = true;
  doc.dispatch('visibilitychange');
  canvas.dispatch('webglcontextrestored');
  assert.equal(lifecycle.isContextLost(), false);
  assert.equal(raf.pending.size, 0, 'Must stay paused if restored while document is hidden');

  doc.hidden = false;
  doc.dispatch('visibilitychange');
  assert.equal(raf.pending.size, 1);

  // Context restored after dispose must never resume RAF
  canvas.dispatch('webglcontextlost', { preventDefault() {} });
  lifecycle.dispose();
  canvas.dispatch('webglcontextrestored');
  assert.equal(raf.pending.size, 0);
  assert.equal(lifecycle.isDisposed(), true);
});

test('pagehide preserves bfcache when persisted=true and runs idempotent teardown when persisted=false', () => {
  const doc = new FakeDocument();
  const win = new FakeEventTarget();
  const canvas = new FakeEventTarget();
  const raf = createFakeRaf();
  let disposeCalls = 0;

  const lifecycle = createFrameLifecycle({
    canvas,
    document: doc,
    window: win,
    requestAnimationFrame: (cb) => raf.raf(cb),
    cancelAnimationFrame: (id) => raf.caf(id),
    onFrame: () => {},
    onDispose: () => {
      disposeCalls += 1;
    },
  });

  lifecycle.start();
  assert.equal(raf.pending.size, 1);

  // Persisted pagehide (bfcache) must NOT dispose or strip listeners
  doc.hidden = true;
  doc.dispatch('visibilitychange');
  win.dispatch('pagehide', { persisted: true });
  assert.equal(disposeCalls, 0);
  assert.equal(lifecycle.isDisposed(), false);
  assert.equal(win.listenerCount('pagehide'), 1);

  // Restoring from bfcache resumes cleanly with a single RAF
  doc.hidden = false;
  win.dispatch('pageshow', { persisted: true });
  doc.dispatch('visibilitychange');
  assert.equal(raf.pending.size, 1);
  assert.equal(raf.maxConcurrent, 1);

  // Non-persisted pagehide cancels RAF, removes all listeners, and disposes strictly once
  win.dispatch('pagehide', { persisted: false });
  assert.equal(disposeCalls, 1);
  assert.equal(lifecycle.isDisposed(), true);
  assert.equal(raf.pending.size, 0);
  assert.equal(doc.totalListeners(), 0);
  assert.equal(win.totalListeners(), 0);
  assert.equal(canvas.totalListeners(), 0);

  // Repeated pagehide / dispose / start calls remain strictly idempotent
  win.dispatch('pagehide', { persisted: false });
  lifecycle.dispose();
  lifecycle.start();
  assert.equal(disposeCalls, 1);
  assert.equal(raf.pending.size, 0);
});

test('dispose called inside onFrame prevents rescheduling another RAF', () => {
  const doc = new FakeDocument();
  const win = new FakeEventTarget();
  const canvas = new FakeEventTarget();
  const raf = createFakeRaf();
  let disposeCalls = 0;

  const lifecycle = createFrameLifecycle({
    canvas,
    document: doc,
    window: win,
    requestAnimationFrame: (cb) => raf.raf(cb),
    cancelAnimationFrame: (id) => raf.caf(id),
    onFrame: () => {
      lifecycle.dispose();
    },
    onDispose: () => {
      disposeCalls += 1;
    },
  });

  lifecycle.start();
  assert.equal(raf.pending.size, 1);
  raf.flushNext(100);
  assert.equal(disposeCalls, 1);
  assert.equal(raf.pending.size, 0);
});

test('disposeThreeResources deduplicates shared geometries, materials, textures, disposes audio and renderer, and wraps loseContext in try/catch', () => {
  const scene = new THREE.Scene();

  const sharedGeo = new THREE.BoxGeometry(1, 1, 1);
  const unmountedGeo = new THREE.OctahedronGeometry(0.5, 0);
  const sharedTex = new THREE.Texture();
  const extraTex = new THREE.Texture();
  const sharedMat = new THREE.MeshStandardMaterial({ map: sharedTex, emissiveMap: sharedTex });
  const multiMatA = new THREE.MeshBasicMaterial({ map: sharedTex });
  const multiMatB = new THREE.MeshBasicMaterial({ map: extraTex });

  const counts = {
    sharedGeo: 0,
    unmountedGeo: 0,
    sharedTex: 0,
    extraTex: 0,
    sharedMat: 0,
    multiMatA: 0,
    multiMatB: 0,
    instanced: 0,
    shadow: 0,
    audio: 0,
    renderer: 0,
    loseContext: 0,
  };

  const wrapDispose = <T extends { dispose: () => void }>(obj: T, key: keyof typeof counts) => {
    const orig = obj.dispose.bind(obj);
    obj.dispose = () => {
      counts[key] += 1;
      orig();
    };
  };

  wrapDispose(sharedGeo, 'sharedGeo');
  wrapDispose(unmountedGeo, 'unmountedGeo');
  wrapDispose(sharedTex, 'sharedTex');
  wrapDispose(extraTex, 'extraTex');
  wrapDispose(sharedMat, 'sharedMat');
  wrapDispose(multiMatA, 'multiMatA');
  wrapDispose(multiMatB, 'multiMatB');

  // Add multiple meshes sharing the same geometry, material, and texture
  const meshA = new THREE.Mesh(sharedGeo, sharedMat);
  const meshB = new THREE.Mesh(sharedGeo, sharedMat);
  const meshC = new THREE.Mesh(sharedGeo, [multiMatA, multiMatB]);
  const instanced = new THREE.InstancedMesh(sharedGeo, sharedMat, 4);
  wrapDispose(instanced, 'instanced');

  const keyLight = new THREE.DirectionalLight(0xffffff, 1);
  wrapDispose(keyLight.shadow, 'shadow');

  scene.add(meshA, meshB, meshC, instanced, keyLight);

  const mockAudio = {
    dispose() {
      counts.audio += 1;
    },
  };

  const mockRenderer = {
    dispose() {
      counts.renderer += 1;
    },
    getContext() {
      return {
        getExtension(name: 'WEBGL_lose_context') {
          assert.equal(name, 'WEBGL_lose_context');
          return {
            loseContext() {
              counts.loseContext += 1;
            },
          };
        },
      };
    },
  };

  disposeThreeResources({
    scene,
    extraGeometries: [sharedGeo, unmountedGeo],
    extraTextures: [sharedTex, extraTex],
    renderer: mockRenderer,
    audio: mockAudio,
  });

  assert.equal(counts.sharedGeo, 1, 'Shared geometry must be disposed once');
  assert.equal(counts.unmountedGeo, 1, 'Unmounted pool geometry must be disposed once');
  assert.equal(counts.sharedTex, 1, 'Shared texture must be disposed once');
  assert.equal(counts.extraTex, 1, 'Extra texture must be disposed once');
  assert.equal(counts.sharedMat, 1, 'Shared material must be disposed once');
  assert.equal(counts.multiMatA, 1);
  assert.equal(counts.multiMatB, 1);
  assert.equal(counts.instanced, 1);
  assert.equal(counts.shadow, 1);
  assert.equal(counts.audio, 1);
  assert.equal(counts.renderer, 1);
  assert.equal(counts.loseContext, 1);
  assert.equal(scene.children.length, 0);

  // Throwing WEBGL_lose_context must be caught cleanly without aborting teardown
  let threw = false;
  try {
    disposeThreeResources({
      renderer: {
        dispose() {},
        getContext() {
          return {
            getExtension() {
              return {
                loseContext() {
                  throw new Error('context already lost');
                },
              };
            },
          };
        },
      },
    });
  } catch {
    threw = true;
  }
  assert.equal(threw, false);
});

test('SoundEngine.dispose is idempotent and closes AudioContext once', () => {
  const sound = new SoundEngine();
  let closeCalls = 0;

  // Inject a mock AudioContext to verify idempotent teardown in Node without Web Audio
  (sound as unknown as { ctx: { state: string; close: () => Promise<void> } }).ctx = {
    state: 'running',
    close() {
      closeCalls += 1;
      return Promise.resolve();
    },
  };

  sound.dispose();
  sound.dispose();
  assert.equal(closeCalls, 1);
});
