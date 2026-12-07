import './styles.css';
import { startApp } from './app';

const root = document.getElementById('app');
if (!root) throw new Error('缺少 #app 根节点');

startApp(root).catch((err) => {
  console.error(err);
  root.innerHTML = `<div style="padding:40px;font-family:system-ui">
    <h1>系统启动失败</h1>
    <pre style="white-space:pre-wrap">${String(err?.stack ?? err)}</pre>
  </div>`;
});
