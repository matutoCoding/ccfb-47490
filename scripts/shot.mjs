/** 视觉截图：播种后在打光页切换三种模式截图，确认 WebGL 成像画面。node scripts/shot.mjs */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(root, 'debug-out'), { recursive: true });
const PORT = 4182;
const URL = `http://127.0.0.1:${PORT}/`;
const exe = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
].find((p) => existsSync(p));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], { cwd: root, stdio: 'ignore' });
for (let i = 0; i < 60; i++) {
  try {
    if ((await fetch(URL)).ok) break;
  } catch {}
  await sleep(500);
}

const browser = await puppeteer.launch({
  executablePath: exe,
  headless: true,
  args: ['--no-sandbox', '--window-size=1440,1000', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist'],
});
try {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 1000 });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => !!window.__COLONY__);
  await page.evaluate(async () => window.__COLONY__.seedTestDataset(true));

  for (const [route, name, waitMs] of [
    ['#/imaging/plate-test-005', 'imaging-bottom', 2500],
    ['#/count/plate-test-005', 'count-dense', 6000],
    ['#/samples', 'samples', 1200],
  ]) {
    await page.goto(URL + route, { waitUntil: 'networkidle0' });
    await sleep(waitMs);
    await page.screenshot({ path: join(root, 'debug-out', `shot-${name}.png`) });
    console.log('shot', name);
  }

  // 打光页切换顶光/暗场
  await page.goto(URL + '#/imaging/plate-test-005', { waitUntil: 'networkidle0' });
  await sleep(2000);
  const switchMode = async (label) => {
    const btns = await page.$$('.light-switch button');
    const idx = label === 'top' ? 0 : label === 'bottom' ? 1 : 2;
    await btns[idx].click();
    await sleep(2200);
    await page.screenshot({ path: join(root, 'debug-out', `shot-imaging-${label}.png`) });
    console.log('shot imaging', label);
  };
  await switchMode('top');
  await switchMode('dark');

  console.log('page errors:', errors.length ? errors : 'none');
} finally {
  await browser.close();
  server.kill();
}
