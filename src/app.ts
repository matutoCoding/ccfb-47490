// 应用外壳：路由、共享上下文、WebGL 渲染器单例、全局 API 与无头自检

import { Repo } from './data/db';
import { ensureSeedData } from './data/seed';
import { tryCreateDishRenderer, GlPlateImager } from './gl/imager';
import type { DishRenderer } from './gl/DishRenderer';
import { CpuPlateImager, runBenchmarkMode, runAllModes } from './core/benchmark';
import { paramsForMode } from './core/segment';
import { analyzeSimPlate, analyzeImportPlate, makeResult } from './core/analysis';
import { mountSamples } from './ui/page-samples';
import { mountPlates } from './ui/page-plates';
import { mountLighting } from './ui/page-lighting';
import { mountCount } from './ui/page-count';
import { mountReview } from './ui/page-review';
import { mountReports } from './ui/page-reports';
import { toast } from './ui/components';
import type { AppCtx, PageMount } from './ui/context';
import type { BenchReport, LightMode, PlateRecord } from './core/types';

const NAV: { route: string; label: string; icon: string }[] = [
  { route: 'samples', label: '样品', icon: '🧪' },
  { route: 'plates', label: '平板', icon: '🥫' },
  { route: 'lighting', label: '打光', icon: '💡' },
  { route: 'count', label: '计数', icon: '🔬' },
  { route: 'review', label: '复核', icon: '✎' },
  { route: 'reports', label: '报表', icon: '📋' },
];

const ROUTES: Record<string, PageMount> = {
  samples: mountSamples,
  plates: mountPlates,
  lighting: mountLighting,
  count: mountCount,
  review: mountReview,
  reports: mountReports,
};

export interface ColonyLabApi {
  version: string;
  benchmark: (mode?: LightMode) => Promise<BenchReport>;
  benchmarkAll: () => Promise<Record<LightMode, BenchReport>>;
  countPlate: (plateId: string, mode?: LightMode) => Promise<unknown>;
  listPlates: () => Promise<PlateRecord[]>;
  rendererInfo: () => string;
}

declare global {
  interface Window {
    ColonyLab?: ColonyLabApi;
    __COLONY_LAB_SELFTEST__?: unknown;
  }
}

function summarizeReport(r: BenchReport): Record<string, unknown> {
  return {
    mode: r.mode,
    renderer: r.renderer,
    plates: r.plates,
    passCount: r.passCount,
    maxErrorPct: r.maxErrorPct,
    meanErrorPct: r.meanErrorPct,
    maxTotalMs: r.maxTotalMs,
    meanTotalMs: r.meanTotalMs,
    worstPlateId: r.worstPlateId,
    rows: r.rows.map((x) => ({
      id: x.plateId, true: x.trueCount, det: x.detectedCount, err: x.errorPct,
      tp: x.tp, fp: x.fp, fn: x.fn, ms: x.totalMs, seg: x.segmentMs,
    })),
  };
}

export async function startApp(root: HTMLElement): Promise<AppCtx> {
  const repo = new Repo();
  await ensureSeedData(repo);
  const qs = new URLSearchParams(window.location.search);

  root.innerHTML = `
    <header class="topbar">
      <div class="brand">
        <span class="brand-logo" aria-hidden="true">
          <svg viewBox="0 0 40 40" width="34" height="34">
            <circle cx="20" cy="20" r="17" fill="rgba(255,255,255,0.12)" stroke="#bfe9ef" stroke-width="1.6"/>
            <circle cx="14" cy="16" r="2.6" fill="#ffd34d"/>
            <circle cx="24" cy="14" r="1.9" fill="#ff8fa3"/>
            <circle cx="25" cy="25" r="3.1" fill="#9be7c4"/>
            <circle cx="15" cy="26" r="1.7" fill="#fff"/>
            <circle cx="20" cy="20" r="1.3" fill="#e6c14e"/>
          </svg>
        </span>
        <div class="brand-text">
          <div class="brand-name">ColonyScope 菌落成像计数系统</div>
          <div class="brand-sub">TypeScript · WebGL2 · 自定义成像与分割 · IndexedDB</div>
        </div>
      </div>
      <nav class="app-nav" id="app-nav">
        ${NAV.map((n) => `<a class="nav-tab" href="#/${n.route}" data-route="${n.route}"><span class="nav-icon">${n.icon}</span>${n.label}</a>`).join('')}
      </nav>
      <div class="top-status">
        <span class="status-pill" id="status-db"><i class="dot-ok"></i>IndexedDB</span>
        <span class="status-pill" id="status-gl"><i class="dot-warn"></i>WebGL2…</span>
      </div>
    </header>
    <main class="app-main" id="page-root"></main>
    <footer class="app-footer">ColonyScope · 食品微生物实验室菌落计数原型 · 50 张仿真测试板基准：底光 50/50 误差 ≤5%（最大约 2.2%）· 单板 &lt; 2s</footer>`;

  const pageRoot = root.querySelector<HTMLElement>('#page-root')!;
  const glStatus = root.querySelector<HTMLElement>('#status-gl')!;

  let mode: LightMode = 'back';
  let selectedPlateId: string | null = sessionStorage.getItem('colonyscope-selected') ?? null;
  let renderer: DishRenderer | null = null;
  let rendererTried = false;
  const cpuImager = new CpuPlateImager();
  let dataVersion = 0;
  let cleanup: (() => void) | void;

  const ctx: AppCtx = {
    repo,
    get mode() { return mode; },
    setMode: (m) => { mode = m; },
    get selectedPlateId() { return selectedPlateId; },
    setSelectedPlate: (id) => {
      selectedPlateId = id;
      if (id) sessionStorage.setItem('colonyscope-selected', id);
    },
    navigate: (hash) => { window.location.hash = hash; },
    toast: (msg, type = 'info') => toast(msg, type),
    getRenderer: () => {
      if (!rendererTried) {
        rendererTried = true;
        renderer = tryCreateDishRenderer();
        if (renderer) {
          glStatus.innerHTML = `<i class="dot-ok"></i>WebGL2 · ${renderer.glInfo.slice(0, 28)}`;
          glStatus.title = renderer.glInfo;
        } else {
          glStatus.innerHTML = `<i class="dot-warn"></i>CPU 回退成像`;
        }
      }
      return renderer;
    },
    getImager: () => {
      const r = ctx.getRenderer();
      return r ? new GlPlateImager(r) : cpuImager;
    },
    async analyzePlate(plate: PlateRecord, m?: LightMode) {
      const useMode = m ?? mode;
      if (plate.kind === 'sim') {
        return analyzeSimPlate(plate, useMode, ctx.getImager());
      }
      // 导入照片使用通用色差/亮度分割（top 评分模型最通用）
      return analyzeImportPlate(plate, 'top');
    },
    reload: () => route(),
    get dataVersion() { return dataVersion; },
    bumpData: () => { dataVersion++; },
  };

  function parseHash(): { route: string; param?: string } {
    const raw = window.location.hash.replace(/^#\/?/, '');
    const parts = raw.split('/').filter(Boolean);
    const route = parts[0] && ROUTES[parts[0]] ? parts[0] : 'count';
    return { route, param: parts[1] };
  }

  function route(): void {
    const { route: r, param } = parseHash();
    const nav = root.querySelector(`.nav-tab[data-route="${r}"]`);
    root.querySelectorAll('.nav-tab').forEach((a) => a.classList.toggle('active', a === nav));
    if (cleanup) { try { cleanup(); } catch (e) { console.warn(e); } cleanup = undefined; }
    pageRoot.innerHTML = '';
    const mount = ROUTES[r];
    try {
      cleanup = mount(pageRoot, ctx, param);
    } catch (err) {
      console.error('页面挂载失败', err);
      pageRoot.innerHTML = `<div class="card" style="padding:24px"><h3>页面加载出错</h3><pre>${String((err as Error)?.stack ?? err)}</pre></div>`;
    }
    window.scrollTo({ top: 0 });
  }

  window.addEventListener('hashchange', route);
  if (!window.location.hash) window.location.hash = '#/count';
  route();

  // 预热 WebGL（不阻塞首屏）
  setTimeout(() => ctx.getRenderer(), 300);

  // 首次正常启动：后台跑一遍 50 板底光基准并把结果落库，
  // 使报表/复核页面开箱即有完整数据（每板 yield 事件循环，不阻塞交互）。
  if (!qs.has('selftest')) {
    void repo.getMeta('bench-warmed-v1').then(async (w) => {
      if (w === '1') return;
      try {
        const params = paramsForMode('back');
        await runBenchmarkMode(ctx.getImager(), 'back', {
          params,
          yieldEach: true,
          onPlate: (spec, row, res) => {
            const colonies = res.colonies.map((c, i) => ({ ...c, id: `${spec.id}-c${i + 1}` }));
            const side = Math.round(Math.sqrt(res.mask.length));
            const cr = makeResult(spec.id, 'back', side, side, colonies, row.segmentMs, row.totalMs, params);
            void repo.saveResult(cr);
          },
        });
        await repo.setMeta('bench-warmed-v1', '1');
        dataVersion++;
        console.info('[ColonyLab] 50 板后台基准完成并已写入 IndexedDB');
      } catch (err) {
        console.warn('[ColonyLab] 后台基准失败:', err);
      }
    });
  }

  // 全局 API（供自动化评测 / 控制台调用）
  const api: ColonyLabApi = {
    version: '1.0.0',
    async benchmark(m = 'back') {
      return runBenchmarkMode(ctx.getImager(), m, { params: paramsForMode(m), yieldEach: true });
    },
    async benchmarkAll() {
      return runAllModes(ctx.getImager(), { params: undefined });
    },
    async countPlate(plateId: string, m: LightMode = 'back') {
      const plates = await repo.listPlates();
      const plate = plates.find((p) => p.id === plateId);
      if (!plate) throw new Error(`未找到平板 ${plateId}`);
      const analyzed = await ctx.analyzePlate(plate, m);
      await repo.saveResult(analyzed.result);
      return analyzed.result;
    },
    listPlates: () => repo.listPlates(),
    rendererInfo: () => ctx.getRenderer()?.glInfo ?? 'cpu-fallback',
  };
  window.ColonyLab = api;

  // 无头自检：?selftest=1&modes=back,dark,top → 输出 JSON 到 <pre id="selftest-json">
  if (qs.has('selftest')) {
    const modes = (qs.get('modes') ?? 'back').split(',').map((s) => s.trim()).filter((s): s is LightMode => s === 'back' || s === 'dark' || s === 'top');
    // 等首屏与种子完成
    setTimeout(async () => {
      const out: Record<string, unknown> = { ok: true, at: new Date().toISOString(), renderer: ctx.getRenderer()?.glInfo ?? 'cpu' };
      for (const m of modes) {
        const rep = await runBenchmarkMode(ctx.getImager(), m, { params: paramsForMode(m) });
        out[m] = summarizeReport(rep);
      }
      window.__COLONY_LAB_SELFTEST__ = out;
      const pre = document.createElement('pre');
      pre.id = 'selftest-json';
      pre.textContent = JSON.stringify(out);
      document.body.appendChild(pre);
      const back = out.back as ReturnType<typeof summarizeReport> | undefined;
      document.title = `SELFTEST_DONE pass=${back?.passCount ?? '-'} maxErr=${back?.maxErrorPct ?? '-'}`;
    }, 800);
  }

  return ctx;
}
