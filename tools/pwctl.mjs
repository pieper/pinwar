#!/usr/bin/env node
// pwctl — drive & introspect PinWar.
//
// Two channels:
//   * CDP (default, --target chrome): a dedicated Chrome launched with --remote-debugging-port.
//     Supports everything: compositor screenshots, video, real mouse/touch input, device emulation.
//   * Debug bridge (--target phone | any | <clientId>): relayed through the Vite dev server's
//     WebSocket to ANY browser running ?debug=1 (e.g. iPhone Safari on the LAN).
//
// Game-level ops (state, eval, capture, audio, scenario, aim, fire, ...) are implemented once,
// in the page (window.pinwar.__exec), and reached the same way through either channel.
//
// Usage: node tools/pwctl.mjs <command> [args] [--target chrome|phone|any|<id>] [--device iphone-15]
//   launch [--headless] [--url U]   start debug Chrome (port 9341, profile .chrome-debug/)
//   quit                            stop the Chrome that launch started
//   reload                          reload the game tab
//   clients                         list browsers connected to the debug bridge
//   state                           game state summary (JSON)
//   eval <js> [--file F] [--device D]   evaluate in the page (--device: in a fresh emulated tab)
//   shot [file] [--device D] [--setup JS]  screenshot (CDP: composited page; bridge: WebGPU canvas);
//                                   with --device, --setup runs in the emulated tab first
//   audio <sec> [file]              record the game's audio output → WAV + .events.json
//   scenario <name>                 load a debug scenario
//   aim <deg>  |  fire  |  wait-turn
//   perf | logs
//   video <sec> [file]              CDP screencast → mp4 (ffmpeg)
//   click <x> <y> | drag <x0> <y0> <x1> <y1> [--touch]
//   emulate <device|off>            persistent device emulation on the game tab

import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = process.env.PINWAR_CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = Number(process.env.PINWAR_CDP_PORT || 9341);
const CAP_DIR = path.join(ROOT, 'captures');
const STATE_FILE = path.join(ROOT, '.pwctl.json');
const BRIDGE_FILE = path.join(ROOT, '.pinwar-debug.json');

const DEVICES = {
  'iphone-15': {
    width: 393, height: 852, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  'iphone-se': {
    width: 375, height: 667, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  'ipad': {
    width: 820, height: 1180, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPad; CPU OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  // iPhone Duo (foldable): outer screen 1398x2034 and inner 1878x2670 px, both @3x
  'iphone-duo': {
    width: 466, height: 678, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  'iphone-duo-open': {
    width: 890, height: 626, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  'iphone-duo-open-tall': {
    width: 626, height: 890, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  'iphone-15-landscape': {
    width: 852, height: 393, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  // the unfolded Duo in Safari with its toolbar showing
  'iphone-duo-open-safari': {
    width: 890, height: 560, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1',
  },
  'desktop': { width: 1440, height: 900, deviceScaleFactor: 2, isMobile: false, hasTouch: false },
};

// ---------------------------------------------------------------- args
function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { pos.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) { flags[k] = next; i++; }
      else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos.shift();
const target = String(flags.target || 'chrome');
const useBridge = target !== 'chrome';

function ts() { return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19); }
function outPath(given, ext) {
  fs.mkdirSync(CAP_DIR, { recursive: true });
  if (given) return path.isAbsolute(given) ? given : path.join(process.cwd(), given);
  return path.join(CAP_DIR, `${cmd}-${ts()}.${ext}`);
}
function print(obj) { console.log(typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2)); }
function die(msg) { console.error(`pwctl: ${msg}`); process.exit(1); }

function readJson(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }

function gameUrl() {
  const b = readJson(BRIDGE_FILE);
  const port = b?.port || 5191;
  const proto = b?.https === false ? 'http' : 'https';
  return flags.url || `${proto}://localhost:${port}/?debug=1`;
}

// ---------------------------------------------------------------- bridge transport
function bridgeRequest(method, urlPath, body, timeoutMs = 60000) {
  const info = readJson(BRIDGE_FILE);
  if (!info) die(`no ${path.basename(BRIDGE_FILE)} — is 'npm run dev' running?`);
  const lib = info.https === false ? http : https;
  const payload = body ? JSON.stringify(body) : undefined;
  return new Promise((resolve, reject) => {
    const req = lib.request({
      host: '127.0.0.1', port: info.port, path: `/__pinwar${urlPath}`, method,
      rejectUnauthorized: false, // local self-signed dev cert
      headers: { 'x-pinwar-token': info.token, 'content-type': 'application/json',
        ...(payload ? { 'content-length': Buffer.byteLength(payload) } : {}) },
      timeout: timeoutMs + 5000,
    }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch { reject(new Error(`bad bridge reply: ${data.slice(0, 200)}`)); } });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('bridge request timed out')));
    if (payload) req.write(payload);
    req.end();
  });
}

// ---------------------------------------------------------------- CDP transport
let _browser = null;
async function browser() {
  if (_browser) return _browser;
  try {
    _browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${CDP_PORT}`, defaultViewport: null, protocolTimeout: 600000 });
  } catch (e) {
    die(`cannot reach Chrome on port ${CDP_PORT} — run 'pwctl launch' first (${e.message})`);
  }
  return _browser;
}

async function gamePage() {
  const b = await browser();
  const pages = await b.pages();
  const want = flags.page || ':5191';
  const p = pages.find((pg) => pg.url().includes(want)) || pages.find((pg) => /pinwar|debug=1/.test(pg.url()));
  if (!p) die(`no tab matching '${want}' (tabs: ${pages.map((x) => x.url()).join(', ')})`);
  return p;
}

// Run a page-level op through whichever channel was selected.
async function exec(op, args = null, timeoutMs = 60000) {
  if (useBridge) {
    const r = await bridgeRequest('POST', '/cmd', { target, op, args, timeoutMs }, timeoutMs);
    if (!r.ok) die(r.error || JSON.stringify(r));
    return r.result;
  }
  const page = await gamePage();
  const r = await page.evaluate(async (op, args) => {
    if (!window.pinwar || !window.pinwar.__exec) return { ok: false, error: 'window.pinwar not ready (load with ?debug=1)' };
    try { return { ok: true, result: await window.pinwar.__exec(op, args) }; }
    catch (e) { return { ok: false, error: String(e && e.stack || e) }; }
  }, op, args);
  if (!r.ok) die(r.error);
  return r.result;
}

async function waitForCdp(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try {
      const ok = await new Promise((res) => {
        http.get(`http://127.0.0.1:${CDP_PORT}/json/version`, (r) => { r.resume(); res(r.statusCode === 200); })
          .on('error', () => res(false));
      });
      if (ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function applyDevice(page, name) {
  const client = await page.createCDPSession();
  if (name === 'off') {
    await client.send('Emulation.clearDeviceMetricsOverride');
    await client.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await client.send('Network.setUserAgentOverride', { userAgent: '' }).catch(() => {});
    return;
  }
  const d = DEVICES[name];
  if (!d) die(`unknown device '${name}' (${Object.keys(DEVICES).join(', ')})`);
  await client.send('Emulation.setDeviceMetricsOverride', {
    width: d.width, height: d.height, deviceScaleFactor: d.deviceScaleFactor, mobile: d.isMobile,
  });
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: d.hasTouch, maxTouchPoints: d.hasTouch ? 5 : 1 });
  if (d.ua) await client.send('Network.setUserAgentOverride', { userAgent: d.ua });
}

function writeDataUrl(dataUrl, file) {
  const b64 = String(dataUrl).replace(/^data:[^,]+,/, '');
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
}

// ---------------------------------------------------------------- commands
const commands = {
  async launch() {
    if (await waitForCdp(300)) { print({ ok: true, note: `Chrome already listening on ${CDP_PORT}` }); return; }
    const args = [
      `--remote-debugging-port=${CDP_PORT}`,
      `--user-data-dir=${path.join(ROOT, '.chrome-debug')}`,
      '--no-first-run', '--no-default-browser-check',
      '--ignore-certificate-errors',            // local self-signed dev cert only (dedicated profile)
      '--autoplay-policy=no-user-gesture-required',
      '--enable-unsafe-webgpu',
      // keep the game ticking when the window is covered or the display sleeps (unattended runs)
      '--disable-backgrounding-occluded-windows',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
      '--window-size=1280,1000',
      ...(flags.headless ? ['--headless=new'] : []),
      gameUrl(),
    ];
    const child = spawn(CHROME, args, { detached: true, stdio: 'ignore' });
    child.unref();
    fs.writeFileSync(STATE_FILE, JSON.stringify({ chromePid: child.pid, port: CDP_PORT, url: gameUrl() }, null, 2));
    if (!(await waitForCdp(15000))) die('Chrome did not open the debugging port');
    print({ ok: true, pid: child.pid, port: CDP_PORT, url: gameUrl() });
  },

  async quit() {
    const st = readJson(STATE_FILE);
    if (!st?.chromePid) die('no Chrome started by pwctl is recorded');
    try { process.kill(st.chromePid); print({ ok: true, killed: st.chromePid }); }
    catch (e) { print({ ok: false, error: e.message }); }
    fs.rmSync(STATE_FILE, { force: true });
  },

  async reload() {
    const page = await gamePage();
    await page.reload({ waitUntil: 'load' });
    print({ ok: true, url: page.url() });
  },

  async open() {
    const b = await browser();
    const page = await b.newPage();
    if (flags.device) await applyDevice(page, flags.device);
    await page.goto(flags.url || gameUrl(), { waitUntil: 'load' });
    print({ ok: true, url: page.url() });
  },

  async clients() { print(await bridgeRequest('GET', '/clients')); },

  async state() { print(await exec('state')); },

  async eval() {
    const code = flags.file ? fs.readFileSync(String(flags.file), 'utf8') : pos.join(' ');
    if (!code) die('eval needs code');
    if (flags.device && !useBridge) {
      // --device D: run in a fresh emulated tab (the main game tab is left untouched), then close it
      const b = await browser();
      const main = await gamePage();
      const temp = await b.newPage();
      try {
        await applyDevice(temp, flags.device);
        await temp.goto(flags.url || main.url(), { waitUntil: 'load' });
        await new Promise((r) => setTimeout(r, Number(flags.wait || 2500)));
        await temp.bringToFront();
        print(await temp.evaluate(code));
      } finally { await temp.close(); }
      return;
    }
    print(await exec('eval', { code }, Number(flags.timeout || 60000)));
  },

  async shot() {
    const file = outPath(pos[0], 'png');
    if (useBridge || flags.canvas) {
      const r = await exec('capture', { scale: Number(flags.scale || 1) });
      writeDataUrl(r.dataUrl, file);
      print({ ok: true, file, width: r.width, height: r.height, source: 'webgpu-canvas' });
      return;
    }
    const b = await browser();
    let page = await gamePage();
    let temp = null;
    if (flags.device) {
      // A separate emulated tab, so the main game tab is left untouched.
      temp = await b.newPage();
      await applyDevice(temp, flags.device);
      await temp.goto(flags.url || page.url(), { waitUntil: 'load' });
      await new Promise((r) => setTimeout(r, Number(flags.wait || 2500)));
      // --setup '<js>': run in the emulated tab before the capture (may return a promise), e.g. fire a scenario.
      if (flags.setup) await temp.evaluate(flags.setup);
      page = temp;
    } else if (flags.wait) {
      await new Promise((r) => setTimeout(r, Number(flags.wait)));
    }
    await page.bringToFront();
    await page.screenshot({ path: file, captureBeyondViewport: false });
    if (temp) await temp.close();
    print({ ok: true, file, source: 'cdp', device: flags.device || null });
  },

  async audio() {
    const sec = Number(pos[0] || 3);
    const file = outPath(pos[1], 'wav');
    const r = await exec('audio', { seconds: sec, during: flags.during || null }, (sec + 30) * 1000);
    writeDataUrl(r.wav, file);
    const evFile = file.replace(/\.wav$/, '') + '.events.json';
    fs.writeFileSync(evFile, JSON.stringify({ sampleRate: r.sampleRate, startTime: r.startTime, listener: r.listener, events: r.events }, null, 2));
    print({ ok: true, file, events: evFile, seconds: r.seconds, sampleRate: r.sampleRate, eventCount: r.events.length, peak: r.peak, rms: r.rms });
  },

  async scenario() { print(await exec('scenario', { name: pos[0], seed: flags.seed ? Number(flags.seed) : undefined })); },
  async aim() { print(await exec('aim', { deg: Number(pos[0]) })); },
  async fire() { print(await exec('fire')); },
  async 'wait-turn'() { print(await exec('waitTurn', { timeoutMs: Number(flags.timeout || 60000) }, Number(flags.timeout || 60000) + 5000)); },
  async perf() { print(await exec('perf')); },
  async logs() { print(await exec('logs', { n: Number(flags.n || 100) })); },

  async emulate() {
    const page = await gamePage();
    await applyDevice(page, pos[0] || 'off');
    print({ ok: true, device: pos[0] || 'off' });
  },

  async click() {
    const page = await gamePage();
    const [x, y] = pos.map(Number);
    if (flags.touch) await page.touchscreen.tap(x, y);
    else await page.mouse.click(x, y);
    print({ ok: true });
  },

  async drag() {
    const page = await gamePage();
    const [x0, y0, x1, y1] = pos.map(Number);
    const steps = Number(flags.steps || 12);
    if (flags.touch) {
      await page.touchscreen.touchStart(x0, y0);
      for (let i = 1; i <= steps; i++) await page.touchscreen.touchMove(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
      await page.touchscreen.touchEnd();
    } else {
      await page.mouse.move(x0, y0);
      await page.mouse.down();
      await page.mouse.move(x1, y1, { steps });
      if (!flags['no-release']) await page.mouse.up();
    }
    print({ ok: true });
  },

  async video() {
    const sec = Number(pos[0] || 4);
    const file = outPath(pos[1], 'mp4');
    const page = await gamePage();
    await page.bringToFront();
    const client = await page.createCDPSession();
    const dir = fs.mkdtempSync(path.join(CAP_DIR, 'frames-'));
    const frames = [];
    client.on('Page.screencastFrame', async (f) => {
      const n = frames.length;
      const fp = path.join(dir, `f${String(n).padStart(5, '0')}.jpg`);
      fs.writeFileSync(fp, Buffer.from(f.data, 'base64'));
      frames.push({ fp, t: f.metadata.timestamp });
      client.send('Page.screencastFrameAck', { sessionId: f.sessionId }).catch(() => {});
    });
    if (flags.during) await exec('eval', { code: flags.during });
    await client.send('Page.startScreencast', { format: 'jpeg', quality: 85, everyNthFrame: 1 });
    await new Promise((r) => setTimeout(r, sec * 1000));
    await client.send('Page.stopScreencast');
    await new Promise((r) => setTimeout(r, 300));
    if (frames.length < 2) die('no frames captured');
    const list = frames.map((f, i) => {
      const dur = i + 1 < frames.length ? Math.max(0.001, frames[i + 1].t - f.t) : 1 / 30;
      return `file '${f.fp}'\nduration ${dur.toFixed(4)}`;
    }).join('\n') + `\nfile '${frames[frames.length - 1].fp}'\n`;
    const listFile = path.join(dir, 'list.txt');
    fs.writeFileSync(listFile, list);
    const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-vsync', 'vfr', '-pix_fmt', 'yuv420p', file]);
    if (r.status !== 0) die(`ffmpeg failed: ${r.stderr}`);
    fs.rmSync(dir, { recursive: true, force: true });
    print({ ok: true, file, frames: frames.length, seconds: sec });
  },
};

if (!cmd || !commands[cmd]) {
  console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
  process.exit(cmd ? 1 : 0);
}

try {
  await commands[cmd]();
} finally {
  if (_browser) _browser.disconnect();
}
