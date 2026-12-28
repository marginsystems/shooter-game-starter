import * as THREE from 'three';
import { ARENA, COMBAT, type GameConfig } from './config.ts';
import { disposeThreeResources } from './lifecycle.ts';
import {
  BASE_CAMERA_FOV,
  clampPixelRatio,
  resolveCameraFov,
  resolveRenderTier,
  type RenderTier,
} from './mobile-tier.ts';
export { resolveCameraFov } from './mobile-tier.ts';
import type { EnemyEntity, PickupEntity, ProjectileEntity, SimEvent, SimState } from './sim.ts';
import { createArenaFloorTextures, createArmorTextures, createGlowSpriteTexture } from './textures.ts';
import type { EnemyKind } from './waves.ts';

interface EnemyVisual {
  group: THREE.Group;
  kind: EnemyKind;
  coreMesh: THREE.Mesh;
  coreMaterial: THREE.MeshStandardMaterial;
  baseEmissive: THREE.Color;
  baseEmissiveIntensity: number;
  orbitPart: THREE.Object3D;
  chargePart?: THREE.Mesh;
}

interface ProjectileVisual {
  group: THREE.Group;
  owner: 'player' | 'enemy';
  overdrive: boolean;
  coreMesh: THREE.Mesh;
  ringMesh?: THREE.Mesh;
  halo: THREE.Sprite;
}

interface PickupVisual {
  group: THREE.Group;
  kind: 'health' | 'overdrive';
  core: THREE.Object3D;
  ringA: THREE.Object3D;
  ringB: THREE.Object3D;
}

interface Particle {
  active: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  rx: number;
  ry: number;
  rz: number;
  vrx: number;
  vry: number;
  scale: number;
  age: number;
  maxAge: number;
  gravity: number;
  color: THREE.Color;
}

interface Shockwave {
  active: boolean;
  mesh: THREE.Mesh;
  material: THREE.MeshBasicMaterial;
  age: number;
  maxAge: number;
  startScale: number;
  endScale: number;
}

interface BurstLight {
  light: THREE.PointLight;
  intensity: number;
  decay: number;
}

interface PortalVisual {
  gateMat: THREE.MeshBasicMaterial;
  beamMesh: THREE.Mesh;
  beamMat: THREE.MeshBasicMaterial;
}

const MAX_PARTICLES = 320;
const MAX_SHOCKWAVES = 24;

function freezeStaticObject(obj: THREE.Object3D): void {
  obj.updateMatrix();
  obj.matrixAutoUpdate = false;
}

function createChamferedPrismGeometry(
  halfW: number,
  halfD: number,
  height: number,
  chamfer: number
): THREE.BufferGeometry {
  const c = Math.min(chamfer, halfW * 0.45, halfD * 0.45);
  const shape = new THREE.Shape();
  shape.moveTo(-halfW + c, -halfD);
  shape.lineTo(halfW - c, -halfD);
  shape.lineTo(halfW, -halfD + c);
  shape.lineTo(halfW, halfD - c);
  shape.lineTo(halfW - c, halfD);
  shape.lineTo(-halfW + c, halfD);
  shape.lineTo(-halfW, halfD - c);
  shape.lineTo(-halfW, -halfD + c);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: height,
    bevelEnabled: true,
    bevelThickness: 0.12,
    bevelSize: 0.1,
    bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createDroneChassisGeometry(): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(0.95, 0);
  shape.lineTo(0.2, 0.56);
  shape.lineTo(-0.55, 0.82);
  shape.lineTo(-0.78, 0.46);
  shape.lineTo(-0.58, 0.18);
  shape.lineTo(-0.58, -0.18);
  shape.lineTo(-0.78, -0.46);
  shape.lineTo(-0.55, -0.82);
  shape.lineTo(0.2, -0.56);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: 0.28,
    bevelEnabled: true,
    bevelThickness: 0.08,
    bevelSize: 0.06,
    bevelSegments: 2,
  });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -0.14, 0);
  geo.computeVertexNormals();
  return geo;
}

export class ArenaRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly canvas: HTMLCanvasElement;
  readonly renderTier: RenderTier;

  private readonly config: GameConfig;
  private disposed = false;
  private readonly accentColor: THREE.Color;
  private readonly glowTexture: THREE.CanvasTexture;
  private readonly raycaster = new THREE.Raycaster();
  private readonly aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -0.85);
  private readonly intersectPoint = new THREE.Vector3();

  // Player visuals
  private readonly playerRoot = new THREE.Group();
  private readonly playerBody = new THREE.Group();
  private readonly playerHullMat: THREE.MeshStandardMaterial;
  private readonly playerCanopyMat: THREE.MeshStandardMaterial;
  private readonly playerReactorRing: THREE.Mesh;
  private readonly playerReactorMat: THREE.MeshStandardMaterial;
  private readonly playerLeftGun: THREE.Mesh;
  private readonly playerRightGun: THREE.Mesh;
  private readonly playerThrusterL: THREE.Mesh;
  private readonly playerThrusterR: THREE.Mesh;
  private readonly playerGroundRing: THREE.Mesh;
  private readonly playerLight: THREE.PointLight;
  private readonly reticleGroup = new THREE.Group();
  private readonly reticleOuter: THREE.Mesh;
  private readonly aimTetherLine: THREE.Line;
  private readonly aimTetherPositions: Float32Array;

  // Dynamic entity pools/maps
  private readonly enemyVisuals = new Map<number, EnemyVisual>();
  private readonly projectileVisuals = new Map<number, ProjectileVisual>();
  private readonly pickupVisuals = new Map<number, PickupVisual>();
  private readonly portalVisuals: PortalVisual[] = [];

  // Shared geometries for smooth draw calls & zero runtime geometry churn
  private readonly chaserCoreGeo = new THREE.OctahedronGeometry(0.56, 0);
  private readonly chaserFinGeo = new THREE.BoxGeometry(0.86, 0.14, 0.24);
  private readonly straferCoreGeo = new THREE.SphereGeometry(0.46, 14, 12);
  private readonly straferGimbalGeo = new THREE.TorusGeometry(0.76, 0.13, 8, 6);
  private readonly straferProngGeo = new THREE.BoxGeometry(0.68, 0.15, 0.16);
  private readonly splitterCoreGeo = new THREE.IcosahedronGeometry(0.95, 0);
  private readonly splitterShieldGeo = new THREE.BoxGeometry(0.24, 0.68, 0.88);
  private readonly threatRingGeo = new THREE.RingGeometry(0.72, 0.88, 24);
  private readonly playerBoltGeo = new THREE.CapsuleGeometry(0.11, 0.72, 4, 8);
  private readonly enemyOrbGeo = new THREE.IcosahedronGeometry(0.32, 1);
  private readonly enemyOrbRingGeo = new THREE.TorusGeometry(0.45, 0.045, 6, 16);
  private readonly chargeSphereGeo = new THREE.SphereGeometry(0.18, 10, 10);
  private readonly healthBarAGeo = new THREE.BoxGeometry(0.66, 0.22, 0.22);
  private readonly healthBarBGeo = new THREE.BoxGeometry(0.22, 0.66, 0.22);
  private readonly overdriveCrystalGeo = new THREE.OctahedronGeometry(0.42, 0);
  private readonly pickupRingAGeo = new THREE.TorusGeometry(0.62, 0.04, 6, 20);
  private readonly pickupRingBGeo = new THREE.RingGeometry(0.55, 0.72, 24);

  // VFX systems
  private readonly particleMesh: THREE.InstancedMesh;
  private readonly particles: Particle[] = [];
  private particleCursor = 0;
  private readonly dummyObj = new THREE.Object3D();
  private readonly shockwaves: Shockwave[] = [];
  private readonly burstLights: BurstLight[] = [];
  private readonly cornerBeacons: THREE.Mesh[] = [];
  private readonly subGrid: THREE.Group;

  // Camera state
  private readonly camCurrentPos = new THREE.Vector3(0, 23.8, 17.8);
  private readonly camCurrentLook = new THREE.Vector3(0, 0.2, -0.4);
  private shakeStrength = 0;
  private thrusterEmitAcc = 0;
  private animTime = 0;
  private readonly rendererName: string;

  constructor(container: HTMLElement, config: GameConfig, renderTier: RenderTier = resolveRenderTier()) {
    this.config = config;
    this.renderTier = renderTier;
    this.accentColor = new THREE.Color(config.accentColor);

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.renderTier.antialias,
      powerPreference: 'high-performance',
      alpha: false,
    });
    this.renderer.setPixelRatio(
      clampPixelRatio(typeof window !== 'undefined' ? window.devicePixelRatio : 1, this.renderTier)
    );
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.renderTier.shadowMapType;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.22;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.canvas = this.renderer.domElement;
    this.canvas.style.display = 'block';
    this.canvas.style.width = '100%';
    this.canvas.style.height = '100%';
    container.appendChild(this.canvas);

    this.rendererName = this.detectRendererName();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#060914');
    this.scene.fog = new THREE.FogExp2('#070b18', 0.0135);

    const aspect = (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight);
    this.camera = new THREE.PerspectiveCamera(
      resolveCameraFov(BASE_CAMERA_FOV, aspect),
      aspect,
      0.5,
      160
    );
    this.camera.position.copy(this.camCurrentPos);
    this.camera.lookAt(this.camCurrentLook);

    this.glowTexture = createGlowSpriteTexture();
    this.playerBoltGeo.rotateZ(Math.PI / 2);

    // Lighting setup
    this.setupLights();

    // Arena architecture
    this.subGrid = this.buildArena();

    // Player hover-drone
    const playerParts = this.buildPlayerDrone();
    this.playerHullMat = playerParts.hullMat;
    this.playerCanopyMat = playerParts.canopyMat;
    this.playerReactorRing = playerParts.reactorRing;
    this.playerReactorMat = playerParts.reactorMat;
    this.playerLeftGun = playerParts.leftGun;
    this.playerRightGun = playerParts.rightGun;
    this.playerThrusterL = playerParts.thrusterL;
    this.playerThrusterR = playerParts.thrusterR;
    this.playerGroundRing = playerParts.groundRing;
    this.playerLight = playerParts.light;

    // 3D Ground aim reticle & tether line
    const reticleParts = this.buildReticle();
    this.reticleOuter = reticleParts.outer;
    this.aimTetherLine = reticleParts.tetherLine;
    this.aimTetherPositions = reticleParts.tetherPositions;

    // Instanced particle system (single draw call for up to 320 3D shards/sparks)
    const particleGeo = new THREE.OctahedronGeometry(0.18, 0);
    const particleMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      toneMapped: false,
    });
    this.particleMesh = new THREE.InstancedMesh(particleGeo, particleMat, MAX_PARTICLES);
    this.particleMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.particleMesh.frustumCulled = false;
    this.scene.add(this.particleMesh);

    const zeroMatrix = new THREE.Matrix4().makeScale(0, 0, 0);
    const defaultCol = new THREE.Color(0xffffff);
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      this.particles.push({
        active: false,
        x: 0,
        y: -10,
        z: 0,
        vx: 0,
        vy: 0,
        vz: 0,
        rx: 0,
        ry: 0,
        rz: 0,
        vrx: 0,
        vry: 0,
        scale: 0,
        age: 0,
        maxAge: 1,
        gravity: 0,
        color: new THREE.Color(0xffffff),
      });
      this.particleMesh.setMatrixAt(i, zeroMatrix);
      this.particleMesh.setColorAt(i, defaultCol);
    }
    this.particleMesh.instanceMatrix.needsUpdate = true;
    if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;

    // Floor shockwave ring pool
    const ringGeo = new THREE.RingGeometry(0.75, 1.0, 32);
    ringGeo.rotateX(-Math.PI / 2);
    for (let i = 0; i < MAX_SHOCKWAVES; i += 1) {
      const mat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(ringGeo, mat);
      mesh.visible = false;
      mesh.position.y = 0.08;
      this.scene.add(mesh);
      this.shockwaves.push({
        active: false,
        mesh,
        material: mat,
        age: 0,
        maxAge: 0.4,
        startScale: 0.5,
        endScale: 3.5,
      });
    }

    // Dynamic burst point lights (2 pooled lights for muzzle flashes & explosions)
    for (let i = 0; i < 2; i += 1) {
      const light = new THREE.PointLight(this.accentColor, 0, 14, 1.6);
      light.position.set(0, 1.4, 0);
      this.scene.add(light);
      this.burstLights.push({ light, intensity: 0, decay: 14 });
    }
  }

  private detectRendererName(): string {
    try {
      const gl = this.renderer.getContext();
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      if (dbg) {
        const unmasked = gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL);
        if (typeof unmasked === 'string' && unmasked) return unmasked;
      }
      const fallback = gl.getParameter(gl.RENDERER);
      return typeof fallback === 'string' ? fallback : 'WebGL';
    } catch {
      return 'WebGL';
    }
  }

  getRendererName(): string {
    return this.rendererName;
  }

  private setupLights(): void {
    const hemi = new THREE.HemisphereLight('#62a8ff', '#1c1132', 1.05);
    this.scene.add(hemi);

    const keyDir = new THREE.DirectionalLight('#e2f1ff', 2.05);
    keyDir.position.set(16, 28, 14);
    keyDir.castShadow = true;
    keyDir.shadow.mapSize.set(this.renderTier.shadowMapSize, this.renderTier.shadowMapSize);
    keyDir.shadow.camera.near = 6;
    keyDir.shadow.camera.far = 75;
    keyDir.shadow.camera.left = -24;
    keyDir.shadow.camera.right = 24;
    keyDir.shadow.camera.top = 18;
    keyDir.shadow.camera.bottom = -18;
    keyDir.shadow.bias = -0.0005;
    this.scene.add(keyDir);

    const rimDir = new THREE.DirectionalLight('#ff3b8d', 0.85);
    rimDir.position.set(-20, 14, -18);
    this.scene.add(rimDir);

    const accentFill = new THREE.DirectionalLight(this.accentColor, 0.45);
    accentFill.position.set(0, 10, -24);
    this.scene.add(accentFill);
  }

  private buildArena(): THREE.Group {
    const floorTextures = createArenaFloorTextures(this.config.accentColor);
    const armorTextures = createArmorTextures(this.config.accentColor, '#f43f5e');

    // Main obsidian tiled floor
    const floorGeo = new THREE.PlaneGeometry(ARENA.halfWidth * 2, ARENA.halfDepth * 2);
    floorGeo.rotateX(-Math.PI / 2);
    const floorMat = new THREE.MeshStandardMaterial({
      map: floorTextures.map,
      roughnessMap: floorTextures.roughnessMap,
      emissiveMap: floorTextures.emissiveMap,
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.72,
      roughness: 0.55,
      metalness: 0.35,
    });
    const floor = new THREE.Mesh(floorGeo, floorMat);
    floor.receiveShadow = true;
    freezeStaticObject(floor);
    this.scene.add(floor);

    // Arena deck substructure plinth
    const plinthGeo = new THREE.BoxGeometry(ARENA.halfWidth * 2 + 2.2, 2.2, ARENA.halfDepth * 2 + 2.2);
    const plinthMat = new THREE.MeshStandardMaterial({
      color: '#090e1d',
      roughness: 0.7,
      metalness: 0.5,
    });
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.y = -1.14;
    freezeStaticObject(plinth);
    this.scene.add(plinth);

    // Glowing arena tactical floor markings
    const centerRingMat = new THREE.MeshBasicMaterial({
      color: this.accentColor,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerRing = new THREE.Mesh(new THREE.RingGeometry(3.15, 3.32, 64), centerRingMat);
    innerRing.rotation.x = -Math.PI / 2;
    innerRing.position.y = 0.025;
    freezeStaticObject(innerRing);
    this.scene.add(innerRing);

    const outerRing = new THREE.Mesh(
      new THREE.RingGeometry(6.8, 6.92, 64),
      new THREE.MeshBasicMaterial({
        color: '#a855f7',
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    outerRing.rotation.x = -Math.PI / 2;
    outerRing.position.y = 0.022;
    freezeStaticObject(outerRing);
    this.scene.add(outerRing);

    // Deep atmospheric outer void grid below deck
    const subGridGroup = new THREE.Group();
    const gridHelper = new THREE.GridHelper(130, 44, 0x3b1d6a, 0x162144);
    gridHelper.position.y = -3.4;
    const gridMats = Array.isArray(gridHelper.material) ? gridHelper.material : [gridHelper.material];
    for (const m of gridMats) {
      m.transparent = true;
      m.opacity = 0.45;
    }
    subGridGroup.add(gridHelper);
    this.scene.add(subGridGroup);

    // Chamfered perimeter walls
    const wallMat = new THREE.MeshStandardMaterial({
      map: armorTextures.map,
      emissiveMap: armorTextures.emissiveMap,
      emissive: new THREE.Color('#ffffff'),
      emissiveIntensity: 0.55,
      roughness: 0.42,
      metalness: 0.62,
    });

    const neonRailMat = new THREE.MeshStandardMaterial({
      color: this.accentColor,
      emissive: this.accentColor,
      emissiveIntensity: 2.0,
      roughness: 0.2,
      metalness: 0.2,
    });

    const hw = ARENA.halfWidth;
    const hd = ARENA.halfDepth;
    const wt = ARENA.wallThickness;
    const wh = ARENA.wallHeight;

    const wallSpecs = [
      { x: 0, z: -hd - wt / 2, w: hw * 2 + wt * 2, d: wt },
      { x: 0, z: hd + wt / 2, w: hw * 2 + wt * 2, d: wt },
      { x: -hw - wt / 2, z: 0, w: wt, d: hd * 2 },
      { x: hw + wt / 2, z: 0, w: wt, d: hd * 2 },
    ];

    for (const ws of wallSpecs) {
      const geo = createChamferedPrismGeometry(ws.w / 2, ws.d / 2, wh, 0.22);
      const wall = new THREE.Mesh(geo, wallMat);
      wall.position.set(ws.x, 0, ws.z);
      wall.castShadow = true;
      wall.receiveShadow = true;
      freezeStaticObject(wall);
      this.scene.add(wall);

      const railGeo = new THREE.BoxGeometry(
        ws.w > ws.d ? ws.w - 0.6 : 0.16,
        0.12,
        ws.d > ws.w ? ws.d - 0.6 : 0.16
      );
      const rail = new THREE.Mesh(railGeo, neonRailMat);
      rail.position.set(ws.x, wh + 0.16, ws.z);
      freezeStaticObject(rail);
      this.scene.add(rail);
    }

    // 4 Corner beacon towers
    const cornerCoords = [
      [-hw - 0.5, -hd - 0.5],
      [hw + 0.5, -hd - 0.5],
      [-hw - 0.5, hd + 0.5],
      [hw + 0.5, hd + 0.5],
    ];
    const towerGeo = createChamferedPrismGeometry(0.95, 0.95, wh + 1.15, 0.28);
    const beaconGeo = new THREE.OctahedronGeometry(0.42, 0);
    const beaconMat = new THREE.MeshStandardMaterial({
      color: '#f43f5e',
      emissive: '#f43f5e',
      emissiveIntensity: 2.2,
      roughness: 0.15,
      metalness: 0.2,
    });
    for (const [cx, cz] of cornerCoords) {
      const tower = new THREE.Mesh(towerGeo, wallMat);
      tower.position.set(cx, 0, cz);
      tower.castShadow = true;
      tower.receiveShadow = true;
      freezeStaticObject(tower);
      this.scene.add(tower);

      const beacon = new THREE.Mesh(beaconGeo, beaconMat);
      beacon.position.set(cx, wh + 1.85, cz);
      this.scene.add(beacon);
      this.cornerBeacons.push(beacon);
    }

    // 4 Chamfered tactical cover pillars
    const pillarCapMat = new THREE.MeshStandardMaterial({
      color: '#1b2848',
      emissive: this.accentColor,
      emissiveIntensity: 0.45,
      roughness: 0.35,
      metalness: 0.72,
    });
    const baseTrimMat = new THREE.MeshBasicMaterial({
      color: this.accentColor,
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    for (const p of ARENA.pillars) {
      const pGeo = createChamferedPrismGeometry(p.halfW, p.halfD, p.height, 0.36);
      const pillar = new THREE.Mesh(pGeo, wallMat);
      pillar.position.set(p.x, 0, p.z);
      pillar.castShadow = true;
      pillar.receiveShadow = true;
      freezeStaticObject(pillar);
      this.scene.add(pillar);

      const capGeo = createChamferedPrismGeometry(p.halfW * 0.72, p.halfD * 0.72, 0.22, 0.2);
      const cap = new THREE.Mesh(capGeo, pillarCapMat);
      cap.position.set(p.x, p.height + 0.1, p.z);
      cap.castShadow = true;
      freezeStaticObject(cap);
      this.scene.add(cap);

      const glowCap = new THREE.Mesh(
        new THREE.RingGeometry(0.45, 0.68, 8),
        new THREE.MeshBasicMaterial({
          color: this.accentColor,
          side: THREE.DoubleSide,
          transparent: true,
          opacity: 0.85,
        })
      );
      glowCap.rotation.x = -Math.PI / 2;
      glowCap.position.set(p.x, p.height + 0.45, p.z);
      freezeStaticObject(glowCap);
      this.scene.add(glowCap);

      const baseTrim = new THREE.Mesh(
        new THREE.RingGeometry(p.halfW * 1.28, p.halfW * 1.42, 4),
        baseTrimMat
      );
      baseTrim.rotation.x = -Math.PI / 2;
      baseTrim.rotation.z = Math.PI / 4;
      baseTrim.position.set(p.x, 0.03, p.z);
      freezeStaticObject(baseTrim);
      this.scene.add(baseTrim);
    }

    // 8 Glowing perimeter spawn portals
    const frameMat = new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.35,
      metalness: 0.78,
    });
    const postGeo = new THREE.BoxGeometry(0.32, 2.5, 0.44);
    const lintelGeo = new THREE.BoxGeometry(2.7, 0.32, 0.48);
    const gateGeo = new THREE.PlaneGeometry(2.2, 2.0);
    const beamGeo = new THREE.CylinderGeometry(0.18, 0.92, 6.2, 16, 1, true);

    for (const portal of ARENA.portals) {
      const group = new THREE.Group();
      group.position.set(portal.x, 0, portal.z);
      const rotY = Math.atan2(portal.normalX, portal.normalZ);
      group.rotation.y = rotY;

      const leftPost = new THREE.Mesh(postGeo, frameMat);
      leftPost.position.set(-1.18, 1.25, 0);
      leftPost.castShadow = true;
      freezeStaticObject(leftPost);
      group.add(leftPost);

      const rightPost = new THREE.Mesh(postGeo, frameMat);
      rightPost.position.set(1.18, 1.25, 0);
      rightPost.castShadow = true;
      freezeStaticObject(rightPost);
      group.add(rightPost);

      const lintel = new THREE.Mesh(lintelGeo, frameMat);
      lintel.position.set(0, 2.45, 0);
      freezeStaticObject(lintel);
      group.add(lintel);

      const gateMat = new THREE.MeshBasicMaterial({
        color: '#f43f5e',
        transparent: true,
        opacity: 0.48,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const gate = new THREE.Mesh(gateGeo, gateMat);
      gate.position.set(0, 1.15, 0.05);
      freezeStaticObject(gate);
      group.add(gate);

      const beamMat = new THREE.MeshBasicMaterial({
        color: '#fb7185',
        transparent: true,
        opacity: 0,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      });
      const beamMesh = new THREE.Mesh(beamGeo, beamMat);
      beamMesh.position.set(0, 3.1, 0.65);
      beamMesh.visible = false;
      group.add(beamMesh);

      freezeStaticObject(group);
      this.scene.add(group);
      this.portalVisuals.push({ gateMat, beamMesh, beamMat });
    }

    return subGridGroup;
  }

  private buildPlayerDrone() {
    this.playerRoot.position.set(0, 0, 1.2);
    this.scene.add(this.playerRoot);
    this.playerRoot.add(this.playerBody);

    const hullMat = new THREE.MeshStandardMaterial({
      color: '#cbd5e1',
      emissive: '#0c2338',
      emissiveIntensity: 0.35,
      roughness: 0.28,
      metalness: 0.72,
    });

    const trimMat = new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.4,
      metalness: 0.8,
    });

    const canopyMat = new THREE.MeshStandardMaterial({
      color: this.accentColor,
      emissive: this.accentColor,
      emissiveIntensity: 2.2,
      roughness: 0.12,
      metalness: 0.1,
    });

    // Main swept delta chassis (forward = +X)
    const chassis = new THREE.Mesh(createDroneChassisGeometry(), hullMat);
    chassis.position.y = 0.82;
    chassis.castShadow = true;
    chassis.receiveShadow = true;
    this.playerBody.add(chassis);

    // Armored dorsal spine
    const spine = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.18, 0.36), trimMat);
    spine.position.set(-0.08, 1.02, 0);
    spine.castShadow = true;
    this.playerBody.add(spine);

    // Glowing cockpit canopy visor
    const canopy = new THREE.Mesh(new THREE.OctahedronGeometry(0.29, 1), canopyMat);
    canopy.scale.set(1.45, 0.65, 0.92);
    canopy.position.set(0.24, 1.06, 0);
    this.playerBody.add(canopy);

    // Spinning dorsal reactor ring
    const reactorMat = new THREE.MeshStandardMaterial({
      color: this.accentColor,
      emissive: this.accentColor,
      emissiveIntensity: 2.0,
      roughness: 0.2,
      metalness: 0.3,
    });
    const reactorRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.045, 8, 20), reactorMat);
    reactorRing.rotation.x = Math.PI / 2;
    reactorRing.position.set(-0.24, 1.16, 0);
    this.playerBody.add(reactorRing);

    // Twin wing-mounted laser cannons
    const gunGeo = new THREE.CylinderGeometry(0.065, 0.085, 0.78, 8);
    gunGeo.rotateZ(Math.PI / 2);
    const leftGun = new THREE.Mesh(gunGeo, trimMat);
    leftGun.position.set(0.45, 0.78, -0.44);
    leftGun.castShadow = true;
    this.playerBody.add(leftGun);

    const rightGun = new THREE.Mesh(gunGeo, trimMat);
    rightGun.position.set(0.45, 0.78, 0.44);
    rightGun.castShadow = true;
    this.playerBody.add(rightGun);

    // Glowing gun tips
    const tipGeo = new THREE.SphereGeometry(0.075, 8, 8);
    const leftTip = new THREE.Mesh(tipGeo, canopyMat);
    leftTip.position.set(0.38, 0, 0);
    leftGun.add(leftTip);
    const rightTip = new THREE.Mesh(tipGeo, canopyMat);
    rightTip.position.set(0.38, 0, 0);
    rightGun.add(rightTip);

    // Twin rear plasma thruster cones
    const thrusterGeo = new THREE.ConeGeometry(0.14, 0.56, 8);
    thrusterGeo.rotateZ(Math.PI / 2);
    const thrusterMat = new THREE.MeshBasicMaterial({
      color: '#38bdf8',
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const thrusterL = new THREE.Mesh(thrusterGeo, thrusterMat);
    thrusterL.position.set(-0.88, 0.8, -0.26);
    this.playerBody.add(thrusterL);

    const thrusterR = new THREE.Mesh(thrusterGeo, thrusterMat);
    thrusterR.position.set(-0.88, 0.8, 0.26);
    this.playerBody.add(thrusterR);

    // Ground hover ring
    const groundRingMat = new THREE.MeshBasicMaterial({
      color: this.accentColor,
      transparent: true,
      opacity: 0.72,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const groundRing = new THREE.Mesh(new THREE.RingGeometry(0.76, 0.92, 32), groundRingMat);
    groundRing.rotation.x = -Math.PI / 2;
    groundRing.position.y = 0.05;
    this.playerRoot.add(groundRing);

    // Forward direction chevron on ground ring
    const chevronGeo = new THREE.ConeGeometry(0.16, 0.34, 3);
    chevronGeo.rotateZ(-Math.PI / 2);
    const chevron = new THREE.Mesh(chevronGeo, groundRingMat);
    chevron.position.set(1.16, 0.06, 0);
    this.playerBody.add(chevron);

    // Dynamic hover light illuminating obsidian floor
    const light = new THREE.PointLight(this.accentColor, 3.2, 11, 1.5);
    light.position.set(0, 1.35, 0);
    this.playerRoot.add(light);

    return {
      hullMat,
      canopyMat,
      reactorRing,
      reactorMat,
      leftGun,
      rightGun,
      thrusterL,
      thrusterR,
      groundRing,
      light,
    };
  }

  private buildReticle() {
    const outerMat = new THREE.MeshBasicMaterial({
      color: this.accentColor,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const outer = new THREE.Mesh(new THREE.RingGeometry(0.46, 0.58, 24), outerMat);
    outer.rotation.x = -Math.PI / 2;
    outer.position.y = 0.07;
    this.reticleGroup.add(outer);

    const dot = new THREE.Mesh(new THREE.CircleGeometry(0.11, 12), outerMat);
    dot.rotation.x = -Math.PI / 2;
    dot.position.y = 0.08;
    this.reticleGroup.add(dot);

    this.scene.add(this.reticleGroup);

    const tetherPositions = new Float32Array(6);
    const tetherGeo = new THREE.BufferGeometry();
    tetherGeo.setAttribute('position', new THREE.BufferAttribute(tetherPositions, 3));
    const tetherLine = new THREE.Line(
      tetherGeo,
      new THREE.LineBasicMaterial({
        color: this.accentColor,
        transparent: true,
        opacity: 0.28,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    tetherLine.frustumCulled = false;
    this.scene.add(tetherLine);

    return { outer, tetherLine, tetherPositions };
  }

  private createEnemyVisual(enemy: EnemyEntity): EnemyVisual {
    const group = new THREE.Group();
    const orbitPart = new THREE.Group();
    group.add(orbitPart);

    let coreMesh: THREE.Mesh;
    let coreMaterial: THREE.MeshStandardMaterial;
    let baseEmissive: THREE.Color;
    let baseEmissiveIntensity: number;
    let chargePart: THREE.Mesh | undefined;

    if (enemy.kind === 'chaser') {
      baseEmissive = new THREE.Color('#ff2255');
      baseEmissiveIntensity = 1.65;
      coreMaterial = new THREE.MeshStandardMaterial({
        color: '#2a0c18',
        emissive: baseEmissive.clone(),
        emissiveIntensity: baseEmissiveIntensity,
        roughness: 0.26,
        metalness: 0.65,
      });
      coreMesh = new THREE.Mesh(this.chaserCoreGeo, coreMaterial);
      coreMesh.scale.set(1.42, 0.72, 0.92);
      coreMesh.position.y = 0.85;
      coreMesh.castShadow = true;
      group.add(coreMesh);

      const bladeMat = new THREE.MeshStandardMaterial({
        color: '#fb7185',
        emissive: '#e11d48',
        emissiveIntensity: 1.5,
        roughness: 0.25,
        metalness: 0.5,
      });
      const finAngles = [0, (Math.PI * 2) / 3, (Math.PI * 4) / 3];
      for (const a of finAngles) {
        const fin = new THREE.Mesh(this.chaserFinGeo, bladeMat);
        fin.position.set(-0.18, 0.85 + Math.sin(a) * 0.24, Math.cos(a) * 0.42);
        fin.rotation.y = a * 0.25;
        fin.castShadow = true;
        orbitPart.add(fin);
      }

      const ring = new THREE.Mesh(
        this.threatRingGeo,
        new THREE.MeshBasicMaterial({
          color: '#ff2e5f',
          transparent: true,
          opacity: 0.45,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.04;
      group.add(ring);
    } else if (enemy.kind === 'strafer') {
      baseEmissive = new THREE.Color('#f59e0b');
      baseEmissiveIntensity = 1.9;
      coreMaterial = new THREE.MeshStandardMaterial({
        color: '#fef08a',
        emissive: baseEmissive.clone(),
        emissiveIntensity: baseEmissiveIntensity,
        roughness: 0.18,
        metalness: 0.25,
      });
      coreMesh = new THREE.Mesh(this.straferCoreGeo, coreMaterial);
      coreMesh.position.y = 0.96;
      coreMesh.castShadow = true;
      group.add(coreMesh);

      const armorMat = new THREE.MeshStandardMaterial({
        color: '#312316',
        emissive: '#b45309',
        emissiveIntensity: 0.55,
        roughness: 0.35,
        metalness: 0.78,
      });
      const gimbal = new THREE.Mesh(this.straferGimbalGeo, armorMat);
      gimbal.rotation.x = Math.PI / 2;
      gimbal.position.y = 0.96;
      gimbal.castShadow = true;
      orbitPart.add(gimbal);

      const prongL = new THREE.Mesh(this.straferProngGeo, armorMat);
      prongL.position.set(0.68, 0.96, -0.34);
      prongL.castShadow = true;
      group.add(prongL);

      const prongR = new THREE.Mesh(this.straferProngGeo, armorMat);
      prongR.position.set(0.68, 0.96, 0.34);
      prongR.castShadow = true;
      group.add(prongR);

      chargePart = new THREE.Mesh(
        this.chargeSphereGeo,
        new THREE.MeshBasicMaterial({
          color: '#fff7ed',
          transparent: true,
          opacity: 0.2,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      chargePart.position.set(0.95, 0.96, 0);
      group.add(chargePart);

      const ring = new THREE.Mesh(
        this.threatRingGeo,
        new THREE.MeshBasicMaterial({
          color: '#f59e0b',
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      ring.scale.setScalar(1.25);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.04;
      group.add(ring);
    } else {
      baseEmissive = new THREE.Color('#c026d3');
      baseEmissiveIntensity = 1.65;
      coreMaterial = new THREE.MeshStandardMaterial({
        color: '#26123c',
        emissive: baseEmissive.clone(),
        emissiveIntensity: baseEmissiveIntensity,
        roughness: 0.28,
        metalness: 0.65,
      });
      coreMesh = new THREE.Mesh(this.splitterCoreGeo, coreMaterial);
      coreMesh.position.y = 1.15;
      coreMesh.castShadow = true;
      group.add(coreMesh);

      const shieldMat = new THREE.MeshStandardMaterial({
        color: '#1e1b38',
        emissive: '#a855f7',
        emissiveIntensity: 0.85,
        roughness: 0.3,
        metalness: 0.8,
      });
      for (let i = 0; i < 3; i += 1) {
        const a = (i * Math.PI * 2) / 3;
        const shield = new THREE.Mesh(this.splitterShieldGeo, shieldMat);
        shield.position.set(Math.cos(a) * 1.24, 1.15, Math.sin(a) * 1.24);
        shield.rotation.y = -a;
        shield.castShadow = true;
        orbitPart.add(shield);
      }

      const ring = new THREE.Mesh(
        this.threatRingGeo,
        new THREE.MeshBasicMaterial({
          color: '#d946ef',
          transparent: true,
          opacity: 0.58,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      ring.scale.setScalar(1.72);
      ring.rotation.x = -Math.PI / 2;
      ring.position.y = 0.045;
      group.add(ring);
    }

    if (enemy.isSplitChild) {
      group.scale.setScalar(0.75);
    }

    this.scene.add(group);
    return {
      group,
      kind: enemy.kind,
      coreMesh,
      coreMaterial,
      baseEmissive,
      baseEmissiveIntensity,
      orbitPart,
      chargePart,
    };
  }

  private createProjectileVisual(proj: ProjectileEntity): ProjectileVisual {
    const group = new THREE.Group();
    if (proj.owner === 'player') {
      const boltColor = proj.overdrive ? '#facc15' : this.config.accentColor;
      const coreMesh = new THREE.Mesh(
        this.playerBoltGeo,
        new THREE.MeshBasicMaterial({
          color: proj.overdrive ? '#fef9c3' : '#e0faff',
          toneMapped: false,
        })
      );
      coreMesh.position.y = 0.84;
      group.add(coreMesh);

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: boltColor,
          transparent: true,
          opacity: 0.95,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      halo.position.y = 0.84;
      halo.scale.set(1.55, 1.55, 1);
      group.add(halo);

      this.scene.add(group);
      return {
        group,
        owner: 'player',
        overdrive: proj.overdrive,
        coreMesh,
        halo,
      };
    } else {
      const coreMesh = new THREE.Mesh(
        this.enemyOrbGeo,
        new THREE.MeshBasicMaterial({
          color: '#fde68a',
          toneMapped: false,
        })
      );
      coreMesh.position.y = 0.88;
      group.add(coreMesh);

      const ringMesh = new THREE.Mesh(
        this.enemyOrbRingGeo,
        new THREE.MeshBasicMaterial({
          color: '#fb923c',
          toneMapped: false,
        })
      );
      ringMesh.position.y = 0.88;
      group.add(ringMesh);

      const halo = new THREE.Sprite(
        new THREE.SpriteMaterial({
          map: this.glowTexture,
          color: '#f97316',
          transparent: true,
          opacity: 0.9,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
      );
      halo.position.y = 0.88;
      halo.scale.set(1.75, 1.75, 1);
      group.add(halo);

      this.scene.add(group);
      return {
        group,
        owner: 'enemy',
        overdrive: false,
        coreMesh,
        ringMesh,
        halo,
      };
    }
  }

  private createPickupVisual(pickup: PickupEntity): PickupVisual {
    const group = new THREE.Group();
    const isHealth = pickup.kind === 'health';
    const primaryHex = isHealth ? '#10b981' : '#facc15';
    const secondaryHex = isHealth ? '#6ee7b7' : this.config.accentColor;

    const core = new THREE.Group();
    core.position.y = 0.92;
    const coreMat = new THREE.MeshStandardMaterial({
      color: secondaryHex,
      emissive: primaryHex,
      emissiveIntensity: 2.2,
      roughness: 0.15,
      metalness: 0.25,
    });

    if (isHealth) {
      const barA = new THREE.Mesh(this.healthBarAGeo, coreMat);
      const barB = new THREE.Mesh(this.healthBarBGeo, coreMat);
      core.add(barA, barB);
    } else {
      const crystal = new THREE.Mesh(this.overdriveCrystalGeo, coreMat);
      core.add(crystal);
    }
    group.add(core);

    const ringMat = new THREE.MeshBasicMaterial({
      color: primaryHex,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const ringA = new THREE.Mesh(this.pickupRingAGeo, ringMat);
    ringA.position.y = 0.92;
    group.add(ringA);

    const ringB = new THREE.Mesh(this.pickupRingBGeo, ringMat);
    ringB.rotation.x = -Math.PI / 2;
    ringB.position.y = 0.05;
    group.add(ringB);

    const halo = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTexture,
        color: primaryHex,
        transparent: true,
        opacity: 0.65,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
    );
    halo.position.y = 0.92;
    halo.scale.set(2.1, 2.1, 1);
    group.add(halo);

    this.scene.add(group);
    return { group, kind: pickup.kind, core, ringA, ringB };
  }

  private disposeGroupMaterials(root: THREE.Object3D): void {
    const disposed = new Set<THREE.Material>();
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh || obj instanceof THREE.Sprite) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (m && !disposed.has(m)) {
            disposed.add(m);
            m.dispose();
          }
        }
      }
    });
  }

  private emitParticles(
    x: number,
    y: number,
    z: number,
    count: number,
    colorHex: string,
    speedMin: number,
    speedMax: number,
    scale: number,
    maxAge: number,
    gravity = 16
  ): void {
    const col = new THREE.Color(colorHex);
    for (let i = 0; i < count; i += 1) {
      const p = this.particles[this.particleCursor];
      this.particleCursor = (this.particleCursor + 1) % MAX_PARTICLES;

      const theta = Math.random() * Math.PI * 2;
      const spd = speedMin + Math.random() * (speedMax - speedMin);
      p.active = true;
      p.x = x + (Math.random() - 0.5) * 0.25;
      p.y = y + (Math.random() - 0.5) * 0.2;
      p.z = z + (Math.random() - 0.5) * 0.25;
      p.vx = Math.cos(theta) * spd;
      p.vy = 1.6 + Math.random() * (speedMax * 0.55);
      p.vz = Math.sin(theta) * spd;
      p.rx = Math.random() * Math.PI;
      p.ry = Math.random() * Math.PI;
      p.rz = Math.random() * Math.PI;
      p.vrx = (Math.random() - 0.5) * 14;
      p.vry = (Math.random() - 0.5) * 14;
      p.scale = scale * (0.65 + Math.random() * 0.7);
      p.age = 0;
      p.maxAge = maxAge * (0.75 + Math.random() * 0.45);
      p.gravity = gravity;
      p.color.copy(col);
    }
  }

  private spawnShockwave(x: number, z: number, colorHex: string, startScale: number, endScale: number, maxAge: number): void {
    const slot = this.shockwaves.find((s) => !s.active) ?? this.shockwaves[0];
    slot.active = true;
    slot.age = 0;
    slot.maxAge = maxAge;
    slot.startScale = startScale;
    slot.endScale = endScale;
    slot.material.color.set(colorHex);
    slot.material.opacity = 0.9;
    slot.mesh.position.set(x, 0.08, z);
    slot.mesh.scale.setScalar(startScale);
    slot.mesh.visible = true;
  }

  private triggerBurstLight(x: number, z: number, colorHex: string, intensity: number, decay = 18): void {
    const slot = this.burstLights[0].intensity <= this.burstLights[1].intensity ? this.burstLights[0] : this.burstLights[1];
    slot.light.position.set(x, 1.45, z);
    slot.light.color.set(colorHex);
    slot.intensity = intensity;
    slot.decay = decay;
    slot.light.intensity = intensity;
  }

  private processEvents(events: readonly SimEvent[]): void {
    for (const ev of events) {
      switch (ev.type) {
        case 'shot': {
          const color = ev.overdrive ? '#facc15' : this.config.accentColor;
          this.emitParticles(ev.x, 0.85, ev.z, ev.overdrive ? 6 : 4, color, 3.2, 8.5, 0.52, 0.22, 4);
          this.triggerBurstLight(ev.x, ev.z, color, ev.overdrive ? 4.2 : 2.8, 28);
          this.shakeStrength = Math.max(this.shakeStrength, ev.overdrive ? 0.14 : 0.08);
          break;
        }
        case 'enemyShot':
          this.emitParticles(ev.x, 0.95, ev.z, 5, '#fb923c', 2.5, 6.2, 0.55, 0.24, 3);
          break;
        case 'hit':
          this.emitParticles(ev.x, 0.9, ev.z, 7, ev.color, 4.0, 10.5, 0.62, 0.28, 12);
          this.emitParticles(ev.x, 0.9, ev.z, 4, '#ffffff', 5.0, 11.0, 0.45, 0.18, 8);
          break;
        case 'wallImpact':
          this.emitParticles(
            ev.x,
            0.85,
            ev.z,
            5,
            ev.isPlayerBolt ? this.config.accentColor : '#fb923c',
            3.0,
            8.0,
            0.46,
            0.22,
            14
          );
          break;
        case 'kill': {
          const primary =
            ev.kind === 'chaser' ? '#ff2e5f' : ev.kind === 'strafer' ? '#f59e0b' : '#c026d3';
          const count = ev.kind === 'splitter' ? 32 : 18;
          this.emitParticles(ev.x, 0.95, ev.z, count, primary, 5.0, 15.5, ev.kind === 'splitter' ? 1.15 : 0.85, 0.55, 20);
          this.emitParticles(ev.x, 0.95, ev.z, Math.floor(count * 0.45), '#fff7ed', 6.5, 16.5, 0.62, 0.34, 12);
          this.spawnShockwave(ev.x, ev.z, primary, 0.55, ev.kind === 'splitter' ? 5.2 : 3.2, 0.36);
          this.triggerBurstLight(ev.x, ev.z, primary, ev.kind === 'splitter' ? 7.5 : 5.0, 16);
          this.shakeStrength = Math.max(this.shakeStrength, ev.kind === 'splitter' ? 0.58 : 0.32);
          break;
        }
        case 'split':
          this.spawnShockwave(ev.x, ev.z, '#e879f9', 0.8, 4.6, 0.44);
          break;
        case 'dash':
          this.emitParticles(ev.x, 0.82, ev.z, 14, this.config.accentColor, 2.8, 9.0, 0.65, 0.32, 4);
          this.spawnShockwave(ev.x, ev.z, this.config.accentColor, 0.45, 2.9, 0.28);
          this.triggerBurstLight(ev.x, ev.z, this.config.accentColor, 4.8, 20);
          this.shakeStrength = Math.max(this.shakeStrength, 0.2);
          break;
        case 'playerHit':
          this.emitParticles(ev.x, 0.9, ev.z, 22, '#f43f5e', 4.5, 14.0, 0.88, 0.48, 16);
          this.spawnShockwave(ev.x, ev.z, '#f43f5e', 0.5, 4.4, 0.38);
          this.triggerBurstLight(ev.x, ev.z, '#f43f5e', 7.0, 14);
          this.shakeStrength = Math.max(this.shakeStrength, 0.68);
          break;
        case 'pickup': {
          const color = ev.kind === 'health' ? '#10b981' : '#facc15';
          this.emitParticles(ev.x, 0.9, ev.z, 16, color, 3.5, 11.0, 0.72, 0.42, 8);
          this.spawnShockwave(ev.x, ev.z, color, 0.4, 3.6, 0.34);
          this.triggerBurstLight(ev.x, ev.z, color, 5.2, 16);
          break;
        }
        case 'waveClear':
          this.spawnShockwave(0, 0, this.config.accentColor, 1.0, 18.0, 0.75);
          this.triggerBurstLight(0, 0, this.config.accentColor, 6.0, 10);
          break;
        default:
          break;
      }
    }
  }

  screenToArenaPlane(clientX: number, clientY: number): { x: number; z: number } | null {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    const ndcX = ((clientX - rect.left) / rect.width) * 2 - 1;
    const ndcY = -((clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
    const hit = this.raycaster.ray.intersectPlane(this.aimPlane, this.intersectPoint);
    if (!hit) return null;
    return { x: hit.x, z: hit.z };
  }

  resize(width: number, height: number): void {
    if (this.disposed) return;
    const safeW = Math.max(1, width);
    const safeH = Math.max(1, height);
    const aspect = safeW / safeH;
    this.camera.aspect = aspect;
    this.camera.fov = resolveCameraFov(BASE_CAMERA_FOV, aspect);
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(
      clampPixelRatio(typeof window !== 'undefined' ? window.devicePixelRatio : 1, this.renderTier)
    );
    this.renderer.setSize(safeW, safeH, false);
  }

  render(state: SimState, dt: number): void {
    if (this.disposed) return;
    const clampedDt = Math.min(Math.max(dt, 0.001), 0.05);
    this.animTime += clampedDt;
    this.processEvents(state.events);

    // Animate outer void grid subtle drift & corner beacons
    this.subGrid.position.z = ((this.animTime * 1.4) % 2.95) - 1.475;
    for (let i = 0; i < this.cornerBeacons.length; i += 1) {
      const b = this.cornerBeacons[i];
      b.rotation.y = this.animTime * 1.6 + i * 0.9;
      b.position.y = ARENA.wallHeight + 1.85 + Math.sin(this.animTime * 2.8 + i) * 0.14;
    }

    // Update portals
    for (let i = 0; i < state.portals.length; i += 1) {
      const ps = state.portals[i];
      const pv = this.portalVisuals[i];
      if (!pv) continue;
      const baseGlow = 0.32 + 0.16 * Math.sin(ps.pulse);
      pv.gateMat.opacity = Math.min(0.95, baseGlow + ps.telegraph * 0.6);
      if (ps.telegraph > 0.08) {
        pv.beamMesh.visible = true;
        pv.beamMat.opacity = ps.telegraph * 0.68;
        const beamScale = 0.65 + ps.telegraph * 0.55;
        pv.beamMesh.scale.set(beamScale, 0.7 + ps.telegraph * 0.6, beamScale);
      } else {
        pv.beamMesh.visible = false;
      }
    }

    // Update player visual
    const p = state.player;
    this.playerRoot.position.set(p.x, 0, p.z);
    this.playerBody.rotation.y = -p.aimAngle;

    // Banking into movement velocity
    const speedMag = Math.hypot(p.vx, p.vz);
    const localForward = p.vx * Math.cos(p.aimAngle) + p.vz * Math.sin(p.aimAngle);
    const localSide = -p.vx * Math.sin(p.aimAngle) + p.vz * Math.cos(p.aimAngle);
    const targetPitch = -localForward * 0.018;
    const targetRoll = localSide * 0.024;
    this.playerBody.rotation.z += (targetPitch - this.playerBody.rotation.z) * Math.min(1, clampedDt * 12);
    this.playerBody.rotation.x += (targetRoll - this.playerBody.rotation.x) * Math.min(1, clampedDt * 12);
    this.playerBody.position.y = Math.sin(this.animTime * 4.5) * 0.07;

    // Wing cannon recoil
    const recoilOffset = p.recoil * 0.17;
    this.playerLeftGun.position.x = 0.45 - (p.barrelSide === -1 ? recoilOffset : 0);
    this.playerRightGun.position.x = 0.45 - (p.barrelSide === 1 ? recoilOffset : 0);

    // Reactor & overdrive styling
    const isOverdrive = p.overdriveTimer > 0;
    const isDash = p.dashTimer > 0;
    this.playerReactorRing.rotation.z = this.animTime * (isOverdrive ? 12 : 4.2);
    if (isOverdrive) {
      this.playerReactorMat.color.set('#facc15');
      this.playerReactorMat.emissive.set('#facc15');
      this.playerCanopyMat.emissive.set('#fde047');
      this.playerLight.color.set('#facc15');
      this.playerLight.intensity = 4.5;
    } else {
      this.playerReactorMat.color.copy(this.accentColor);
      this.playerReactorMat.emissive.copy(this.accentColor);
      this.playerCanopyMat.emissive.copy(this.accentColor);
      this.playerLight.color.copy(this.accentColor);
      this.playerLight.intensity = isDash ? 6.0 : 3.2;
    }

    if (p.hitFlash > 0.05) {
      this.playerHullMat.emissive.set('#ff3355');
      this.playerHullMat.emissiveIntensity = 1.6 * p.hitFlash;
    } else if (isDash) {
      this.playerHullMat.emissive.copy(this.accentColor);
      this.playerHullMat.emissiveIntensity = 1.6;
    } else if (p.invulnTimer > 0) {
      const blink = Math.sin(this.animTime * 28) > 0 ? 0.9 : 0.15;
      this.playerHullMat.emissive.set('#ffffff');
      this.playerHullMat.emissiveIntensity = blink;
    } else {
      this.playerHullMat.emissive.set('#0c2338');
      this.playerHullMat.emissiveIntensity = 0.35;
    }

    // Thruster flame flicker & plasma trail emission
    const thrustScale = 0.8 + Math.min(1.4, speedMag / 9.5) + Math.sin(p.thrustPhase * 2.5) * 0.22;
    this.playerThrusterL.scale.set(thrustScale, 1, 1);
    this.playerThrusterR.scale.set(thrustScale, 1, 1);
    this.playerGroundRing.rotation.z = this.animTime * 1.4;

    if (state.mode === 'playing' && (speedMag > 1.2 || isDash)) {
      this.thrusterEmitAcc += clampedDt * (isDash ? 95 : 28);
      while (this.thrusterEmitAcc >= 1) {
        this.thrusterEmitAcc -= 1;
        const backX = p.x - Math.cos(p.aimAngle) * 0.88;
        const backZ = p.z - Math.sin(p.aimAngle) * 0.88;
        this.emitParticles(
          backX,
          0.78,
          backZ,
          1,
          isOverdrive ? '#facc15' : isDash ? '#ffffff' : this.config.accentColor,
          0.4,
          1.8,
          isDash ? 0.56 : 0.34,
          isDash ? 0.24 : 0.16,
          0
        );
      }
    }

    // Update 3D aim reticle & tether line
    const showReticle = state.mode === 'playing' || state.mode === 'title';
    this.reticleGroup.visible = showReticle;
    this.aimTetherLine.visible = showReticle;
    if (showReticle) {
      this.reticleGroup.position.set(p.aimX, 0, p.aimZ);
      this.reticleOuter.rotation.z = -this.animTime * 2.2;
      const pulse = 1 + Math.sin(this.animTime * 6) * 0.08;
      this.reticleOuter.scale.setScalar(pulse);

      this.aimTetherPositions[0] = p.x + Math.cos(p.aimAngle) * 1.05;
      this.aimTetherPositions[1] = 0.28;
      this.aimTetherPositions[2] = p.z + Math.sin(p.aimAngle) * 1.05;
      this.aimTetherPositions[3] = p.aimX;
      this.aimTetherPositions[4] = 0.12;
      this.aimTetherPositions[5] = p.aimZ;
      this.aimTetherLine.geometry.attributes.position.needsUpdate = true;
    }

    // Sync Enemies
    const activeEnemyIds = new Set<number>();
    for (const enemy of state.enemies) {
      activeEnemyIds.add(enemy.id);
      let vis = this.enemyVisuals.get(enemy.id);
      if (!vis) {
        vis = this.createEnemyVisual(enemy);
        this.enemyVisuals.set(enemy.id, vis);
      }
      const hoverY = Math.sin(this.animTime * 4.2 + enemy.id * 1.3) * 0.11;
      vis.group.position.set(enemy.x, hoverY, enemy.z);
      vis.group.rotation.y = -enemy.angle;

      const scaleBase = enemy.isSplitChild ? 0.74 : 1.0;
      const warpScale = scaleBase * (0.2 + 0.8 * enemy.spawnProgress);
      vis.group.scale.setScalar(warpScale);

      if (enemy.kind === 'chaser') {
        vis.orbitPart.rotation.x = this.animTime * 5.2 + enemy.id;
      } else if (enemy.kind === 'strafer') {
        vis.orbitPart.rotation.y = this.animTime * 2.8 + enemy.id;
        if (vis.chargePart) {
          const mat = vis.chargePart.material as THREE.MeshBasicMaterial;
          const c = enemy.chargeRatio;
          mat.opacity = c > 0.02 ? 0.25 + c * 0.75 : 0.06;
          vis.chargePart.scale.setScalar(0.55 + c * 1.45);
        }
      } else {
        vis.orbitPart.rotation.y = this.animTime * 1.65 + enemy.id;
        vis.coreMesh.rotation.x = this.animTime * 0.9;
        vis.coreMesh.rotation.z = this.animTime * 0.7;
      }

      if (enemy.hitFlash > 0.04) {
        vis.coreMaterial.emissive.set('#ffffff');
        vis.coreMaterial.emissiveIntensity = 3.2;
      } else {
        vis.coreMaterial.emissive.copy(vis.baseEmissive);
        vis.coreMaterial.emissiveIntensity = vis.baseEmissiveIntensity + enemy.chargeRatio * 1.4;
      }
    }

    for (const [id, vis] of this.enemyVisuals.entries()) {
      if (!activeEnemyIds.has(id)) {
        this.scene.remove(vis.group);
        this.disposeGroupMaterials(vis.group);
        this.enemyVisuals.delete(id);
      }
    }

    // Sync Projectiles
    const activeProjIds = new Set<number>();
    for (const proj of state.projectiles) {
      activeProjIds.add(proj.id);
      let vis = this.projectileVisuals.get(proj.id);
      if (!vis) {
        vis = this.createProjectileVisual(proj);
        this.projectileVisuals.set(proj.id, vis);
      }
      vis.group.position.set(proj.x, 0, proj.z);
      vis.group.rotation.y = -proj.angle;
      if (vis.ringMesh) {
        vis.ringMesh.rotation.x = this.animTime * 7 + proj.id;
        vis.ringMesh.rotation.y = this.animTime * 5;
      }
    }

    for (const [id, vis] of this.projectileVisuals.entries()) {
      if (!activeProjIds.has(id)) {
        this.scene.remove(vis.group);
        this.disposeGroupMaterials(vis.group);
        this.projectileVisuals.delete(id);
      }
    }

    // Sync Pickups
    const activePickupIds = new Set<number>();
    for (const pickup of state.pickups) {
      activePickupIds.add(pickup.id);
      let vis = this.pickupVisuals.get(pickup.id);
      if (!vis) {
        vis = this.createPickupVisual(pickup);
        this.pickupVisuals.set(pickup.id, vis);
      }
      const bob = Math.sin(pickup.bobPhase) * 0.18;
      vis.group.position.set(pickup.x, bob, pickup.z);
      vis.core.rotation.y = this.animTime * 2.6 + pickup.id;
      vis.ringA.rotation.x = this.animTime * 3.1;
      vis.ringA.rotation.y = this.animTime * 2.2;
      vis.ringB.rotation.z = -this.animTime * 1.8;
      const blinkScale = pickup.life < 2.2 ? (Math.sin(this.animTime * 22) > 0 ? 1 : 0.65) : 1;
      vis.group.scale.setScalar(blinkScale);
    }

    for (const [id, vis] of this.pickupVisuals.entries()) {
      if (!activePickupIds.has(id)) {
        this.scene.remove(vis.group);
        this.disposeGroupMaterials(vis.group);
        this.pickupVisuals.delete(id);
      }
    }

    // Update Instanced Particles
    let particlesDirty = false;
    for (let i = 0; i < MAX_PARTICLES; i += 1) {
      const part = this.particles[i];
      if (!part.active) continue;
      particlesDirty = true;
      part.age += clampedDt;
      if (part.age >= part.maxAge) {
        part.active = false;
        this.dummyObj.position.set(0, -100, 0);
        this.dummyObj.scale.setScalar(0);
        this.dummyObj.updateMatrix();
        this.particleMesh.setMatrixAt(i, this.dummyObj.matrix);
        continue;
      }
      part.vy -= part.gravity * clampedDt;
      part.x += part.vx * clampedDt;
      part.y += part.vy * clampedDt;
      part.z += part.vz * clampedDt;
      if (part.y < 0.08) {
        part.y = 0.08;
        part.vy = Math.abs(part.vy) * 0.42;
        part.vx *= 0.72;
        part.vz *= 0.72;
      }
      part.rx += part.vrx * clampedDt;
      part.ry += part.vry * clampedDt;

      const lifeLeft = 1 - part.age / part.maxAge;
      this.dummyObj.position.set(part.x, part.y, part.z);
      this.dummyObj.rotation.set(part.rx, part.ry, part.rz);
      this.dummyObj.scale.setScalar(part.scale * lifeLeft);
      this.dummyObj.updateMatrix();
      this.particleMesh.setMatrixAt(i, this.dummyObj.matrix);
      this.particleMesh.setColorAt(i, part.color);
    }
    if (particlesDirty) {
      this.particleMesh.instanceMatrix.needsUpdate = true;
      if (this.particleMesh.instanceColor) this.particleMesh.instanceColor.needsUpdate = true;
    }

    // Update Shockwaves
    for (const sw of this.shockwaves) {
      if (!sw.active) continue;
      sw.age += clampedDt;
      if (sw.age >= sw.maxAge) {
        sw.active = false;
        sw.mesh.visible = false;
        continue;
      }
      const t = sw.age / sw.maxAge;
      const eased = 1 - (1 - t) * (1 - t);
      const scale = sw.startScale + (sw.endScale - sw.startScale) * eased;
      sw.mesh.scale.setScalar(scale);
      sw.material.opacity = (1 - t) * 0.85;
    }

    // Decay dynamic burst lights
    for (const bl of this.burstLights) {
      if (bl.intensity > 0.02) {
        bl.intensity = Math.max(0, bl.intensity - bl.decay * clampedDt);
        bl.light.intensity = bl.intensity;
      }
    }

    // Update smooth angled top-down camera + micro shake
    const aimLeadX = state.mode === 'playing' ? (p.aimX - p.x) * 0.08 : 0;
    const aimLeadZ = state.mode === 'playing' ? (p.aimZ - p.z) * 0.08 : 0;
    const targetCamX = p.x * 0.34 + aimLeadX;
    const targetCamY = state.mode === 'title' ? 23.2 : 23.8;
    const targetCamZ = p.z * 0.34 + aimLeadZ + 17.6;

    const camBlend = Math.min(1, clampedDt * 6.5);
    this.camCurrentPos.x += (targetCamX - this.camCurrentPos.x) * camBlend;
    this.camCurrentPos.y += (targetCamY - this.camCurrentPos.y) * camBlend;
    this.camCurrentPos.z += (targetCamZ - this.camCurrentPos.z) * camBlend;

    const targetLookX = p.x * 0.42 + aimLeadX * 0.8;
    const targetLookZ = p.z * 0.4 + aimLeadZ * 0.8 - 0.5;
    this.camCurrentLook.x += (targetLookX - this.camCurrentLook.x) * camBlend;
    this.camCurrentLook.z += (targetLookZ - this.camCurrentLook.z) * camBlend;

    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeStrength > 0.005) {
      shakeX = (Math.random() - 0.5) * this.shakeStrength;
      shakeY = (Math.random() - 0.5) * this.shakeStrength;
      this.shakeStrength = Math.max(0, this.shakeStrength - clampedDt * 2.8);
    }

    this.camera.position.set(
      this.camCurrentPos.x + shakeX,
      this.camCurrentPos.y + shakeY,
      this.camCurrentPos.z
    );
    this.camera.lookAt(this.camCurrentLook.x, 0.25, this.camCurrentLook.z);

    // Expose dash readiness via player ground ring brightness
    const ringMat = this.playerGroundRing.material as THREE.MeshBasicMaterial;
    const dashReady = p.dashCooldown <= 0;
    ringMat.opacity = dashReady ? 0.78 : 0.28 + 0.4 * (1 - p.dashCooldown / COMBAT.dashCooldown);

    this.renderer.render(this.scene, this.camera);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    disposeThreeResources({
      scene: this.scene,
      extraGeometries: [
        this.chaserCoreGeo,
        this.chaserFinGeo,
        this.straferCoreGeo,
        this.straferGimbalGeo,
        this.straferProngGeo,
        this.splitterCoreGeo,
        this.splitterShieldGeo,
        this.threatRingGeo,
        this.playerBoltGeo,
        this.enemyOrbGeo,
        this.enemyOrbRingGeo,
        this.chargeSphereGeo,
        this.healthBarAGeo,
        this.healthBarBGeo,
        this.overdriveCrystalGeo,
        this.pickupRingAGeo,
        this.pickupRingBGeo,
      ],
      extraTextures: [this.glowTexture],
      renderer: this.renderer,
    });

    this.enemyVisuals.clear();
    this.projectileVisuals.clear();
    this.pickupVisuals.clear();
    this.portalVisuals.length = 0;
    this.shockwaves.length = 0;
    this.burstLights.length = 0;
    this.cornerBeacons.length = 0;
  }
}
