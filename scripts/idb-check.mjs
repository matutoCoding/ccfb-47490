// 检查 warmup-profile 的 IndexedDB 预热结果，并导航报表页截图
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9338;
const edge = spawn(EDGE, [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${process.cwd()}\\tmp-headless\\warmup-profile`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--disable-extensions', '--disable-component-extensions-with-background-pages',
  '--window-size=1600,1000', 'about:blank',
], { stdio: 'ignore' });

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
});
const send = (method, params = {}) => { const my = ++id; return new Promise((resolve, reject) => { pending.set(my, { resolve, reject }); ws.send(JSON.stringify({ id: my, method, params })); }); };
await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(6000);

const idb = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(async () => {
    const db = await new Promise((res, rej) => { const r = indexedDB.open('colony-scope-db'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const meta = await new Promise((res) => { const g = db.transaction('meta','readonly').objectStore('meta').get('bench-warmed-v1'); g.onsuccess = () => res(g.result?.value ?? null); g.onerror = () => res('err'); });
    const n = await new Promise((res) => { const c = db.transaction('results','readonly').objectStore('results').count(); c.onsuccess = () => res(c.result); c.onerror = () => res(-1); });
    const samples = await new Promise((res) => { const c = db.transaction('samples','readonly').objectStore('samples').count(); c.onsuccess = () => res(c.result); });
    const plates = await new Promise((res) => { const c = db.transaction('plates','readonly').objectStore('plates').count(); c.onsuccess = () => res(c.result); });
    const totals = await new Promise((res) => { const r = db.transaction('results','readonly').objectStore('results').getAll(); r.onsuccess = () => res(r.result.map(x => x.plateId + ':' + x.total + '/' + x.status)); });
    return JSON.stringify({ meta, results: n, samples, plates, totals: totals.slice(0, 8), totalCount: totals.length });
  })()`,
  awaitPromise: true,
});
console.log('IDB =>', idb.result.value);

await send('Runtime.evaluate', { expression: `window.location.hash = '#/reports'` });
await sleep(6000);
const rep = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => {
    const meta = document.querySelector('#report-meta')?.textContent ?? 'NO_META';
    const rows = Array.from(document.querySelectorAll('.report-table tbody tr'));
    const finalCells = Array.from(document.querySelectorAll('.report-table tbody tr td:nth-child(6)')).map(td => td.textContent.trim());
    return JSON.stringify({ hash: location.hash, meta, tableRows: rows.length, finalSample: finalCells.slice(0, 12) });
  })()`,
});
console.log('REPORTS =>', rep.result.value);
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync('tmp-headless/final-reports2.png', Buffer.from(shot.data, 'base64'));
console.log('shot saved');
ws.close(); edge.kill();
setTimeout(() => process.exit(0), 800);
