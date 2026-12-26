#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const COVER_OUT = path.join(ROOT_DIR, 'cover.png');
const REQUIRE_NVIDIA = process.env.REQUIRE_NVIDIA === '1';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findChromeBinary() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  throw new Error(`Could not locate Chrome executable. Checked: ${candidates.join(', ')}`);
}

async function waitForHttp(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const ok = await new Promise((resolve) => {
        const req = http.get(url, (res) => {
          res.resume();
          resolve(res.statusCode && res.statusCode < 500);
        });
        req.on('error', () => resolve(false));
        req.setTimeout(1500, () => {
          req.destroy();
          resolve(false);
        });
      });
      if (ok) return;
    } catch {
      // retry
    }
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

// The server picks a free port itself and prints it, so the test never talks to another server
function readServerUrl(serverProc, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    let output = '';
    const timer = setTimeout(() => reject(new Error(`serve.mjs did not start: ${output}`)), timeoutMs);
    serverProc.stdout.on('data', (d) => {
      output += d;
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+(?=\s)/);
      if (!match) return;
      clearTimeout(timer);
      resolve(match[0]);
    });
    serverProc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`serve.mjs stopped with code ${code}`));
    });
  });
}

// Chrome picks its own port and writes it into its profile, so this is always the Chrome started here
async function readDebugPort(userDataDir, timeoutMs = 20000) {
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(portFile)) {
      const port = Number(fs.readFileSync(portFile, 'utf8').split('\n')[0]);
      if (port > 0) return port;
    }
    await sleep(100);
  }
  throw new Error('Timed out waiting for Chrome to open its debugging port');
}

async function fetchJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP error ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        const handlers = this.listeners.get(msg.method) || [];
        for (const fn of handlers) fn(msg.params);
      }
    });
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }

  async send(method, params = {}) {
    await this.ready;
    const id = this.nextId++;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(payload);
    });
  }

  async evalJs(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (res.exceptionDetails) {
      throw new Error(`Page eval exception: ${res.exceptionDetails.text}`);
    }
    return res.result ? res.result.value : undefined;
  }

  close() {
    try {
      this.ws.close();
    } catch {
      // ignore
    }
  }
}

async function dispatchKey(cdp, type, code, key, keyCode) {
  await cdp.send('Input.dispatchKeyEvent', {
    type,
    code,
    key,
    windowsVirtualKeyCode: keyCode,
    nativeVirtualKeyCode: keyCode,
  });
}

// Counts drawn frames, so a slow machine gets as much play time as a fast one
function playFrames(cdp, count) {
  return cdp.evalJs(`new Promise((resolve) => {
    let left = ${count};
    const tick = () => (left-- > 0 ? requestAnimationFrame(tick) : resolve(true));
    requestAnimationFrame(tick);
  })`);
}

async function run() {
  const serverProc = spawn(process.execPath, [path.join(ROOT_DIR, 'serve.mjs')], {
    cwd: ROOT_DIR,
    env: { ...process.env, HOST: '127.0.0.1', PORT: '0' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverProc.stdout.on('data', (d) => process.stdout.write(`[serve] ${d}`));
  serverProc.stderr.on('data', (d) => process.stderr.write(`[serve] ${d}`));

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vp-chrome-'));
  let chromeProc = null;
  let cdp = null;

  try {
    const baseUrl = await readServerUrl(serverProc);

    const chromeBin = findChromeBinary();
    console.log(`[smoke] Launching Chrome: ${chromeBin} (userDataDir=${userDataDir})`);
    chromeProc = spawn(
      chromeBin,
      [
        '--remote-debugging-port=0',
        '--remote-debugging-address=127.0.0.1',
        '--remote-allow-origins=*',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1280,720',
        '--window-position=0,0',
        '--mute-audio',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--autoplay-policy=no-user-gesture-required',
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] }
    );
    chromeProc.stdout.on('data', (d) => process.stdout.write(`[chrome-out] ${d}`));
    chromeProc.stderr.on('data', (d) => process.stderr.write(`[chrome-err] ${d}`));
    chromeProc.on('exit', (code, signal) => {
      console.error(`[chrome] exited early with code=${code} signal=${signal}`);
    });

    const debugPort = await readDebugPort(userDataDir);
    await waitForHttp(`http://127.0.0.1:${debugPort}/json/version`, 20000);
    const targets = await fetchJson(`http://127.0.0.1:${debugPort}/json/list`);
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    if (!pageTarget) throw new Error('No inspectable Chrome page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.ready;

    const consoleErrors = [];
    const pageExceptions = [];
    const failedRequests = [];

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageExceptions.push(p.exceptionDetails?.text || 'Uncaught exception');
    });
    cdp.on('Network.loadingFailed', (p) => {
      if (!p.canceled) failedRequests.push(`${p.errorText || 'failed'} (${p.type || 'unknown'})`);
    });
    cdp.on('Network.responseReceived', (p) => {
      if (p.response && p.response.status >= 400 && !p.response.url.endsWith('/favicon.ico')) {
        failedRequests.push(`HTTP ${p.response.status} ${p.response.url}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });

    // Enforce muted audio localStorage + mock OpenWeb Arcade bridge BEFORE page load
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `
        try {
          localStorage.setItem('rainline.audio', '{"volume":0.8,"muted":true}');
        } catch {}
        window.__OWA_SCORES__ = [];
        window.OWA = {
          score(value, meta) {
            window.__OWA_SCORES__.push({ value, meta });
          }
        };
      `,
    });

    await cdp.send('Page.navigate', { url: `${baseUrl}/?mute=1` });

    // Wait for live 3D render & debug handle (< 1s target, allow up to 6s on cold GPU boot)
    let titleDebug = null;
    for (let i = 0; i < 60; i += 1) {
      titleDebug = await cdp.evalJs('window.__GAME_DEBUG__ || null');
      if (titleDebug && titleDebug.mode === 'title') break;
      await sleep(100);
    }
    assert.ok(titleDebug, 'window.__GAME_DEBUG__ did not initialize');
    assert.equal(titleDebug.mode, 'title', 'Expected initial title mode');
    assert.equal(titleDebug.muted, true, 'Game must start muted when ?mute=1 and rainline.audio muted');

    console.log(`[smoke] WebGL renderer: ${titleDebug.renderer}`);
    if (REQUIRE_NVIDIA) {
      assert.match(titleDebug.renderer, /NVIDIA/i, `Expected NVIDIA WebGL renderer, got: ${titleDebug.renderer}`);
    }

    // Check viewport & zero scrollbars
    const layout = await cdp.evalJs(`({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      scrollWidth: document.documentElement.scrollWidth,
      scrollHeight: document.documentElement.scrollHeight,
      hasCanvas: Boolean(document.querySelector('canvas')),
    })`);
    assert.equal(layout.hasCanvas, true, 'WebGL canvas missing');
    assert.ok(
      layout.scrollHeight <= layout.innerHeight + 2,
      `Vertical scrollbar detected: scrollHeight=${layout.scrollHeight} innerHeight=${layout.innerHeight}`
    );
    assert.ok(
      layout.scrollWidth <= layout.innerWidth + 2,
      `Horizontal scrollbar detected: scrollWidth=${layout.scrollWidth} innerWidth=${layout.innerWidth}`
    );

    await sleep(350);
    const titleShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const titlePngBuf = Buffer.from(titleShot.data, 'base64');

    // Verify rendered 3D scene has >= 3 distinct colors on load
    const distinctColors = await cdp.evalJs(`(async () => {
      const img = new Image();
      img.src = 'data:image/png;base64,${titleShot.data}';
      await img.decode();
      const c = document.createElement('canvas');
      c.width = 160;
      c.height = 90;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 160, 90);
      const data = ctx.getImageData(0, 0, 160, 90).data;
      const buckets = new Set();
      for (let i = 0; i < data.length; i += 4) {
        const key = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
        buckets.add(key);
      }
      return buckets.size;
    })()`);
    console.log('[smoke] Title frame distinct quantized colors:', distinctColors);
    assert.ok(distinctColors >= 3, `Expected >= 3 distinct colors on load, got ${distinctColors}`);

    // The wave badge sits in the middle, with the messages right below it
    const checkBadge = async (screen) => {
      const badge = await cdp.evalJs(`(() => {
        const pill = document.querySelector('.wave-pill').getBoundingClientRect();
        const toast = document.querySelector('[data-role="toast"]').getBoundingClientRect();
        return { offCentre: Math.abs(pill.left + pill.width / 2 - window.innerWidth / 2), gap: toast.top - pill.bottom };
      })()`);
      assert.ok(badge.offCentre <= 2, `Wave badge is ${badge.offCentre.toFixed(1)}px off centre on a ${screen}`);
      assert.ok(badge.gap >= 0, `The messages overlap the wave badge on a ${screen}`);
    };
    await checkBadge('desktop');

    // Every top bar control must stay on screen on a phone
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(300);
    const offScreen = await cdp.evalJs(`[...document.querySelectorAll('.hud-card, .wave-pill, .hud-actions button')]
      .map((el) => ({ name: el.title || el.className, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.left < 0 || box.right > window.innerWidth))
      .map(({ name }) => name)`);
    assert.deepEqual(offScreen, [], `Off screen on a phone: ${offScreen.join(', ')}`);
    await checkBadge('phone');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 720,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await sleep(300);

    // Click viewport center (640, 360) to launch Wave 1 immediately
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: 640, y: 360, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 640, y: 360, button: 'left', clickCount: 1 });
    await sleep(250);

    const startDebug = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.equal(startDebug.mode, 'playing', 'Clicking center must launch active gameplay');
    const waveToast = await cdp.evalJs(`(() => {
      const toast = document.querySelector('[data-role="toast"]');
      return toast.classList.contains('visible') ? toast.textContent : '';
    })()`);
    assert.equal(waveToast, 'WAVE 01 ENGAGED', 'A new run must announce its first wave');
    const startX = startDebug.playerX;
    const startZ = startDebug.playerZ;

    // Wait briefly so Wave 1 enemies warp in, then strafe + fire (Space auto-aim) + dash (Shift)
    await sleep(950);

    // Move right & up with d / w while firing with Space
    await dispatchKey(cdp, 'keyDown', 'KeyD', 'd', 68);
    await dispatchKey(cdp, 'keyDown', 'KeyW', 'w', 87);
    await dispatchKey(cdp, 'keyDown', 'Space', ' ', 32);
    await sleep(650);

    // Trigger Dash with Shift
    await dispatchKey(cdp, 'keyDown', 'ShiftLeft', 'Shift', 16);
    await sleep(90);
    await dispatchKey(cdp, 'keyUp', 'ShiftLeft', 'Shift', 16);
    await sleep(350);

    await dispatchKey(cdp, 'keyUp', 'KeyD', 'd', 68);
    await dispatchKey(cdp, 'keyUp', 'KeyW', 'w', 87);

    // Also exercise ArrowRight & keep auto-aim firing to rack up visible bolts, sparks, and hits!
    await dispatchKey(cdp, 'keyDown', 'ArrowRight', 'ArrowRight', 39);
    await sleep(450);

    // Capture crisp 1280x720 mid-combat cover.png while actively firing with enemies on screen!
    const combatShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const combatPngBuf = Buffer.from(combatShot.data, 'base64');
    fs.writeFileSync(COVER_OUT, combatPngBuf);
    const movedDebug = await cdp.evalJs('window.__GAME_DEBUG__');

    // Continue fighting briefly so kills & score climb cleanly
    await dispatchKey(cdp, 'keyUp', 'ArrowRight', 'ArrowRight', 39);
    await dispatchKey(cdp, 'keyDown', 'KeyA', 'a', 65);
    await sleep(900);
    await dispatchKey(cdp, 'keyUp', 'KeyA', 'a', 65);
    // Slow machines draw fewer frames in the same time, so keep firing until a hit lands
    for (let i = 0; i < 40 && (await cdp.evalJs('window.__GAME_DEBUG__.hitsLanded')) < 1; i += 1) {
      await sleep(250);
    }
    await dispatchKey(cdp, 'keyUp', 'Space', ' ', 32);

    const combatDebug = await cdp.evalJs('window.__GAME_DEBUG__');
    const afterShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    const afterPngBuf = Buffer.from(afterShot.data, 'base64');

    console.log('[smoke] Combat debug snapshot:', JSON.stringify(combatDebug));

    const movedDist = Math.hypot(movedDebug.playerX - startX, movedDebug.playerZ - startZ);
    assert.ok(movedDist > 0.8, `Expected player to move visibly, delta=${movedDist.toFixed(2)}`);
    assert.ok(combatDebug.shotsFired >= 4, `Expected shots fired >= 4, got ${combatDebug.shotsFired}`);
    assert.ok(combatDebug.dashesUsed >= 1, `Expected dash triggered >= 1, got ${combatDebug.dashesUsed}`);
    assert.ok(combatDebug.hitsLanded >= 1, `Expected enemy hits landed >= 1, got ${combatDebug.hitsLanded}`);
    assert.ok(!titlePngBuf.equals(combatPngBuf), 'Expected canvas image to change from title to combat');
    assert.ok(!combatPngBuf.equals(afterPngBuf), 'Expected live 3D canvas frames to animate continuously');

    // Verify Pause (P) and Resume (P)
    await dispatchKey(cdp, 'keyDown', 'KeyP', 'p', 80);
    await dispatchKey(cdp, 'keyUp', 'KeyP', 'p', 80);
    await sleep(120);
    const pausedDebug = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.equal(pausedDebug.mode, 'paused', 'P key must pause gameplay');

    await dispatchKey(cdp, 'keyDown', 'KeyP', 'p', 80);
    await dispatchKey(cdp, 'keyUp', 'KeyP', 'p', 80);
    await sleep(120);
    const resumedDebug = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.equal(resumedDebug.mode, 'playing', 'P key must resume gameplay');

    // A Fire button held while the game is paused must not keep firing after Resume
    await cdp.evalJs(`document.querySelector('[data-role="touch-fire"]')
      .dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerId: 1 })) || true`);
    await playFrames(cdp, 12);
    const touchFiring = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.ok(touchFiring.shotsFired > resumedDebug.shotsFired, 'Holding the touch Fire button must shoot');
    await dispatchKey(cdp, 'keyDown', 'KeyP', 'p', 80);
    await dispatchKey(cdp, 'keyUp', 'KeyP', 'p', 80);
    await playFrames(cdp, 3);
    const heldPause = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.equal(heldPause.mode, 'paused', 'P key must pause while Fire is held');
    await dispatchKey(cdp, 'keyDown', 'KeyP', 'p', 80);
    await dispatchKey(cdp, 'keyUp', 'KeyP', 'p', 80);
    await playFrames(cdp, 12);
    const afterHeldPause = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.equal(afterHeldPause.shotsFired, heldPause.shotsFired, 'Fire must be let go when the game pauses');

    // Verify Quick Restart (R)
    await dispatchKey(cdp, 'keyDown', 'KeyR', 'r', 82);
    await dispatchKey(cdp, 'keyUp', 'KeyR', 'r', 82);
    await sleep(160);
    const restartedDebug = await cdp.evalJs('window.__GAME_DEBUG__');
    assert.equal(restartedDebug.mode, 'playing', 'R key must keep playing after restart');
    assert.equal(restartedDebug.score, 0, 'R key must reset score to 0');
    assert.equal(restartedDebug.wave, 1, 'R key must reset wave to 1');

    assert.deepEqual(consoleErrors, [], `Console errors detected: ${consoleErrors.join('; ')}`);
    assert.deepEqual(pageExceptions, [], `Uncaught exceptions detected: ${pageExceptions.join('; ')}`);
    assert.deepEqual(failedRequests, [], `Failed HTTP requests detected: ${failedRequests.join('; ')}`);

    console.log(`[smoke] PASS! Wrote 1280x720 cover screenshot to ${COVER_OUT} (${combatPngBuf.length} bytes)`);
  } finally {
    if (cdp) cdp.close();
    if (chromeProc) {
      try {
        chromeProc.kill();
      } catch {
        // ignore
      }
    }
    try {
      serverProc.kill();
    } catch {
      // ignore
    }
    await sleep(300);
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore locked Windows temp files
    }
  }
}

run().catch((err) => {
  console.error('[smoke] FAILED:', err);
  process.exit(1);
});
