// 最终端到端：普通启动（非 selftest）→ 等待后台 50 板预热落库 → 报表页全量数据截图
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9337;
const edge = spawn(EDGE, [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${process.cwd()}\\tmp-headless\\warmup-profile`,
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
  else if (m.method === 'Runtime.consoleAPICalled') logs.push(`[${m.params.type}] ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
  else if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text));
});
const send = (method, params = {}) => { const my = ++id; return new Promise((resolve, reject) => { pending.set(my, { resolve, reject }); ws.send(JSON.stringify({ id: my, method, params })); }); };
await send('Runtime.enable');
await send('Page.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });

// 等待后台预热标记（最多 200s）
const waitRes = await send('Runtime.evaluate', {
  awaitPromise: true, returnByValue: true,
  expression: `new Promise((resolve) => {
    const t0 = Date.now();
    const check = () => {
      const req = indexedDB.open('colony-scope-db');
      req.onsuccess = () => {
        const db = req.result;
        try {
          const g = db.transaction('meta','readonly').objectStore('meta').get('bench-warmed-v1');
          g.onsuccess = () => {
            if (g.result && g.result.value === '1') {
              const c = db.transaction('results','readonly').objectStore('results').count();
              c.onsuccess = () => resolve(JSON.stringify({ warmed: true, results: c.result, ms: Date.now()-t0 }));
              c.onerror = () => resolve(JSON.stringify({ warmed: true, results: null }));
            } else if (Date.now()-t0 > 200000) resolve(JSON.stringify({ warmed: false, value: g.result?.value ?? null, ms: Date.now()-t0 }));
            else setTimeout(check, 3000);
          };
          g.onerror = () => resolve('meta-get-error');
        } catch (e) { resolve('tx-error: ' + e.message); }
      };
      req.onerror = () => resolve('open-error');
    };
    check();
  })`,
});
console.log('warmup:', waitRes.result.value);

// 打开报表页验证全量数据
await send('Runtime.evaluate', { expression: `location.hash='#/reports'` });
await sleep(5000);
const rep = await send('Runtime.evaluate', {
  returnByValue: true,
  expression: `(() => {
    const meta = document.querySelector('#report-meta')?.textContent ?? '';
    const rows = Array.from(document.querySelectorAll('.report-table tbody tr'));
    const counted = rows.filter(tr => /\\d/.test(tr.children[4]?.textContent ?? '')).length;
    const cfuCells = Array.from(document.querySelectorAll('.report-table tbody tr td:nth-child(10)')).map(td => td.textContent.trim()).filter(Boolean).slice(0, 8);
    return JSON.stringify({ meta, totalRows: rows.length, countedRows: counted, cfuSample: cfuCells });
  })()`,
});
console.log('reports:', rep.result.value);
const shot = await send('Page.captureScreenshot', { format: 'png' });
writeFileSync('tmp-headless/final-reports.png', Buffer.from(shot.data, 'base64'));
console.log('screenshot saved tmp-headless/final-reports.png');
console.log('--- console logs (' + logs.length + ') ---');
for (const l of logs.slice(0, 25)) console.log(l);
writeFileSync('tmp-headless/warmup-console.txt', logs.join('\n'));
ws.close(); edge.kill();
setTimeout(() => process.exit(0), 800);
