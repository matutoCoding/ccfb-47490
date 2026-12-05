// 应用入口:哈希路由 + 顶部导航,组装六个页面

import './styles.css';
import { h, clear } from './dom.ts';
import { store } from './store.ts';
import { renderSamples } from './pages/samples.ts';
import { renderPlates } from './pages/plates.ts';
import { renderLighting } from './pages/lighting.ts';
import { renderCounting } from './pages/counting.ts';
import { renderReview } from './pages/review-page.ts';
import { renderReports } from './pages/reports.ts';

const ROUTES = [
  { hash: '#/samples', label: '样品', page: 'samples' },
  { hash: '#/plates', label: '平板', page: 'plates' },
  { hash: '#/lighting', label: '打光', page: 'lighting' },
  { hash: '#/counting', label: '计数', page: 'counting' },
  { hash: '#/review', label: '复核', page: 'review' },
  { hash: '#/reports', label: '报表', page: 'reports' },
] as const;

type PageName = (typeof ROUTES)[number]['page'];

function route(): { page: PageName; param?: string } {
  const hash = location.hash || '#/samples';
  const [path, param] = hash.replace(/^#\//, '').split('/');
  const known = ROUTES.find((r) => r.page === path);
  return { page: (known?.page ?? 'samples') as PageName, param };
}

function renderNav(active: PageName): HTMLElement {
  const bar = h('div', { class: 'topbar' },
    h('div', { class: 'brand' }, '🧫 菌落成像计数系统'),
  );
  for (const r of ROUTES) {
    bar.append(h('button', {
      class: 'nav-btn' + (r.page === active ? ' active' : ''),
      onclick: () => { location.hash = r.hash; },
    }, r.label));
  }
  return bar;
}

async function renderApp(): Promise<void> {
  const app = document.getElementById('app')!;
  clear(app);
  const { page, param } = route();
  app.append(renderNav(page));
  const main = h('div', { class: 'main' });
  app.append(main);

  switch (page) {
    case 'samples':
      renderSamples(main);
      break;
    case 'plates':
      renderPlates(main, (r) => { location.hash = `#/${r}`; });
      break;
    case 'lighting':
      if (param) renderLighting(main, param, (r) => { location.hash = `#/${r}`; });
      else location.hash = '#/plates';
      break;
    case 'counting':
      if (param) renderCounting(main, param, (r) => { location.hash = `#/${r}`; });
      else location.hash = '#/plates';
      break;
    case 'review':
      if (param) renderReview(main, param, (r) => { location.hash = `#/${r}`; });
      else renderReviewList(main);
      break;
    case 'reports':
      renderReports(main);
      break;
  }
}

/** 复核列表:展示待复核/已复核平板,点击进入复核工作台 */
function renderReviewList(main: HTMLElement): void {
  clear(main);
  main.append(
    h('h1', { class: 'page-title' }, '复核工作台'),
    h('p', { class: 'page-sub' }, '选择平板进行人工点选增删复核'),
  );
  const counted = store.plates.filter((p) => store.countFor(p.id));
  if (counted.length === 0) {
    main.append(h('div', { class: 'card empty' }, '暂无已计数平板,请先在「计数」页面运行分割'));
    return;
  }
  const table = h('table', {},
    h('thead', {}, h('tr', {},
      h('th', {}, '平板'), h('th', {}, '批号'), h('th', {}, '自动计数'),
      h('th', {}, '复核后'), h('th', {}, '状态'), h('th', {}, '操作'),
    )),
    h('tbody', {}),
  );
  const tbody = table.querySelector('tbody')!;
  for (const p of counted) {
    const sample = store.samples.find((s) => s.id === p.sampleId);
    const c = store.countFor(p.id)!;
    tbody.append(h('tr', {},
      h('td', { class: 'mono' }, p.code),
      h('td', {}, sample?.batchNo ?? '—'),
      h('td', { class: 'mono' }, String(c.autoCount)),
      h('td', { class: 'mono', style: 'font-weight:700;color:var(--accent)' }, String(c.finalCount)),
      h('td', {}, p.reviewed ? h('span', { class: 'tag green' }, '已复核') : h('span', { class: 'tag amber' }, '待复核')),
      h('td', {}, h('button', {
        class: 'btn small',
        onclick: () => { location.hash = `#/review/${p.id}`; },
      }, '进入复核')),
    ));
  }
  main.append(h('div', { class: 'card' }, table));
}

window.addEventListener('hashchange', renderApp);

async function boot(): Promise<void> {
  try {
    await store.loadAll();
  } catch (e) {
    console.error('加载本地数据失败', e);
  }
  await renderApp();
}

void boot();
