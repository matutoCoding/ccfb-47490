/** 自动计数页：成像 + 自研分割 + 分类统计 + 真值精度对照，结果写入 IndexedDB */
import type { AppContext, PageResult } from '../app';
import { h } from '../dom';
import { PlateViewer, type ViewerMark } from '../PlateViewer';
import { segmentPlate, toAppColonies } from '../../vision/segment';
import { matchColonies } from '../../vision/match';
import { saveCount } from '../../db/repository';
import { LIGHT_MODES, COLOR_CLASS_META, SIZE_CLASS_META, type Colony, type CountRecord, type LightMode } from '../../core/types';
import { ALGORITHM_VERSION } from '../../core/constants';

/** 分类描边色（比 UI 色板更饱和，便于在图像上辨识） */
const CLASS_STROKE: Record<string, string> = {
  cream: '#b08d57',
  white: '#64748b',
  yellow: '#ca8a04',
  amber: '#b45309',
  pink: '#db2777',
  red: '#dc2626',
  green: '#15803d',
};

function hexToRgba(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
}

export function renderCountPage(ctx: AppContext, param: string | null): PageResult {
  const root = h('div', {});
  const plates = [...ctx.data.plates].sort((a, b) => a.id.localeCompare(b.id));
  if (plates.length === 0) {
    root.append(h('div', { class: 'card' }, h('div', { class: 'empty' },
      h('div', { class: 'big' }, '🔢'), h('h3', {}, '还没有平板'),
      h('p', { class: 'muted' }, '请先在"平板"页生成测试数据或导入照片。'),
      h('button', { class: 'btn btn-primary mt-12', onClick: () => ctx.go('plates') }, '前往平板页 →'),
    )));
    return { el: root };
  }

  let currentId = param && plates.some((p) => p.id === param) ? param : plates.find((p) => p.isTestSet)?.id ?? plates[0].id;
  const currentPlate = (): (typeof plates)[number] => plates.find((p) => p.id === currentId)!;
  let mode: LightMode = currentPlate().lightMode ?? 'bottom';
  let running = false;
  let selectedId: number | null = null;
  let lastColonies: Colony[] = [];

  const viewer = new PlateViewer();

  // ---- 右侧面板容器（分析后填充）----
  const resultPanel = h('div', {});
  const modeHint = h('div', { class: 'small mt-8', style: { color: 'var(--warn)', fontWeight: 600, minHeight: '18px' } });
  const updateModeHint = (): void => {
    modeHint.textContent = mode === 'bottom'
      ? '✓ 底光（透射）是菌落计数的推荐模式，分割精度已按此标定'
      : '⚠ 自动计数精度以底光模式标定；顶光/暗场主要用于成像观察，计数建议切回底光';
    modeHint.style.color = mode === 'bottom' ? 'var(--ok)' : 'var(--warn)';
  };
  updateModeHint();

  const modeSwitch = h('div', { class: 'light-switch', style: { marginBottom: '12px' } });
  for (const lm of LIGHT_MODES) {
    const btn = h('button', {
      type: 'button',
      class: lm.id === mode ? 'active' : '',
      onClick: () => {
        mode = lm.id;
        currentPlate().lightMode = mode;
        modeSwitch.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', LIGHT_MODES[i].id === mode));
        updateModeHint();
        void runAnalysis();
      },
    }, h('span', { class: 'li' }, lm.id === 'top' ? '🔦' : lm.id === 'bottom' ? '⬇️' : '🌑'), h('span', {}, lm.name));
    modeSwitch.append(btn);
  }

  const plateSelect = h('select', {
    style: { width: '100%', marginBottom: '12px' },
    onChange: () => {
      currentId = plateSelect.value;
      mode = currentPlate().lightMode;
      modeSwitch.querySelectorAll('button').forEach((b, i) => b.classList.toggle('active', LIGHT_MODES[i].id === mode));
      selectedId = null;
      void runAnalysis();
    },
  }, ...plates.map((p) => {
    const sample = ctx.data.samples.find((s) => s.id === p.sampleId);
    return h('option', { value: p.id, selected: p.id === currentId ? true : undefined }, `${p.name}${sample ? ` · ${sample.batchNo}` : ''}`);
  })) as HTMLSelectElement;

  const runBtn = h('button', { class: 'btn btn-primary', style: { width: '100%', padding: '11px' } }, '🔄 重新自动计数');
  runBtn.addEventListener('click', () => void runAnalysis());

  const reviewBtn = h('button', { class: 'btn', style: { width: '100%', padding: '10px' } }, '✅ 前往人工复核增删 →');
  reviewBtn.addEventListener('click', () => ctx.go(`review/${currentId}`));

  const right = h('div', {},
    h('div', { class: 'card' }, h('div', { class: 'card-title' }, '计数设置'), plateSelect, modeSwitch, modeHint, runBtn),
    resultPanel,
    h('div', { class: 'card' }, reviewBtn),
  );

  const workspace = h('div', { class: 'workspace' }, viewer.root, right);
  const head = h('div', { class: 'page-head' },
    h('div', {},
      h('h1', { class: 'page-title' }, '🔢 自动计数'),
      h('div', { class: 'page-sub' }, '多尺度匹配滤波定位菌落中心 + 距离峰/分水岭拆分粘连，按 Lab 颜色与尺寸分类；结果自动存入 IndexedDB，可在复核页人工增删。'),
    ),
  );
  root.append(head, workspace);

  function upsertRecord(rec: CountRecord): void {
    const idx = ctx.data.counts.findIndex((c) => c.plateId === rec.plateId);
    if (idx >= 0) ctx.data.counts[idx] = rec;
    else ctx.data.counts.push(rec);
  }

  function buildMarks(colonies: Colony[]): ViewerMark[] {
    return colonies.map((c) => ({
      x: c.x,
      y: c.y,
      r: c.r,
      stroke: CLASS_STROKE[c.colorClass] ?? '#22d3ee',
      fill: hexToRgba(COLOR_CLASS_META[c.colorClass].swatch, 0.16),
      id: c.id,
      selected: c.id === selectedId,
    }));
  }

  function classBars(colonies: Colony[]): HTMLElement {
    const counts = new Map<string, number>();
    for (const c of colonies) counts.set(c.colorClass, (counts.get(c.colorClass) ?? 0) + 1);
    const max = Math.max(1, ...counts.values());
    const order = Object.keys(COLOR_CLASS_META) as (keyof typeof COLOR_CLASS_META)[];
    const rows = order.filter((k) => counts.has(k)).map((k) =>
      h('div', { class: 'class-bar-row' },
        h('span', { class: 'flex', style: { gap: '6px' } }, h('span', { class: 'dot', style: { background: COLOR_CLASS_META[k].swatch, border: '1px solid var(--line-strong)' } }), COLOR_CLASS_META[k].name),
        h('div', { class: 'class-bar-track' }, h('div', { class: 'class-bar-fill', style: { width: `${(counts.get(k)! / max) * 100}%`, background: COLOR_CLASS_META[k].swatch } })),
        h('span', { class: 'cnt' }, String(counts.get(k))),
      ),
    );
    return h('div', { class: 'class-bars' }, ...rows);
  }

  function sizeBars(colonies: Colony[]): HTMLElement {
    const counts = new Map<string, number>([['small', 0], ['medium', 0], ['large', 0]]);
    for (const c of colonies) counts.set(c.sizeClass, (counts.get(c.sizeClass) ?? 0) + 1);
    const max = Math.max(1, ...counts.values());
    const colors = { small: '#7dd3fc', medium: '#0e7490', large: '#155e75' };
    return h('div', { class: 'class-bars' }, ...(['small', 'medium', 'large'] as const).map((k) =>
      h('div', { class: 'class-bar-row' },
        h('span', {}, SIZE_CLASS_META[k].name),
        h('div', { class: 'class-bar-track' }, h('div', { class: 'class-bar-fill', style: { width: `${(counts.get(k)! / max) * 100}%`, background: colors[k] } })),
        h('span', { class: 'cnt' }, String(counts.get(k))),
      ),
    ));
  }

  async function runAnalysis(): Promise<void> {
    if (running) return;
    running = true;
    runBtn.disabled = true;
    runBtn.textContent = '计数中…';
    const p = currentPlate();
    try {
      const t0 = performance.now();
      const image = await viewer.load(p, mode);
      const seg = segmentPlate(image, mode);
      const totalMs = performance.now() - t0;
      const colonies = toAppColonies(seg.colonies);
      lastColonies = colonies;
      selectedId = null;

      const record: CountRecord = {
        plateId: p.id,
        autoColonies: colonies.map((c) => ({ ...c })),
        colonies: colonies.map((c) => ({ ...c })),
        status: 'auto',
        segmentMs: Math.round(seg.segmentMs * 10) / 10,
        totalMs: Math.round(totalMs * 10) / 10,
        mode,
        algorithmVersion: ALGORITHM_VERSION,
        ranAt: Date.now(),
      };
      await saveCount(record);
      upsertRecord(record);

      viewer.setMarks(buildMarks(colonies));
      viewer.setHudBadges([
        { text: LIGHT_MODES.find((m) => m.id === mode)!.name, cls: 'badge-cyan' },
        { text: `检出 ${colonies.length}`, cls: 'badge-green' },
        { text: `${seg.segmentMs.toFixed(0)}ms`, cls: 'badge-gray' },
      ]);

      renderResult(p, colonies, seg.segmentMs, totalMs, viewer.backend);
      ctx.toast(`计数完成：${colonies.length} 个菌落，分割 ${seg.segmentMs.toFixed(0)}ms`, 'ok', 2600);
    } catch (err) {
      console.error(err);
      ctx.toast('计数失败：' + String(err), 'err');
    } finally {
      running = false;
      runBtn.disabled = false;
      runBtn.textContent = '🔄 重新自动计数';
    }
  }

  function renderResult(p: (typeof plates)[number], colonies: Colony[], segMs: number, totalMs: number, backend: string | null): void {
    resultPanel.replaceChildren();

    // 真值对照（测试板）
    let truthCard: HTMLElement | null = null;
    if (p.isTestSet && p.spec) {
      const truth = p.spec.colonies.map((c) => ({ id: c.id, x: c.x, y: c.y, r: c.r }));
      const est = colonies.map((c) => ({ x: c.x, y: c.y, r: c.r }));
      const m = matchColonies(truth, est);
      const trueN = p.spec.trueCount;
      const err = Math.abs(colonies.length - trueN) / trueN;
      const errCls = err <= 0.05 ? 'good' : err <= 0.1 ? 'warn' : 'bad';
      truthCard = h('div', { class: 'card' },
        h('div', { class: 'card-title' }, '🎯 仿真真值对照', h('span', { class: 'hint' }, p.name)),
        h('div', { class: 'grid grid-4' },
          statMini('真值', String(trueN)),
          statMini('检出', String(colonies.length)),
          statMini('计数误差', `${(err * 100).toFixed(1)}%`, errCls),
          statMini('精确/召回', `${(m.precision * 100).toFixed(0)}% / ${(m.recall * 100).toFixed(0)}%`),
        ),
        h('div', { class: 'small muted mt-8' }, `匹配 TP=${m.tp} · 误检 FP=${m.fp} · 漏检 FN=${m.fn} · 平均中心偏差 ${m.meanCenterDist.toFixed(1)} px`),
      );
    }

    const stats = h('div', { class: 'grid grid-4', style: { marginBottom: '16px' } },
      statMini('菌落总数', String(colonies.length), colonies.length ? 'good' : ''),
      statMini('分割耗时', `${segMs.toFixed(0)} ms`, segMs < 2000 ? 'good' : 'bad'),
      statMini('成像+分割', `${totalMs.toFixed(0)} ms`),
      statMini('渲染后端', backend === 'webgl2' ? 'WebGL2' : 'CPU'),
    );

    const listItems = colonies.map((c) =>
      h('div', {
        class: 'colony-item',
        dataset: { id: String(c.id) },
        onClick: () => {
          selectedId = selectedId === c.id ? null : c.id;
          viewer.setMarks(buildMarks(lastColonies));
          listEl.querySelectorAll('.colony-item').forEach((it) => it.classList.toggle('selected', (it as HTMLElement).dataset.id === String(selectedId)));
        },
      },
        h('span', { class: 'dot', style: { background: COLOR_CLASS_META[c.colorClass].swatch, border: '1px solid var(--line-strong)' } }),
        h('span', { class: 'cid' }, `#${c.id}`),
        h('span', {}, COLOR_CLASS_META[c.colorClass].name),
        h('span', { class: 'meta' }, `${SIZE_CLASS_META[c.sizeClass].name} · r=${(c.r / 10).toFixed(1)}mm`),
      ),
    );
    const listEl = h('div', { class: 'colony-list mt-8' }, ...listItems);

    resultPanel.append(
      truthCard ?? h('div', { class: 'card' }, h('div', { class: 'card-title' }, '分类统计'), h('p', { class: 'small muted' }, '导入照片无仿真真值；计数结果可在复核页人工校正。')),
      stats,
      h('div', { class: 'card' },
        h('div', { class: 'card-title' }, '按颜色分类', h('span', { class: 'hint' }, 'Lab 空间光照鲁棒聚类')),
        classBars(colonies),
        h('div', { class: 'card-title', style: { marginTop: '16px' } }, '按尺寸分类'),
        sizeBars(colonies),
      ),
      h('div', { class: 'card' },
        h('div', { class: 'card-title' }, '菌落清单', h('span', { class: 'hint' }, '点击行在图上高亮')),
        listEl,
      ),
    );
  }

  function statMini(label: string, value: string, cls = ''): HTMLElement {
    return h('div', { class: `stat ${cls}` }, h('div', { class: 'label' }, label), h('div', { class: 'value', style: { fontSize: '22px' } }, value));
  }

  void runAnalysis();

  return {
    el: root,
    destroy: () => viewer.destroy(),
  };
}
