import * as THREE from 'three';

export interface FloorTextureSet {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

export interface ArmorTextureSet {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for procedural textures');
  }
  return [canvas, ctx];
}

export function createArenaFloorTextures(accentHex: string): FloorTextureSet {
  const size = 512;

  // Albedo map: dark obsidian metallic tiles with beveled joints and subtle brushed variation
  const [albedoCanvas, aCtx] = makeCanvas(size, size);
  aCtx.fillStyle = '#0a1020';
  aCtx.fillRect(0, 0, size, size);

  const cells = 4;
  const cell = size / cells;
  for (let gx = 0; gx < cells; gx += 1) {
    for (let gy = 0; gy < cells; gy += 1) {
      const x = gx * cell;
      const y = gy * cell;
      const shade = (gx + gy) % 2 === 0 ? '#0e162b' : '#0b1224';
      aCtx.fillStyle = shade;
      aCtx.fillRect(x + 4, y + 4, cell - 8, cell - 8);

      // Inner chamfered bevel plate
      aCtx.strokeStyle = 'rgba(130, 175, 230, 0.09)';
      aCtx.lineWidth = 2;
      aCtx.strokeRect(x + 11, y + 11, cell - 22, cell - 22);

      // Subtle diagonal tech corner cut
      aCtx.fillStyle = 'rgba(30, 50, 86, 0.25)';
      aCtx.beginPath();
      aCtx.moveTo(x + 12, y + 12);
      aCtx.lineTo(x + 28, y + 12);
      aCtx.lineTo(x + 12, y + 28);
      aCtx.closePath();
      aCtx.fill();

      // Micro panel rivet dots
      aCtx.fillStyle = 'rgba(150, 200, 255, 0.14)';
      aCtx.fillRect(x + cell - 18, y + 16, 3, 3);
      aCtx.fillRect(x + 16, y + cell - 18, 3, 3);
    }
  }

  // Deep recessed tile grooves
  aCtx.strokeStyle = '#04070f';
  aCtx.lineWidth = 5;
  for (let i = 0; i <= cells; i += 1) {
    const p = i * cell;
    aCtx.beginPath();
    aCtx.moveTo(p, 0);
    aCtx.lineTo(p, size);
    aCtx.stroke();
    aCtx.beginPath();
    aCtx.moveTo(0, p);
    aCtx.lineTo(size, p);
    aCtx.stroke();
  }

  // Roughness map: glossy grooves, satin-matte brushed tile centers
  const [roughCanvas, rCtx] = makeCanvas(size, size);
  rCtx.fillStyle = '#383838';
  rCtx.fillRect(0, 0, size, size);
  for (let gx = 0; gx < cells; gx += 1) {
    for (let gy = 0; gy < cells; gy += 1) {
      const x = gx * cell;
      const y = gy * cell;
      rCtx.fillStyle = (gx + gy) % 2 === 0 ? '#787878' : '#646464';
      rCtx.fillRect(x + 6, y + 6, cell - 12, cell - 12);
      rCtx.fillStyle = '#4c4c4c';
      rCtx.fillRect(x + 18, y + 18, cell - 36, cell - 36);
    }
  }

  // Emissive map: crisp glowing gridlines and intersection nodes
  const [emissiveCanvas, eCtx] = makeCanvas(size, size);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  // Subtle sub-grid lines
  eCtx.strokeStyle = accentHex;
  eCtx.globalAlpha = 0.24;
  eCtx.lineWidth = 2;
  for (let i = 0; i <= cells; i += 1) {
    const p = i * cell;
    eCtx.beginPath();
    eCtx.moveTo(p, 0);
    eCtx.lineTo(p, size);
    eCtx.stroke();
    eCtx.beginPath();
    eCtx.moveTo(0, p);
    eCtx.lineTo(size, p);
    eCtx.stroke();
  }

  // Bright major border lines
  eCtx.globalAlpha = 0.62;
  eCtx.lineWidth = 3;
  eCtx.strokeRect(1.5, 1.5, size - 3, size - 3);

  // Glowing node crosses at intersections
  eCtx.globalAlpha = 0.85;
  eCtx.fillStyle = accentHex;
  for (let gx = 0; gx <= cells; gx += 1) {
    for (let gy = 0; gy <= cells; gy += 1) {
      const px = gx * cell;
      const py = gy * cell;
      eCtx.fillRect(px - 6, py - 1.5, 12, 3);
      eCtx.fillRect(px - 1.5, py - 6, 3, 12);
    }
  }

  const configure = (canvas: HTMLCanvasElement, isColor: boolean): THREE.CanvasTexture => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(9, 6.25);
    tex.anisotropy = 8;
    if (isColor) {
      tex.colorSpace = THREE.SRGBColorSpace;
    }
    tex.needsUpdate = true;
    return tex;
  };

  return {
    map: configure(albedoCanvas, true),
    roughnessMap: configure(roughCanvas, false),
    emissiveMap: configure(emissiveCanvas, true),
  };
}

export function createArmorTextures(accentHex: string, secondaryHex: string): ArmorTextureSet {
  const size = 256;
  const [albedoCanvas, aCtx] = makeCanvas(size, size);
  aCtx.fillStyle = '#131c33';
  aCtx.fillRect(0, 0, size, size);

  // Horizontal armored ribs
  for (let y = 0; y < size; y += 32) {
    aCtx.fillStyle = y % 64 === 0 ? '#182441' : '#10182b';
    aCtx.fillRect(0, y, size, 28);
    aCtx.fillStyle = '#070b15';
    aCtx.fillRect(0, y + 28, size, 4);
  }

  // Subtle vertical seam
  aCtx.fillStyle = '#070b15';
  aCtx.fillRect(size / 2 - 2, 0, 4, size);

  // Diagonal warning stripe band near bottom
  aCtx.save();
  aCtx.beginPath();
  aCtx.rect(0, size - 46, size, 24);
  aCtx.clip();
  aCtx.fillStyle = '#0a0f1d';
  aCtx.fillRect(0, size - 46, size, 24);
  aCtx.fillStyle = 'rgba(244, 63, 94, 0.35)';
  for (let x = -size; x < size * 2; x += 28) {
    aCtx.beginPath();
    aCtx.moveTo(x, size - 46);
    aCtx.lineTo(x + 14, size - 46);
    aCtx.lineTo(x + 2, size - 22);
    aCtx.lineTo(x - 12, size - 22);
    aCtx.closePath();
    aCtx.fill();
  }
  aCtx.restore();

  // Emissive trim strips
  const [emissiveCanvas, eCtx] = makeCanvas(size, size);
  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, size, size);

  eCtx.fillStyle = accentHex;
  eCtx.fillRect(0, 22, size, 5);
  eCtx.fillStyle = secondaryHex;
  eCtx.globalAlpha = 0.65;
  eCtx.fillRect(0, size - 20, size, 4);

  // Vertical glowing ribs
  eCtx.fillStyle = accentHex;
  eCtx.globalAlpha = 0.8;
  eCtx.fillRect(16, 40, 5, size - 96);
  eCtx.fillRect(size - 21, 40, 5, size - 96);

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emissiveCanvas);
  emissiveMap.wrapS = THREE.RepeatWrapping;
  emissiveMap.wrapT = THREE.RepeatWrapping;
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  emissiveMap.anisotropy = 4;

  return { map, emissiveMap };
}

export function createGlowSpriteTexture(): THREE.CanvasTexture {
  const size = 128;
  const [canvas, ctx] = makeCanvas(size, size);
  const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.22, 'rgba(255, 255, 255, 0.85)');
  grad.addColorStop(0.55, 'rgba(255, 255, 255, 0.25)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}
