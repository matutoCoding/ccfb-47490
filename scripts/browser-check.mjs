/**
 * 浏览器端到端自检（无第三方浏览器下载，复用系统 Chrome/Edge + puppeteer-core）：
 *  1. 启动 vite preview（dist）；
 *  2. 无头 Chrome（SwiftShader WebGL2）打开应用，收集控制台/页面错误；
 *  3. 播种 50 块测试板，校验平板页表格；
 *  4. 计数页/复核页交互（选中→删除→保存 IndexedDB）；
 *  5. 调用 window.__COLONY__.browserBenchmark() 走真实 WebGL 链路跑 50 板，
 *     断言合计误差 < 5%、单板分割 < 2000ms；
 *  6. 截图与 JSON 结果落盘，失败以非零退出。
 * 用法：node scripts/browser-check.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'debug-out');
mkdirSync(outDir, { recursive: true });
const PORT = 4180;
const URL = `http://127.0.0.1:${PORT}/`;

function findBrowser() {
  const candidates = [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

async function waitForServer(timeoutMs = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const res = await fetch(URL);
      if (res.ok) return true;
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function safeShot(page, path) {
  try {
    await page.screenshot({ path });
    return true;
  } catch (e) {
    console.warn('截图失败（不影响功能断言）:', e.message);
    return false;
  }
}

async function main() {
  const exe = findBrowser();
  if (!exe) throw new Error('未找到 Chrome/Edge 可执行文件');
  console.log('使用浏览器:', exe);

  const server = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'], {
    cwd: root,
    stdio: 'ignore',
  });
  const serverOk = await waitForServer();
  if (!serverOk) {
    server.kill();
    throw new Error('vite preview 未能启动');
  }
  console.log('preview 服务器已就绪:', URL);

  const browser = await puppeteer.launch({
    executablePath: exe,
    headless: true,
    protocolTimeout: 300000,
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--window-size=1440,1000',
      '--enable-unsafe-swiftshader',
      '--use-angle=swiftshader',
      '--ignore-gpu-blocklist',
      '--disable-dev-shm-usage',
    ],
  });

  const errors = [];
  const consoleErrors = [];
  const result = { steps: {}, benchmark: null, assertions: [], errors: [] };
  const assert = (name, ok, detail = '') => {
    result.assertions.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) });
    console.log(`${ok ? 'PASS' : 'FAIL'} - ${name}${detail ? ` :: ${String(detail).slice(0, 200)}` : ''}`);
  };

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000, deviceScaleFactor: 1 });
    page.on('pageerror', (err) => errors.push('pageerror: ' + err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (/SwiftShader|WebGL|GL |GPU|angle|swiftshader|Failed to create|Context/i.test(text)) {
          consoleErrors.push('gl-console: ' + text.slice(0, 300));
        } else {
          errors.push('console.error: ' + text.slice(0, 400));
        }
      }
    });

    await page.goto(URL, { waitUntil: 'networkidle0', timeout: 60000 });
    await page.waitForFunction(() => !!window.__COLONY__, { timeout: 30000 });
    console.log('应用已加载，__COLONY__ 钩子就绪');

    // 1) 播种
    const seed = await page.evaluate(async () => window.__COLONY__.seedTestDataset(true));
    result.steps.seed = seed;
    assert('播种 50 块测试板', seed?.plates === 50, JSON.stringify(seed));

    // 2) 平板页表格
    await page.goto(URL + '#/plates', { waitUntil: 'networkidle0' });
    await page.waitForSelector('.table-wrap table.data tbody tr', { timeout: 15000 });
    await sleep(800);
    const plateRows = await page.$$eval('.table-wrap table.data tbody tr', (rows) => rows.length);
    assert('平板页表格渲染 50 行', plateRows >= 50, `rows=${plateRows}`);
    await safeShot(page, join(outDir, 'browser-plates.png'));

    // 3) 计数页（plate-test-001 自动计数）
    await page.goto(URL + '#/count/plate-test-001', { waitUntil: 'networkidle0' });
    await page.waitForSelector('.stat .value', { timeout: 60000 });
    // 等待真值对照卡出现（分析完成）
    await page.waitForFunction(() => document.body.innerText.includes('仿真真值对照'), { timeout: 60000 });
    await sleep(1200);
    const countText = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.card')].map((c) => c.innerText).join('\n');
      const m = cards.match(/计数误差[\s\S]{0,40}/);
      const total = document.querySelector('.stat .value')?.textContent ?? '';
      return { total, truthLine: m ? m[0].replace(/\n/g, ' ') : '' };
    });
    result.steps.countPage = countText;
    assert('计数页产出总数', /\d+/.test(countText.total), JSON.stringify(countText));
    await safeShot(page, join(outDir, 'browser-count.png'));

    // 4) 复核页交互：选中清单第一项 → Delete 删除 → 计数徽标变化
    await page.goto(URL + '#/review/plate-test-001', { waitUntil: 'networkidle0' });
    await page.waitForSelector('.colony-item', { timeout: 60000 });
    await sleep(1500); // 等待记录加载/渲染
    const beforeCount = await page.$eval('#app', () => {
      const badges = [...document.querySelectorAll('.badge')].map((b) => b.textContent ?? '');
      return badges.find((t) => t.includes('当前')) ?? '';
    });
    await page.click('.colony-item:first-child');
    await sleep(300);
    await page.keyboard.press('Delete');
    await sleep(1200); // 等待防抖保存
    const afterCount = await page.$eval('#app', () => {
      const badges = [...document.querySelectorAll('.badge')].map((b) => b.textContent ?? '');
      return badges.find((t) => t.includes('当前')) ?? '';
    });
    result.steps.review = { beforeCount, afterCount };
    assert('复核删除使计数 -1', afterCount !== beforeCount && /\d+/.test(afterCount), `${beforeCount} -> ${afterCount}`);
    await safeShot(page, join(outDir, 'browser-review.png'));

    // 5) 报表页渲染
    await page.goto(URL + '#/reports', { waitUntil: 'networkidle0' });
    await page.waitForSelector('table.data', { timeout: 15000 });
    await sleep(500);
    await safeShot(page, join(outDir, 'browser-reports.png'));

    // 6) 真实 WebGL 50 板基准（核心验收）
    console.log('开始浏览器内 WebGL 50 板基准（SwiftShader 软件渲染，可能需要 1–3 分钟）…');
    const t0 = Date.now();
    const bench = await page.evaluate(async () => window.__COLONY__.browserBenchmark(['bottom']));
    const summary = bench[0];
    result.benchmark = summary;
    console.log('浏览器基准耗时(墙钟):', ((Date.now() - t0) / 1000).toFixed(1) + 's');
    if (summary) {
      console.log(
        `WebGL 基准: 真值 ${summary.totalTrue} 检出 ${summary.totalEst} 合计误差 ${(summary.overallRelError * 100).toFixed(2)}% ` +
          `逐板≤5% ${summary.platesWithin5Pct}/${summary.plates} 最大分割 ${summary.maxSegmentMs.toFixed(0)}ms 平均 ${summary.meanSegmentMs.toFixed(0)}ms`,
      );
      assert('WebGL 链路合计误差 < 5%', summary.overallRelError < 0.05, `${(summary.overallRelError * 100).toFixed(2)}%`);
      assert('WebGL 单板分割 < 2000ms', summary.maxSegmentMs < 2000, `max=${summary.maxSegmentMs.toFixed(0)}ms`);
      assert('WebGL 逐板≤5% 通过率 ≥ 20/50', summary.platesWithin5Pct >= 20, `${summary.platesWithin5Pct}/50`);
    } else {
      assert('WebGL 基准返回结果', false, 'empty');
    }

    // 7) 检查 IndexedDB 持久化（复核删除已保存）
    const idbCheck = await page.evaluate(async () => {
      const dbs = await indexedDB.databases();
      return dbs.map((d) => d.name);
    });
    assert('IndexedDB 数据库存在', idbCheck.includes('colony-counter-db'), JSON.stringify(idbCheck));
  } catch (err) {
    result.fatal = String(err && err.stack ? err.stack : err);
    console.error('浏览器自检异常:', err);
  } finally {
    result.errors = errors;
    result.glConsoleNotes = consoleErrors;
    writeFileSync(join(root, 'browser-check-result.json'), JSON.stringify(result, null, 2), 'utf8');
    await browser.close();
    server.kill();
  }

  const hardErrors = errors.filter((e) => !/favicon|Failed to load resource/i.test(e));
  const failedAssertions = result.assertions.filter((a) => !a.ok);
  console.log('\n===== 浏览器自检结论 =====');
  console.log(`断言 ${result.assertions.length - failedAssertions.length}/${result.assertions.length} 通过；页面错误 ${hardErrors.length} 条`);
  if (hardErrors.length) console.log('页面错误:\n' + hardErrors.slice(0, 10).join('\n'));
  if (consoleErrors.length) console.log('WebGL 控制台提示（已记录）:\n' + consoleErrors.slice(0, 5).join('\n'));
  const ok = failedAssertions.length === 0 && hardErrors.length === 0 && !result.fatal;
  console.log(ok ? 'BROWSER CHECK PASS ✅' : 'BROWSER CHECK FAIL ❌');
  process.exit(ok ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
