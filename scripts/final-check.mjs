// 最终验证：全新 profile 启动正式构建 → 轮询后台 50 板预热 → 报表页全量数据 + 截图
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9339;
const profileDir = `${process.cwd()}\\tmp-headless\\final-profile`;
const edge = spawn(EDGE, [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profileDir}`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--disable-extensions', '--disable-component-extensions-with-background-pages',
  '--window-size=1600,1000', 'about:blank',
], { stdio: 'ignore' });

const logs = [];
for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) break; } catch {}
  await sleep(500);
}
const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('http://127.0.0.1:4174/#/count')}`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
  else if (m.method === 'Runtime.consoleAPICalled') logs.push(`[${m.params.type}] ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400)}`);
  else if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
});
const send = (method, params = {}) => { const my = ++id; return new Promise((resolve, reject) => { pending.set(my, { resolve, reject }); ws.send(JSON.stringify({ id: my, method, params })); }); };
const evalJs = async (expression, awaitPromise = false) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) return { __error: r.exceptionDetails.exception?.description ?? r.exceptionDetails.text };
  return r.result?.value;
};
await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

await sleep(8000);
const renderer = await evalJs(`window.ColonyLab ? window.ColonyLab.rendererInfo() : 'NO_API'`);
console.log('renderer:', renderer);

const idbPoll = `(async () => {
  const db = await new Promise((res, rej) => { const r = indexedDB.open('colony-scope-db'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
  const get = (store, key) => new Promise((res) => { const g = db.transaction(store,'readonly').objectStore(store).get(key); g.onsuccess = () => res(g.result); g.onerror = () => res(null); });
  const count = (store) => new Promise((res) => { const c = db.transaction(store,'readonly').objectStore(store).count(); c.onsuccess = () => res(c.result); c.onerror = () => res(-1); });
  const meta = await get('meta', 'bench-warmed-v1');
  return JSON.stringify({ warmed: meta?.value ?? null, results: await count('results'), plates: await count('plates'), samples: await count('samples') });
})()`;

let state = null;
for (let i = 0; i < 45; i++) {
  state = await evalJs(idbPoll, true);
  console.log(`poll ${i}:`, state);
  if (state && typeof state === 'string' && state.includes('"warmed":"1"')) break;
  await sleep(4000);
}

await evalJs(`window.location.hash = '#/reports'`);
await sleep(7000);
const rep = await evalJs(`(() => {
  const meta = document.querySelector('#report-meta')?.textContent ?? 'NO_META';
  const rows = Array.from(document.querySelectorAll('.report-table tbody tr'));
  const finalCells = Array.from(document.querySelectorAll('.report-table tbody tr td:nth-child(6)')).map(td => td.textContent.trim());
  const cfuCells = Array.from(document.querySelectorAll('.report-table tbody tr td:nth-child(10)')).map(td => td.textContent.trim()).filter(Boolean);
  return JSON.stringify({ hash: location.hash, meta, tableRows: rows.length, finalCountCells: finalCells.filter(Boolean).length, cfuSample: cfuCells.slice(0, 10) });
})()`);
console.log('REPORTS:', rep);
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync('tmp-headless/final-reports-full.png', Buffer.from(shot.data, 'base64'));
console.log('screenshot -> tmp-headless/final-reports-full.png');
console.log('--- console (' + logs.length + ') ---');
for (const l of logs.slice(0, 30)) console.log(l);
writeFileSync('tmp-headless/final-console.txt', logs.join('\n'));
ws.close();
edge.kill();
setTimeout(() => process.exit(0), 800);
