// 快速 GL 探针：启动无头 Edge 打开应用，收集所有 console/异常，定位 DishRenderer 失败原因
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';

const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const PORT = 9335;
const profileDir = `${process.cwd()}\\tmp-headless\\gl-probe-profile`;
const edge = spawn(EDGE, [
  '--headless=new', '--no-first-run', '--no-default-browser-check',
  `--remote-debugging-port=${PORT}`, `--user-data-dir=${profileDir}`,
  '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
  'about:blank',
], { stdio: 'ignore' });

async function waitDT(n = 60) {
  for (let i = 0; i < n; i++) {
    try { const r = await fetch(`http://127.0.0.1:${PORT}/json/version`); if (r.ok) return; } catch {}
    await sleep(500);
  }
  throw new Error('no devtools');
}
await waitDT();
const target = await (await fetch(`http://127.0.0.1:${PORT}/json/new?${encodeURIComponent('http://127.0.0.1:4174/#/count')}`, { method: 'PUT' })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0; const pending = new Map();
await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { const p = pending.get(m.id); pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
  else if (m.method === 'Runtime.consoleAPICalled') {
    const args = m.params.args.map((a) => a.value ?? a.description ?? a.type).join(' ');
    console.log(`[console.${m.params.type}]`, args.slice(0, 1200));
  } else if (m.method === 'Runtime.exceptionThrown') {
    console.log('[exception]', m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
  }
});
function send(method, params = {}) { const my = ++id; return new Promise((resolve, reject) => { pending.set(my, { resolve, reject }); ws.send(JSON.stringify({ id: my, method, params })); }); }
await send('Runtime.enable');
await send('Log.enable');

await sleep(9000);
const info = await send('Runtime.evaluate', { expression: `window.ColonyLab ? window.ColonyLab.rendererInfo() : 'NO_API'`, returnByValue: true });
console.log('rendererInfo =>', info.result.value);

// 直接在页面里手工测试 webgl2 上下文 + 着色器编译，定位是否 GLSL 问题
const probe = await send('Runtime.evaluate', {
  expression: `(() => {
    try {
      const c = document.createElement('canvas'); c.width = 768; c.height = 768;
      const gl = c.getContext('webgl2', { antialias:false, alpha:false, preserveDrawingBuffer:true });
      if (!gl) return 'NO_CONTEXT';
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const rend = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
      const vs = \`#version 300 es
      void main(){ vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)); gl_Position = vec4(p*2.0-1.0,0.0,1.0); }\`;
      const fs = \`#version 300 es
      precision highp float; out vec4 o; void main(){ o = vec4(1.0,0.0,0.0,1.0); }\`;
      function sh(t,s){ const x=gl.createShader(t); gl.shaderSource(x,s); gl.compileShader(x); if(!gl.getShaderParameter(x,gl.COMPILE_STATUS)) return 'SHADER_ERR: '+gl.getShaderInfoLog(x); return 'OK'; }
      const a = sh(gl.VERTEX_SHADER, vs); const b = sh(gl.FRAGMENT_SHADER, fs);
      return JSON.stringify({ rend, vs: a, fs: b });
    } catch (e) { return 'THROW: ' + e.stack; }
  })()`,
  returnByValue: true,
});
console.log('GL probe =>', probe.result.value);

ws.close();
edge.kill();
setTimeout(() => process.exit(0), 500);
