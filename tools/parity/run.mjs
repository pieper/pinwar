#!/usr/bin/env node
// Drive tools/parity/harness.html in the pwctl debug Chrome and report.
// Usage: node tools/parity/run.mjs [--games 50] [--turns 30] [--speed 1] [--seed 1000]
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map((s) => s.trim().split(/\s+/)));
const info = JSON.parse(fs.readFileSync(path.join(ROOT, '.pinwar-debug.json'), 'utf8'));
const port = Number(process.env.PINWAR_CDP_PORT || 9341);
const qs = new URLSearchParams({ games: args.games || '50', turns: args.turns || '30', speed: args.speed || '1', seed: args.seed || '1000' });
const url = `https://localhost:${info.port}/tools/parity/harness.html?${qs}`;

const browser = await puppeteer.connect({ browserURL: `http://127.0.0.1:${port}`, defaultViewport: null, protocolTimeout: 900000 });
const page = await browser.newPage();
const t0 = Date.now();
try {
  await page.goto(url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__parity && window.__parity.done, { timeout: 900000, polling: 500 });
  const r = await page.evaluate(() => window.__parity);
  r.wallSeconds = +((Date.now() - t0) / 1000).toFixed(1);
  console.log(JSON.stringify(r, null, 2));
  process.exitCode = r.ok ? 0 : 1;
} finally {
  await page.close();
  browser.disconnect();
}
