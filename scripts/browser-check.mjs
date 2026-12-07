// 无头浏览器验证：启动 Edge(WebGL2/SwiftShader) → CDP 采集控制台错误 →
// 等待 ?selftest=1 的真实 WebGL 50 板结果 → 逐路由截图。
// 用法：node scripts/browser-check.mjs [modes]   例如 node scripts/browser-check.mjs back
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4174';
const PORT = Number(process.env.CDP_PORT ?? 9334);
const MODES = process.argv[2] ?? 'back';
const OUT_DIR = 'tmp-headless';
mkdirSync(OUT_DIR, { recursive: true });
const profileDir = `${process.cwd()}\\${OUT_DIR}\\cdp-profile`;

const edge = spawn(EDGE, [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`,
  `--user-data-dir=${profileDir}`,
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--ignore-gpu-blocklist',
  '--disable-extensions',
  '--disable-component-extensions-with-background-pages',
  '--window-size=1600,1000',
  'about:blank',
], { stdio: ['ignore', 'pipe', 'pipe'] });
edge.stdout.on('data', () => {});
edge.stderr.on('data', () => {});

const errors = [];
function log(...a) { console.log('[browser-check]', ...a); }

async function waitForDevTools(retries = 60) {
  for (let i = 0; i < retries; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
      if (r.ok) return await r.json();
    } catch {}
    await sleep(500);
  }
  throw new Error('DevTools 端点未就绪');
}

async function newPageTarget(url) {
  // 新版 Chrome/Edge 要求 PUT 创建目标
  let res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`, { method: 'PUT' });
  if (!res.ok) res = await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent(url)}`);
  if (!res.ok) throw new Error(`创建目标失败 ${res.status}`);
  return await res.json();
}

function cdpConnect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const pending = new Map();
  const listeners = [];
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', reject);
  });
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(JSON.stringify(msg.error)));
      else resolve(msg.result);
    } else if (msg.method) {
      for (const fn of listeners) fn(msg);
    }
  });
  async function send(method, params = {}) {
    await ready;
    const myId = ++id;
    return new Promise((resolve, reject) => {
      pending.set(myId, { resolve, reject });
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
  }
  function onEvent(fn) { listeners.push(fn); }
  function close() { try { ws.close(); } catch {} }
  return { send, onEvent, close };
}

try {
  await waitForDevTools();
  log('DevTools 就绪');
  const target = await newPageTarget(`${BASE}/?selftest=1&modes=${MODES}`);
  const cdp = cdpConnect(target.webSocketDebuggerUrl);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Log.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

  cdp.onEvent((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push('exception: ' + (d.exception?.description ?? d.text));
    } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push('console.error: ' + msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
      errors.push('log: ' + msg.params.entry.text);
    }
  });

  // WebGL2 能力探测
  await sleep(1500);
  const glProbe = await cdp.send('Runtime.evaluate', {
    expression: `(() => { const c=document.createElement('canvas'); const g=c.getContext('webgl2'); return g ? (g.getParameter(g.RENDERER)||'webgl2-ok') : 'NO_WEBGL2'; })()`,
    returnByValue: true,
  });
  log('WebGL2:', glProbe.result.value);

  // 等待自检结果
  let selftest = null;
  for (let i = 0; i < 120; i++) {
    const r = await cdp.send('Runtime.evaluate', {
      expression: `window.__COLONY_LAB_SELFTEST__ ? JSON.stringify(window.__COLONY_LAB_SELFTEST__) : null`,
      returnByValue: true,
    });
    if (r.result.value) { selftest = JSON.parse(r.result.value); break; }
    await sleep(1000);
  }
  if (!selftest) {
    log('!! 自检结果超时');
    const title = await cdp.send('Runtime.evaluate', { expression: 'document.title', returnByValue: true });
    log('document.title =', title.result.value);
  } else {
    writeFileSync(`${OUT_DIR}/gl-selftest-${MODES}.json`, JSON.stringify(selftest, null, 1));
    const modesObj = selftest.modes ?? Object.fromEntries(
      Object.entries(selftest).filter(([k]) => k === 'back' || k === 'dark' || k === 'top'),
    );
    for (const [m, rep] of Object.entries(modesObj)) {
      log(`GL 自检 mode=${m} engine=${rep.renderer} pass=${rep.passCount}/50 maxErr=${rep.maxErrorPct}% mean=${rep.meanErrorPct}% maxMs=${rep.maxTotalMs} meanMs=${rep.meanTotalMs} worst=${rep.worstPlateId}`);
      const bad = rep.rows.filter((r) => r.err > 5);
      if (bad.length) log('  超5%板:', bad.map((r) => `${r.id}:${r.err}%(T${r.true}/D${r.det})`).join(' '));
    }
  }

  const apiInfo = await cdp.send('Runtime.evaluate', { expression: `window.ColonyLab ? window.ColonyLab.rendererInfo() : 'NO_API'`, returnByValue: true });
  log('ColonyLab renderer:', apiInfo.result.value);

  // 逐页截图（hash 路由）
  const routes = ['count', 'plates', 'lighting', 'samples', 'review', 'reports'];
  for (const route of routes) {
    await cdp.send('Runtime.evaluate', { expression: `location.hash='#/${route}'` });
    await sleep(3500);
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${OUT_DIR}/shot-${route}.png`, Buffer.from(shot.data, 'base64'));
    log('截图', route);
  }

  // 计数页交互后再截一张（基准面板需要滚动；截 count 顶部即可）
  log('控制台错误数:', errors.length);
  for (const e of errors.slice(0, 20)) log('  ERR>', e.slice(0, 300));
  writeFileSync(`${OUT_DIR}/console-errors.txt`, errors.join('\n'));
  cdp.close();
} catch (err) {
  console.error('browser-check 失败:', err);
  process.exitCode = 1;
} finally {
  edge.kill();
  setTimeout(() => process.exit(process.exitCode ?? 0), 800);
}
