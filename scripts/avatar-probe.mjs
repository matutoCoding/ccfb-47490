// 定位截图右缘的卡通头像属于哪个元素
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9336;
const edge = spawn(EDGE, [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${process.cwd()}\\tmp-headless\\avatar-profile`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  '--disable-extensions', '--disable-component-extensions-with-background-pages',
  'about:blank',
], { stdio: 'ignore' });

for (let i = 0; i < 60; i++) {
  try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) break; } catch {}
  await sleep(500);
}
const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('http://127.0.0.1:4174/#/review')}`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
});
const send = (method, params = {}) => { const my = ++id; return new Promise((resolve, reject) => { pending.set(my, { resolve, reject }); ws.send(JSON.stringify({ id: my, method, params })); }); };
await send('Runtime.enable');
await send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false });
await sleep(8000);

const probe = await send('Runtime.evaluate', {
  expression: `(() => {
    const hits = [];
    const pts = [[1572,487],[1560,500],[1580,470],[1572,525]];
    for (const [x,y] of pts) {
      const stack = document.elementsFromPoint(x,y).slice(0,5).map(e => e.tagName + '#' + e.id + '.' + String(e.className).slice(0,60));
      hits.push({ pt: [x,y], stack });
    }
    const near = [];
    for (const el of document.querySelectorAll('body *')) {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      if (r.right > 1530 && r.width >= 24 && r.width <= 110 && r.height >= 24 && r.height <= 110 && r.top > 350 && r.top < 700) {
        near.push({ tag: el.tagName, id: el.id, cls: String(el.className).slice(0,100), pos: st.position, rect: [r.x|0,r.y|0,r.width|0,r.height|0], html: el.outerHTML.slice(0,260) });
      }
    }
    const imgs = Array.from(document.querySelectorAll('img,canvas')).map(e => ({ tag: e.tagName, src: (e.src||'').slice(0,120), cls: String(e.className).slice(0,60) }));
    return JSON.stringify({ hits, near, imgsCount: imgs.length, imgs: imgs.slice(0, 20), bodyChildren: Array.from(document.body.children).map(e=>e.tagName+'#'+e.id+'.'+String(e.className).slice(0,60)) }, null, 1);
  })()`,
  returnByValue: true,
});
console.log(probe.result.value);
ws.close(); edge.kill();
setTimeout(() => process.exit(0), 500);
