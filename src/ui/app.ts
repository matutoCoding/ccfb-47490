/**
 * 应用外壳：顶栏导航 + 哈希路由 + 全局数据上下文。
 * 六个页面：样品 / 平板 / 打光 / 计数 / 复核 / 报表。
 */
import '../styles.css';
import { loadAll, type DBData } from '../db/repository';
import { isWebGL2Available, DishGLRenderer } from '../imaging/glRenderer';
import { generateTestPlates } from '../core/simulator';
import { h, toast as showToast } from './dom';
import { renderSamplesPage } from './pages/samples';
import { renderPlatesPage } from './pages/plates';
import { renderImagingPage } from './pages/imaging';
import { renderCountPage } from './pages/count';
import { renderReviewPage } from './pages/review';
import { renderReportsPage } from './pages/reports';
import { runBrowserBenchmark } from '../services/browserEval';
import { batchCountPlates } from '../services/batchCount';
import { ensureTestDataset } from '../db/repository';
import type { BenchmarkSummary } from '../core/types';

export type ToastKind = 'info' | 'ok' | 'err' | 'warn';

export interface AppContext {
  data: DBData;
  reload: () => Promise<void>;
  go: (route: string) => void;
  toast: (msg: string, kind?: ToastKind, timeout?: number) => void;
  webgl: boolean;
}

export interface PageResult {
  el: HTMLElement;
  destroy?: () => void;
}

type PageRenderer = (ctx: AppContext, param: string | null) => PageResult | HTMLElement;

const ROUTES: { key: string; label: string; icon: string; render: PageRenderer }[] = [
  { key: 'samples', label: '样品', icon: '🧪', render: renderSamplesPage },
  { key: 'plates', label: '平板', icon: '🧫', render: renderPlatesPage },
  { key: 'imaging', label: '打光成像', icon: '💡', render: renderImagingPage },
  { key: 'count', label: '自动计数', icon: '🔢', render: renderCountPage },
  { key: 'review', label: '人工复核', icon: '✅', render: renderReviewPage },
  { key: 'reports', label: '检测报表', icon: '📊', render: renderReportsPage },
];

function parseHash(): { page: string; param: string | null } {
  const raw = window.location.hash.replace(/^#\/?/, '');
  const [path, query] = raw.split('?');
  const segs = path.split('/').filter(Boolean);
  const page = segs[0] ?? 'plates';
  const param = segs[1] ?? null;
  void query;
  return { page, param };
}

export function createApp(): void {
  const webgl = isWebGL2Available();

  const logo = h(
    'svg',
    { class: 'brand-logo', viewBox: '0 0 32 32', 'aria-hidden': 'true' },
    h('circle', { cx: 16, cy: 16, r: 14, fill: '#e8f4f8', stroke: '#67e8f9', 'stroke-width': 1.6 }),
    h('circle', { cx: 12, cy: 13, r: 3, fill: '#d97706' }),
    h('circle', { cx: 20, cy: 12, r: 2.4, fill: '#ef4444' }),
    h('circle', { cx: 18, cy: 21, r: 3.2, fill: '#65a30d' }),
    h('circle', { cx: 11, cy: 21, r: 1.8, fill: '#a16207' }),
  );

  const nav = h('nav', { class: 'nav', 'aria-label': '主导航' });
  for (const r of ROUTES) {
    nav.append(h('a', { href: `#/${r.key}`, 'data-route': r.key }, `${r.icon} ${r.label}`));
  }

  const backendPill = h('span', { class: 'backend-pill', title: '成像渲染后端' }, webgl ? 'WebGL2 就绪' : 'CPU 渲染回退');

  const topbar = h(
    'header',
    { class: 'topbar' },
    h('a', { class: 'brand', href: '#/plates' }, logo, h('span', {}, '菌落成像计数系统', h('small', {}, 'Colony Imaging & Counting'))),
    nav,
    h('div', { class: 'topbar-spacer' }),
    h('div', { class: 'topbar-meta' }, backendPill),
  );

  const view = h('main', { class: 'view', id: 'view' });
  const app = h('div', { id: 'app' }, topbar, view);
  document.body.append(app);

  let data: DBData = { samples: [], plates: [], counts: [] };
  let currentDestroy: (() => void) | null = null;
  let renderToken = 0;

  const ctx: AppContext = {
    get data() {
      return data;
    },
    reload: async () => {
      data = await loadAll();
      renderRoute();
    },
    go: (route: string) => {
      window.location.hash = `#/${route.replace(/^#?\//, '')}`;
    },
    toast: (msg: string, kind: ToastKind = 'info', timeout?: number) => showToast(msg, kind, timeout),
    webgl,
  };

  function renderRoute(): void {
    const token = ++renderToken;
    currentDestroy?.();
    currentDestroy = null;
    const { page, param } = parseHash();
    const route = ROUTES.find((r) => r.key === page) ?? ROUTES[1];
    for (const a of nav.querySelectorAll('a')) {
      a.classList.toggle('active', (a as HTMLElement).dataset.route === route.key);
    }
    view.replaceChildren();
    try {
      const result = route.render(ctx, param);
      const el = result instanceof HTMLElement ? result : result.el;
      if (result && !(result instanceof HTMLElement)) currentDestroy = result.destroy ?? null;
      view.append(el);
    } catch (err) {
      console.error('页面渲染失败', err);
      view.append(
        h('div', { class: 'card', style: { marginTop: '20px' } }, h('h3', { style: { color: 'var(--bad)' } }, '页面渲染出错'), h('pre', { class: 'small', style: { whiteSpace: 'pre-wrap' } }, String(err))),
      );
    }
    void token;
  }

  window.addEventListener('hashchange', renderRoute);

  // 启动：先加载数据再渲染
  loadAll()
    .then((d) => {
      data = d;
      renderRoute();
    })
    .catch((err) => {
      console.error(err);
      renderRoute();
      showToast('IndexedDB 初始化失败，部分功能不可用', 'err');
    });

  // 供无头浏览器自检 / 自动化验证调用
  (window as unknown as { __COLONY__: unknown }).__COLONY__ = {
    ctx,
    async seedTestDataset(force = false) {
      const res = await ensureTestDataset(force);
      data = await loadAll();
      renderRoute();
      return { samples: res.samples.length, plates: res.plates.length, created: res.created };
    },
    async browserBenchmark(modes: ('bottom' | 'top' | 'dark')[] = ['bottom']): Promise<BenchmarkSummary[]> {
      const d = await loadAll();
      const testPlates = d.plates.filter((p) => p.isTestSet).sort((a, b) => a.id.localeCompare(b.id));
      if (testPlates.length === 0) {
        await ensureTestDataset(false);
        const d2 = await loadAll();
        return runBrowserBenchmark(d2.plates.filter((p) => p.isTestSet), modes);
      }
      return runBrowserBenchmark(testPlates, modes);
    },
    async countAllTestPlates(): Promise<{ records: number; failed: number; totalMs: number }> {
      const d = await loadAll();
      const testPlates = d.plates.filter((p) => p.isTestSet).sort((a, b) => a.id.localeCompare(b.id));
      const result = await batchCountPlates(testPlates);
      data = await loadAll();
      renderRoute();
      return { records: result.records.length, failed: result.failed.length, totalMs: Math.round(result.totalMs) };
    },
    async glProbe(): Promise<unknown> {
      const probe = (attach: boolean) => {
        try {
          const canvas = document.createElement('canvas');
          if (attach) {
            canvas.style.position = 'fixed';
            canvas.style.left = '-9999px';
            canvas.style.top = '0';
            document.body.append(canvas);
          }
          const r = new DishGLRenderer(canvas);
          const spec = generateTestPlates()[4];
          const img = r.renderSpecAndRead(spec, 'bottom');
          const at = (x: number, y: number): number[] => {
            const i = (y * img.width + x) * 4;
            return [img.data[i], img.data[i + 1], img.data[i + 2]];
          };
          const samples = { centerAgar: at(480, 480), colonyArea: at(627, 277), emptyAgar: at(300, 300) };
          r.dispose();
          if (attach) canvas.remove();
          return { ok: true, samples };
        } catch (e) {
          return { ok: false, error: String(e instanceof Error ? e.stack ?? e.message : e) };
        }
      };
      return { detached: probe(false), attached: probe(true), contextAvailable: isWebGL2Available() };
    },
    renderRoute,
  };
}
